/**
 * Pedestrians in the game: the crowd model (`@meridian/traffic`'s `Crowd` on its
 * `SidewalkGraph`) around the player, one entity per pedestrian, drawn as one shared figure
 * repainted per look (one instanced batch per part).
 *
 * - They look out for the player's car and the traffic cars; on a crossing they are
 *   obstacles the traffic stops for (`TrafficDirector.extraObstacles`).
 * - Only those within `drawRadius` are drawn; the crowd model also steps the far ones less
 *   often (its own level of detail).
 * - They stay out of the loaded buildings, and stand on the ground under a bridge, not its deck.
 * - They are not in the physics: a car that reaches one goes through it (they step back or run
 *   first). Off in races for now (an attempt must replay exactly, and they would steer the
 *   race's traffic).
 */
import { indexOf, Phase, System, type Entity, type SystemContext, type World } from '@meridian/ecs';
import type { Physics, PhysicsModule } from '@meridian/physics';
import {
  fromTRS,
  loadGltf,
  mat4,
  quatMultiply,
  worldMatrices,
  writeGlb,
  type DrawItem,
  type GltfAsset,
  type Material,
  type Model,
  type Quat,
  type Renderer,
} from '@meridian/render';
import {
  Crowd,
  LOOKS,
  PED_MASS,
  Perception,
  type PedState,
  SidewalkGraph,
  type Pedestrian,
  type Vehicle,
} from '@meridian/traffic';
import { MeshBuilder, type V3 } from '@meridian/world-render';
import type { RoadNetwork } from '@meridian/world-import/browser';
import {
  CarBody,
  CarTelemetry,
  Figure,
  type Gait,
  PedestrianId,
  PedestrianService,
  PhysicsService,
  PlayerControlled,
  Pose,
  RaceService,
  SceneService,
  TerrainService,
  TrafficService,
  VoiceService,
} from '../components.ts';
import { headingOf } from '../systems.ts';

export interface PedestrianSettings {
  seed: number;
  /** Pedestrians kept around the player. */
  density: number;
  /** How far around the player they are kept, metres (default 180). */
  radius?: number;
  /** Drawn within this distance of the player, metres (default 120). */
  drawRadius?: number;
}

/** Shirt and trousers per look (as many as `LOOKS`). */
const CLOTHES: [V3, V3][] = [
  [
    [0.75, 0.2, 0.18],
    [0.15, 0.17, 0.25],
  ],
  [
    [0.9, 0.88, 0.82],
    [0.32, 0.3, 0.27],
  ],
  [
    [0.18, 0.4, 0.7],
    [0.1, 0.1, 0.12],
  ],
  [
    [0.95, 0.75, 0.2],
    [0.2, 0.25, 0.4],
  ],
  [
    [0.25, 0.55, 0.35],
    [0.55, 0.5, 0.42],
  ],
  [
    [0.12, 0.12, 0.14],
    [0.12, 0.12, 0.14],
  ],
];

const material = (name: string, rgb: V3, roughness = 0.8): Material => ({
  name,
  baseColor: [rgb[0], rgb[1], rgb[2], 1],
  metallic: 0,
  roughness,
  emissive: [0, 0, 0],
  clearcoat: 0,
  clearcoatRoughness: 0,
});

/** An axis-aligned box from its centre and half sizes. */
function box(m: MeshBuilder, c: V3, h: V3): void {
  const p = (sx: number, sy: number, sz: number): V3 => [c[0] + h[0] * sx, c[1] + h[1] * sy, c[2] + h[2] * sz];
  m.quad(p(-1, 1, -1), p(-1, 1, 1), p(1, 1, 1), p(1, 1, -1));
  m.quad(p(-1, -1, 1), p(-1, -1, -1), p(1, -1, -1), p(1, -1, 1));
  m.quad(p(-1, -1, 1), p(1, -1, 1), p(1, 1, 1), p(-1, 1, 1));
  m.quad(p(1, -1, -1), p(-1, -1, -1), p(-1, 1, -1), p(1, 1, -1));
  m.quad(p(1, -1, 1), p(1, -1, -1), p(1, 1, -1), p(1, 1, 1));
  m.quad(p(-1, -1, -1), p(-1, -1, 1), p(-1, 1, 1), p(-1, 1, -1));
}

/**
 * A simple figure, 1.75 m tall, feet at the origin, facing +z: legs (trousers), torso and arms
 * (shirt), head and hands (skin). Low-poly on purpose: they are seen from a car.
 */
export function figureGlb(): Uint8Array {
  const [skin, shirt, trousers] = [new MeshBuilder(), new MeshBuilder(), new MeshBuilder()];
  box(trousers, [-0.1, 0.43, 0], [0.085, 0.43, 0.1]);
  box(trousers, [0.1, 0.43, 0], [0.085, 0.43, 0.1]);
  box(shirt, [0, 1.15, 0], [0.21, 0.3, 0.12]);
  box(shirt, [-0.27, 1.2, 0], [0.055, 0.25, 0.07]);
  box(shirt, [0.27, 1.2, 0], [0.055, 0.25, 0.07]);
  box(skin, [0, 1.6, 0], [0.1, 0.13, 0.11]);
  box(skin, [-0.27, 0.9, 0], [0.045, 0.05, 0.05]);
  box(skin, [0.27, 0.9, 0], [0.045, 0.05, 0.05]);
  return writeGlb(
    {
      name: 'pedestrian',
      mesh: { name: 'pedestrian', primitives: [skin, shirt, trousers].map((m, k) => m.primitive(k)) },
    },
    [material('skin', [0.72, 0.53, 0.42]), material('shirt', [0.8, 0.8, 0.8]), material('trousers', [0.2, 0.2, 0.25])],
  );
}

interface FigureLook {
  asset: GltfAsset;
  model: Model;
  /** Per look, the repainted shirt and trousers. */
  paints: ReadonlyMap<Material, Material>[];
}

/** The highest step a pedestrian takes, metres. */
const STEP_UP = 0.6;
/** How fast its feet go up or down, m/s. */
const CLIMB = 2.5;
/** Ground further than this from its path's height is not its path's, metres. */
const NEAR_PATH = 3;

/** The crowd model and the entity of each pedestrian. */
export class PedestrianDirector {
  readonly crowd: Crowd;
  readonly settings: PedestrianSettings;
  private readonly entities = new Map<number, Entity>();
  /** The height each one last stood at. */
  private readonly heights = new Map<number, number>();
  private look?: FigureLook;
  private readonly drawRadius: number;

  constructor(module: Pick<PhysicsModule, 'Perceiver'>, roads: RoadNetwork, settings: PedestrianSettings) {
    this.settings = settings;
    this.drawRadius = settings.drawRadius ?? 120;
    this.crowd = new Crowd(new SidewalkGraph(roads), {
      seed: settings.seed,
      density: settings.density,
      radius: settings.radius,
      // New ones appear out of sight.
      spawnMin: Math.max(90, this.drawRadius),
    });
    this.crowd.perception = new Perception(module, settings.seed);
  }

  async load(renderer: Renderer): Promise<void> {
    const asset = await loadGltf(figureGlb());
    const model = await renderer.createModel(asset);
    const [shirt, trousers] = ['shirt', 'trousers'].map((n) => asset.materials.find((m) => m.name === n)!);
    this.look = {
      asset,
      model,
      paints: CLOTHES.map(
        ([s, t]) =>
          new Map([
            [shirt, { ...shirt, baseColor: [s[0], s[1], s[2], 1] }],
            [trousers, { ...trousers, baseColor: [t[0], t[1], t[2], 1] }],
          ]),
      ),
    };
  }

  /** One tick: the crowd stepped around the player, entities made and dropped, poses out. */
  tick(world: World, physics: Physics, scene: Set<DrawItem>, dt: number, vehicles: readonly Vehicle[]): void {
    const player = vehicles[0];
    this.crowd.step(dt, player && { x: player.x, z: player.z }, vehicles);
    const alive = new Set<number>();
    for (const ped of this.crowd.peds) {
      alive.add(ped.id);
      let e = this.entities.get(ped.id);
      if (e === undefined) e = this.create(world, ped);
      this.place(world, physics, scene, e, ped, player, dt);
    }
    for (const [id, e] of this.entities) if (!alive.has(id)) this.drop(world, scene, id, e);
  }

  /** Drops every pedestrian (a race is starting, or they were turned off). */
  clear(world: World, scene: Set<DrawItem>): void {
    for (const [id, e] of this.entities) this.drop(world, scene, id, e);
    this.crowd.clear();
  }

  private create(world: World, ped: Pedestrian): Entity {
    const e = world.create();
    this.entities.set(ped.id, e);
    world.add(e, PedestrianId, { id: ped.id });
    world.add(e, Pose, {
      x: 0,
      y: 0,
      z: 0,
      qx: 0,
      qy: 0,
      qz: 0,
      qw: 1,
      px: 0,
      py: 0,
      pz: 0,
      pqx: 0,
      pqy: 0,
      pqz: 0,
      pqw: 1,
    });
    if (this.look) {
      const item: DrawItem = {
        model: this.look.model,
        matrices: [],
        inProbes: false,
        materials: this.look.paints[(ped.look % LOOKS) % this.look.paints.length],
      };
      world.add(e, Figure, {
        asset: this.look.asset,
        item,
        stride: 0,
        lift: 0,
        lean: 0,
        gait: 'walk',
        style: 0.5,
        phone: false,
        shown: false,
        fresh: true,
      });
    }
    return e;
  }

  private drop(world: World, scene: Set<DrawItem>, id: number, e: Entity): void {
    const figure = world.get(e, Figure);
    if (figure) scene.delete(figure.item);
    world.destroy(e);
    this.entities.delete(id);
    this.heights.delete(id);
  }

  /**
   * The height a pedestrian stands at: the ground under it, no more than a step above where it
   * stood (so never a bridge deck over it or a barrier beside it), climbed or gone down
   * smoothly. Its path's own height where there is no such ground near it.
   */
  private standing(physics: Physics, ped: Pedestrian, p: { x: number; y: number; z: number }, dt: number): number {
    const was = this.heights.get(ped.id);
    const g = physics.ground_height_below(p.x, p.z, (was ?? p.y + STEP_UP) + STEP_UP);
    const to = Number.isFinite(g) && Math.abs(g - p.y) < NEAR_PATH ? g : p.y + 0.15;
    const most = CLIMB * dt;
    const y = was === undefined ? to : was + Math.max(-most, Math.min(most, to - was));
    this.heights.set(ped.id, y);
    return y;
  }

  /** Writes a pedestrian's pose (keeping the last one to draw between), on the ground. */
  private place(
    world: World,
    physics: Physics,
    scene: Set<DrawItem>,
    e: Entity,
    ped: Pedestrian,
    player: Vehicle | undefined,
    dt: number,
  ): void {
    if (!world.has(e, Pose)) return;
    const p = this.crowd.position(ped);
    const yaw = Math.atan2(p.dx, p.dz);
    const [qy, qw] = [Math.sin(yaw / 2), Math.cos(yaw / 2)];
    const pose = world.store(Pose);
    const i = indexOf(e);
    const figure = world.get(e, Figure);
    const y = this.standing(physics, ped, p, dt);
    if (figure?.fresh) {
      [pose.px[i], pose.py[i], pose.pz[i], pose.pqy[i], pose.pqw[i]] = [p.x, y, p.z, qy, qw];
      figure.fresh = false;
    } else
      [pose.px[i], pose.py[i], pose.pz[i], pose.pqy[i], pose.pqw[i]] = [
        pose.x[i],
        pose.y[i],
        pose.z[i],
        pose.qy[i],
        pose.qw[i],
      ];
    [pose.x[i], pose.y[i], pose.z[i], pose.qy[i], pose.qw[i]] = [p.x, y, p.z, qy, qw];
    if (!figure) return;
    figure.stride = ped.stride;
    figure.lift = ped.lift;
    figure.lean = ped.lean;
    figure.gait = GAITS[ped.state] ?? 'walk';
    figure.style = Math.max(0, Math.min(1, (ped.pace - 1.1) / 0.5));
    figure.phone = ped.phone;
    const show = !player || Math.hypot(p.x - player.x, p.z - player.z) < this.drawRadius;
    if (show !== figure.shown) {
      if (show) scene.add(figure.item);
      else scene.delete(figure.item);
      figure.shown = show;
    }
  }
}

/** The gait of each state that has its own. */
const GAITS: Partial<Record<PedState, Gait>> = {
  waiting: 'idle',
  shaking: 'shake',
  rubbing: 'rub',
  limping: 'limp',
  watching: 'still',
  filming: 'film',
  kneeling: 'kneel',
  helping: 'help',
  confronting: 'gesture',
  banging: 'bang',
};

/** The player's car's id as a vehicle pedestrians perceive (traffic cars use their own ids, from 1). */
export const PLAYER_VEHICLE = 0;
/** A bystander's fist on a car, N·s (down, on its bodywork). */
const BANG_IMPULSE = 120;
/** A horn is heard for this long after it sounds, seconds. */
const HORN_HEARD = 0.6;

/** The player's car as a vehicle pedestrians look out for. */
function playerVehicle(world: World): Vehicle | undefined {
  const q = world.query([PlayerControlled, Pose]);
  if (!q.size) return undefined;
  const e = q.entities[0];
  const i = indexOf(e);
  const p = world.store(Pose);
  const speed = world.get(e, CarTelemetry)?.state[10] ?? 0;
  const heading = headingOf([p.qx[i], p.qy[i], p.qz[i], p.qw[i]]);
  // Signed: reversing, it knocks with its back.
  return { id: PLAYER_VEHICLE, x: p.x[i], z: p.z[i], heading, speed, halfLength: 2.3, halfWidth: 0.95 };
}

/**
 * Runs the pedestrians each tick (Input, after the traffic). Off while a course is set up.
 */
export class PedestrianSystem extends System {
  readonly phase = Phase.Input;
  readonly order = 6;
  private readonly vehicles: Vehicle[] = [];
  /** Traffic cars' horns, by car id: seconds left heard. */
  private readonly horns = new Map<number, number>();

  update({ world, services, dt }: SystemContext): void {
    const director = services.tryGet(PedestrianService);
    if (!director) return;
    const scene = services.get(SceneService);
    if (services.tryGet(RaceService)?.course) {
      if (director.crowd.peds.length) director.clear(world, scene);
      return;
    }
    this.vehicles.length = 0;
    const player = playerVehicle(world);
    if (!player) return;
    // The player first: the crowd stays around it.
    this.vehicles.push(player);
    const traffic = services.tryGet(TrafficService);
    for (const [id, left] of this.horns) {
      if (left - dt > 0) this.horns.set(id, left - dt);
      else this.horns.delete(id);
    }
    if (traffic) {
      for (const car of traffic.traffic.honks) this.horns.set(car.id, HORN_HEARD);
      for (const car of traffic.traffic.cars) {
        const p = traffic.traffic.position(car);
        const horn = this.horns.has(car.id);
        const heading = Math.atan2(p.dx, p.dz);
        const size = { halfLength: car.length / 2, halfWidth: 0.95 };
        this.vehicles.push({ id: car.id, x: p.x, z: p.z, heading, speed: car.v, horn, ...size });
      }
    }
    const physics = services.get(PhysicsService);
    director.crowd.buildings = services.get(TerrainService).buildings;
    director.tick(world, physics, scene, dt, this.vehicles);
    // Each knock pushes back on the car that did it (if it is in the physics).
    // Each knock pushes back on the car that did it, and each bang on a car pushes it a little
    // (if it is in the physics).
    const bodyOf = (id: number) => {
      const car = id === PLAYER_VEHICLE ? undefined : traffic?.traffic.cars.find((c) => c.id === id);
      const e =
        id === PLAYER_VEHICLE ? world.query([PlayerControlled, CarBody]).entities[0] : car && traffic?.entityOf(car);
      return e !== undefined && world.has(e, CarBody) ? world.store(CarBody).id[indexOf(e)] : undefined;
    };
    const groundAt = (x: number, z: number) => {
      const g = physics.ground_height(x, z);
      return Number.isFinite(g) ? g : 0;
    };
    for (const hit of director.crowd.hits) {
      const body = bodyOf(hit.car);
      if (body === undefined) continue;
      const [ix, iz] = [-PED_MASS * hit.vx, -PED_MASS * hit.vz];
      physics.apply_car_impulse(body, ix, 0, iz, hit.x, groundAt(hit.x, hit.z) + 0.7, hit.z);
    }
    // What they cry out, bang and thud, for the voices.
    const voices = services.tryGet(VoiceService)?.requests;
    if (voices) {
      const crowd = director.crowd;
      for (const s of crowd.shouts) voices.push({ ...s, source: s.ped, y: groundAt(s.x, s.z) + 1.6 });
      for (const b of crowd.bangs)
        voices.push({ kind: 'bang', source: b.ped, x: b.x, y: groundAt(b.x, b.z) + 0.9, z: b.z });
      for (const h of crowd.hits)
        if (h.outcome !== 'stagger')
          voices.push({ kind: 'thud', source: h.ped, x: h.x, y: groundAt(h.x, h.z) + 0.8, z: h.z });
    }
    for (const bang of director.crowd.bangs) {
      const body = bodyOf(bang.car);
      if (body !== undefined)
        physics.apply_car_impulse(body, 0, -BANG_IMPULSE, 0, bang.x, groundAt(bang.x, bang.z) + 0.9, bang.z);
    }
  }
}

/**
 * How a standing figure moves with its gait and its stride phase: a bob (metres), a sway
 * (radians of roll), a lean (quarter turns forward) and a turn aside (radians, a glance).
 * Each walks its own way (`style`: an amble sways, a brisk walk bobs and leans into it), and
 * one on its `phone` keeps its head down.
 * - **walk**: a bob and a sway;
 * - **idle** (waiting to cross): shifting its weight, glancing about (not on a phone);
 * - **shake**: shaking the dust off, a quick wide sway, no bob;
 * - **rub**: bent a little over an arm, a small rocking;
 * - **limp**: a dip on one step, and a lurch to that side;
 * - bystanders: **still** (watching, glancing about), **film** (a phone held up), **kneel** (by someone down),
 *   **help** (bent over someone getting up), **gesture** (yelling at a car), **bang** (on it).
 */
export function gaitPose(
  gait: Gait,
  stride: number,
  style = 0.5,
  phone = false,
): { bob: number; sway: number; lean: number; turn: number } {
  const s = Math.sin(stride);
  // Standing about: now and then a glance aside (two slow waves, apart most of the time).
  const glance = Math.sin(stride * 0.37) * Math.max(0, Math.sin(stride * 0.13 + style * 5)) * 0.45;
  const pose = gaitBody(gait, stride, s, style, phone);
  // Not while waiting on a phone: eyes on it.
  const idle = gait === 'still' || gait === 'film' || (gait === 'idle' && !phone);
  return { ...pose, turn: idle ? glance : 0 };
}

/** The bob, sway and lean of a gait. */
function gaitBody(
  gait: Gait,
  stride: number,
  s: number,
  style: number,
  phone: boolean,
): { bob: number; sway: number; lean: number } {
  const head = phone ? 0.06 : 0;
  switch (gait) {
    case 'idle':
      // Waiting: shifting its weight from foot to foot.
      return { bob: 0, sway: s * 0.025, lean: head };
    case 'shake':
      return { bob: 0, sway: Math.sin(stride * 2.5) * 0.12, lean: 0.05 };
    case 'rub':
      return { bob: 0, sway: s * 0.03, lean: 0.14 };
    case 'still':
      return { bob: 0, sway: s * 0.015, lean: 0 };
    case 'film':
      // Holding a phone up: leaning back a touch, steady.
      return { bob: 0, sway: 0, lean: -0.04 };
    case 'kneel':
      // Down on a knee by someone: lowered and bent over.
      return { bob: -0.45, sway: 0, lean: 0.3 };
    case 'help':
      // Bent over someone getting up.
      return { bob: -0.1, sway: 0, lean: 0.25 };
    case 'gesture':
      // Arms going: a quick, wide sway and a bounce.
      return { bob: Math.abs(Math.sin(stride * 1.7)) * 0.04, sway: Math.sin(stride * 1.3) * 0.1, lean: 0.06 };
    case 'bang':
      return { bob: -0.05, sway: 0, lean: 0.3 };
    case 'limp':
      return { bob: Math.abs(s) * 0.05 - (s > 0 ? s * 0.06 : 0), sway: s > 0 ? s * 0.1 : s * 0.03, lean: 0.04 };
    default:
      // An amble sways more; a brisk walk bobs more and leans into it.
      return {
        bob: Math.abs(s) * (0.035 + 0.03 * style),
        sway: s * (0.05 - 0.025 * style),
        lean: 0.025 * style + head,
      };
  }
}

/**
 * A figure's rotation: its heading (the yaw quaternion's y and w), then a lean forward about
 * its own x (0 upright, 1 lying face down the way it faces), then a small roll (sway) about its
 * own z.
 */
export function figureRotation(qy: number, qw: number, lean: number, sway: number): Quat {
  const pitch = (lean * Math.PI) / 2;
  const leaned = quatMultiply([0, qy, 0, qw], [Math.sin(pitch / 2), 0, 0, Math.cos(pitch / 2)]);
  return quatMultiply(leaned, [0, 0, Math.sin(sway / 2), Math.cos(sway / 2)]);
}

/** Poses each shown pedestrian's figure, with a little walk: a bob and a sway. */
export class PedestrianRenderSystem extends System {
  readonly phase = Phase.Render;
  private readonly root = mat4();

  update({ world, alpha }: SystemContext): void {
    const q = world.query([Pose, Figure]);
    const pose = world.store(Pose);
    for (let k = 0; k < q.size; k++) {
      const e = q.entities[k];
      const figure = world.get(e, Figure)!;
      if (!figure.shown) continue;
      const i = indexOf(e);
      const lerp = (a: number, b: number) => a + (b - a) * alpha;
      // A bob and a sway while upright; none in a jump or on the ground.
      const upright = figure.lift === 0 && figure.lean === 0 ? 1 : 0;
      const { bob, sway, lean, turn } = gaitPose(figure.gait, figure.stride, figure.style, figure.phone);
      const [fBob, fSway] = [bob * upright, sway * upright];
      // Shortest way between the two headings.
      let [qy, qw] = [pose.qy[i], pose.qw[i]];
      if (qy * pose.pqy[i] + qw * pose.pqw[i] < 0) [qy, qw] = [-qy, -qw];
      const [ry, rw] = [lerp(pose.pqy[i], qy), lerp(pose.pqw[i], qw)];
      const n = Math.hypot(ry, rw) || 1;
      // A glance aside: turned about the vertical (upright only).
      const [ts, tc] = [Math.sin((turn * upright) / 2), Math.cos((turn * upright) / 2)];
      const [ty, tw] = [(ry / n) * tc + (rw / n) * ts, (rw / n) * tc - (ry / n) * ts];
      const rot = figureRotation(ty, tw, figure.lean + lean * upright, fSway);
      // Lying, the body's thickness off the ground.
      const lift = figure.lift + 0.15 * Math.abs(Math.sin((figure.lean * Math.PI) / 2));
      fromTRS(
        this.root,
        [lerp(pose.px[i], pose.x[i]), lerp(pose.py[i], pose.y[i]) + fBob + lift, lerp(pose.pz[i], pose.z[i])],
        rot,
        [1, 1, 1],
      );
      worldMatrices(figure.asset, this.root, figure.item.matrices);
    }
  }
}
