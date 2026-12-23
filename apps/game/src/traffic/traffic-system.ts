/**
 * Ambient traffic in the game: the traffic model (`@meridian/traffic`) around the player,
 * one entity per traffic car, and two levels of detail.
 *
 * - **Kinematic** (most cars): the traffic model moves them along their lanes; this system
 *   writes their `Pose` each tick and the car render system draws them.
 * - **Physical** (the `TrafficSettings.physical` nearest, within `PROMOTE` metres): the car is
 *   spawned in the physics with the player's car spec, moving at its speed, and gets
 *   `CarBody`, `CarTelemetry` and `CarInput`, so the physics and car systems handle it like
 *   any car. A `LaneDriver` drives it along its lanes with the model's acceleration; the
 *   physics' answer comes back through `Traffic.sync`. Beyond `DEMOTE` metres it goes back
 *   to kinematic, from where it got to.
 *
 * The ambient traffic is cleared while a race is set up (an attempt starts in a clean physics
 * world and must replay exactly). A course with traffic gets its own, seeded from the course
 * (race/race-traffic.ts), stepped only on the run's ticks. The player's car is an obstacle to
 * every traffic car.
 */
import { indexOf, Phase, System, type Entity, type SystemContext, type World } from '@meridian/ecs';
import type { Physics, PhysicsModule } from '@meridian/physics';
import {
  findNode,
  type DrawItem,
  type GltfAsset,
  type Material,
  type Model,
  type Quat,
  type Renderer,
  type Vec3,
} from '@meridian/render';
import { LaneDriver, Traffic, type KeepClear, type Obstacle, type TrafficCar } from '@meridian/traffic';
import type { RoadNetwork } from '@meridian/world-import/browser';
import { carAssets, type CarModels } from '../car-model.ts';
import {
  CarBody,
  CarInput,
  CarModel,
  CarTelemetry,
  PhysicsService,
  PlayerControlled,
  Pose,
  RaceService,
  RaceTrafficService,
  SceneService,
  TrafficCarId,
  TrafficService,
} from '../components.ts';
import { headingOf } from '../systems.ts';
import type { RaceDirector } from '../race/director.ts';

export interface TrafficSettings {
  seed: number;
  /** Cars kept around the player. */
  density: number;
  /** How many of the nearest are driven in the physics. */
  physical: number;
  /** How far around the player traffic is kept, metres (default 380). */
  radius?: number;
  /**
   * Also driven in the physics: cars ahead of the player (in front of its heading) out to
   * this distance, metres (a race: the ones it is about to meet). Default `PROMOTE` (none
   * further than all around).
   */
  ahead?: number;
}

/** Physical within this distance of the player, kinematic again beyond `DEMOTE`, metres. */
export const PROMOTE = 70;
export const DEMOTE = 95;
/** The chassis' centre above the road when standing, metres. */
export const RIDE_HEIGHT = 0.57;
/** A physical car this far from its lane for `WRECK_TIME` seconds is a wreck and is taken away. */
const WRECK_DISTANCE = 4;
const WRECK_TIME = 8;
/** Or at once when it is this far below its lane, metres: it fell off the map. */
const FALLEN_DISTANCE = 10;
/** Paints, as many as `PAINTS` in the traffic model. */
const PAINTS: [number, number, number][] = [
  [0.62, 0.63, 0.66],
  [0.05, 0.05, 0.06],
  [0.86, 0.86, 0.84],
  [0.45, 0.04, 0.04],
  [0.06, 0.15, 0.36],
  [0.24, 0.27, 0.25],
];
const WHEEL_NODES = ['wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR'];
const NEUTRAL = { throttle: 0, brake: 0, steer: 0, handbrake: 0, shift: 0 };

/** The traffic cars' look: the player's car models, shared, and a repaint per paint. */
interface TrafficLook {
  asset: GltfAsset;
  models: Model[];
  wheels: number[];
  rest: { rotation: Quat[]; translation: Vec3[] };
  distances: readonly number[];
  /** Per paint, the paint materials of every level of detail and their repainted copies. */
  paints: ReadonlyMap<Material, Material>[];
}

/** The traffic model and what the game keeps for each of its cars. */
export class TrafficDirector {
  readonly traffic: Traffic;
  readonly settings: TrafficSettings;
  readonly spec: string;
  private readonly driver: LaneDriver;
  private readonly entities = new Map<number, Entity>();
  private look: TrafficLook | undefined;
  /** More obstacles than the player's car (pedestrians on crossings), asked for each tick. */
  extraObstacles?: () => Obstacle[];
  /** Called for each traffic car that sounds its horn (where it is), e.g. to play a horn. */
  onHonk?: (car: TrafficCar, x: number, z: number) => void;

  constructor(module: Pick<PhysicsModule, 'TrafficSim'>, roads: RoadNetwork, spec: string, settings: TrafficSettings) {
    this.settings = settings;
    this.spec = spec;
    this.traffic = new Traffic(module, roads, {
      seed: settings.seed,
      density: settings.density,
      radius: settings.radius,
    });
    const parsed = JSON.parse(spec) as {
      wheels?: { position: [number, number, number] }[];
      steering?: { max_angle_deg: number };
    };
    const zs = (parsed.wheels ?? []).map((w) => w.position[2]);
    const wheelbase = zs.length ? Math.max(...zs) - Math.min(...zs) : 2.7;
    this.driver = new LaneDriver({ wheelbase, maxSteer: ((parsed.steering?.max_angle_deg ?? 34) * Math.PI) / 180 });
  }

  /**
   * Loads the traffic car models: the player's car, shared by every traffic car (one instanced
   * batch per part), repainted per car through the draw item's material map.
   */
  async load(renderer: Renderer, lodScale: number, cars: CarModels): Promise<void> {
    const { assets, glbs } = await carAssets(cars, this.spec);
    const models = await Promise.all(assets.map((a) => renderer.createModel(a)));
    const asset = assets[0];
    const wheels = WHEEL_NODES.map((n) => findNode(asset, n));
    const bodies = assets.flatMap((a) => a.materials.filter((m) => m.name === 'paint'));
    this.look = {
      asset,
      models,
      wheels,
      rest: {
        rotation: wheels.map((w): Quat => (w >= 0 ? [...asset.nodes[w].rotation] : [0, 0, 0, 1])),
        translation: wheels.map((w): Vec3 => (w >= 0 ? [...asset.nodes[w].translation] : [0, 0, 0])),
      },
      distances: glbs.distances.map((d) => d * lodScale),
      paints: PAINTS.map(
        ([r, g, b]) => new Map(bodies.map((m): [Material, Material] => [m, { ...m, baseColor: [r, g, b, 1] }])),
      ),
    };
  }

  /** Uses another director's traffic car models (both draw the same cars). */
  shareLook(other: TrafficDirector): void {
    this.look = other.look;
  }

  /** The entity of a traffic car, if it has one. */
  entityOf(car: TrafficCar): Entity | undefined {
    return this.entities.get(car.id);
  }

  /** One tick: the physical cars' moves in, the model stepped, entities, levels of detail and drivers out. */
  tick(world: World, physics: Physics, scene: Set<DrawItem>, dt: number): void {
    const player = playerOf(world);
    const traffic = this.traffic;
    const pose = world.store(Pose);
    const wrecks: TrafficCar[] = [];
    for (const car of traffic.cars) {
      const e = this.entities.get(car.id);
      if (!car.physical || e === undefined || !world.has(e, CarBody)) continue;
      const i = indexOf(e);
      const speed = world.get(e, CarTelemetry)?.state[10] ?? 0;
      traffic.sync(car, pose.x[i], pose.z[i], Math.max(0, speed));
      car.lost = car.offLane > WRECK_DISTANCE ? car.lost + dt : 0;
      if (car.lost > WRECK_TIME || pose.y[i] < car.at.y - FALLEN_DISTANCE) wrecks.push(car);
    }
    for (const car of wrecks) traffic.remove(car);
    const obstacles: Obstacle[] = player ? [player] : [];
    if (this.extraObstacles) obstacles.push(...this.extraObstacles());
    traffic.step(dt, player ? { x: player.x, z: player.z } : undefined, obstacles);
    if (this.onHonk)
      for (const car of traffic.honks) {
        const p = traffic.position(car);
        this.onHonk(car, p.x, p.z);
      }
    // Entities for new cars, none for gone ones.
    const alive = new Set<number>();
    for (const car of traffic.cars) {
      alive.add(car.id);
      if (!this.entities.has(car.id)) this.create(world, physics, scene, car);
    }
    for (const [id, e] of this.entities) if (!alive.has(id)) this.drop(world, physics, scene, id, e);
    if (player) this.levelOfDetail(world, physics, player);
    // The ahead reach makes promotion depend on the heading too; demotion stays by distance.
    // Kinematic cars to their new poses; physical ones get their driver's pedals.
    for (const car of traffic.cars) {
      const e = this.entities.get(car.id)!;
      if (car.physical) this.drive(world, e, car);
      else if (world.has(e, Pose)) this.place(world, physics, e, car);
    }
  }

  /** Drops every traffic car (a race is starting, or traffic was turned off). */
  clear(world: World, physics: Physics, scene: Set<DrawItem>): void {
    for (const [id, e] of this.entities) this.drop(world, physics, scene, id, e);
    this.traffic.clear();
  }

  private create(world: World, physics: Physics, scene: Set<DrawItem>, car: TrafficCar): void {
    const e = world.create();
    this.entities.set(car.id, e);
    world.add(e, TrafficCarId, { id: car.id });
    // Structural changes wait until the systems are done iterating: give the pose with it.
    const [x, y, z, qx, qy, qz, qw] = this.lanePose(physics, car);
    world.add(e, Pose, { x, y, z, qx, qy, qz, qw, px: x, py: y, pz: z, pqx: qx, pqy: qy, pqz: qz, pqw: qw });
    const look = this.look;
    if (look) {
      const materials = look.paints[car.paint % look.paints.length];
      const item: DrawItem = { model: look.models[0], matrices: [], inProbes: false, materials };
      scene.add(item);
      world.add(e, CarModel, {
        asset: look.asset,
        item,
        wheels: look.wheels,
        restRotation: look.rest.rotation,
        restTranslation: look.rest.translation,
        lods: look.models.length > 1 ? { models: look.models, distances: look.distances } : undefined,
      });
    }
  }

  private drop(world: World, physics: Physics, scene: Set<DrawItem>, id: number, e: Entity): void {
    const body = world.has(e, CarBody) ? world.store(CarBody).id[indexOf(e)] : -1;
    if (body >= 0) physics.remove_car(body);
    const visual = world.get(e, CarModel);
    if (visual) scene.delete(visual.item);
    world.destroy(e);
    this.entities.delete(id);
    const car = this.traffic.cars.find((c) => c.id === id);
    if (car) car.physical = false;
  }

  /**
   * The road's surface height at a lane point: the physics' ground there when it is close to
   * the lane's own height (a lane off the centreline of a draped road follows the ground across;
   * under a bridge the ground found is the deck above, far off, and the lane's height is kept).
   */
  private surface(physics: Physics, x: number, y: number, z: number): number {
    const g = physics.ground_height(x, z);
    return Number.isFinite(g) && Math.abs(g - y) < 2.5 ? g : y;
  }

  /** A kinematic car's chassis pose on its lane: position, then rotation (x, y, z, w). */
  private lanePose(physics: Physics, car: TrafficCar): number[] {
    const p = this.traffic.position(car);
    const y = this.surface(physics, p.x, p.y, p.z);
    const yaw = Math.atan2(p.dx, p.dz);
    const pitch = -Math.atan(p.grade);
    // Yaw about +y, then pitch about +x (nose up on a climb).
    const [sy, cy, sp, cp] = [Math.sin(yaw / 2), Math.cos(yaw / 2), Math.sin(pitch / 2), Math.cos(pitch / 2)];
    return [p.x, y + RIDE_HEIGHT, p.z, cy * sp, sy * cp, -sy * sp, cy * cp];
  }

  /** Moves a kinematic car's pose on, keeping the last one to draw between them. */
  private place(world: World, physics: Physics, e: Entity, car: TrafficCar): void {
    const pose = world.store(Pose);
    const i = indexOf(e);
    [pose.px[i], pose.py[i], pose.pz[i], pose.pqx[i], pose.pqy[i], pose.pqz[i], pose.pqw[i]] = [
      pose.x[i],
      pose.y[i],
      pose.z[i],
      pose.qx[i],
      pose.qy[i],
      pose.qz[i],
      pose.qw[i],
    ];
    [pose.x[i], pose.y[i], pose.z[i], pose.qx[i], pose.qy[i], pose.qz[i], pose.qw[i]] = this.lanePose(physics, car);
  }

  /**
   * Nearest cars go into the physics, up to the limit: within `PROMOTE` all around, or within
   * `ahead` in front of the player; they come out again beyond `DEMOTE` (or, ahead, beyond
   * `ahead` + 25 m).
   */
  private levelOfDetail(world: World, physics: Physics, player: { x: number; z: number; heading: number }): void {
    const ahead = Math.max(PROMOTE, this.settings.ahead ?? PROMOTE);
    const [hx, hz] = [Math.sin(player.heading), Math.cos(player.heading)];
    // Distance scaled so that `ahead` in front counts as `PROMOTE`.
    const reach = (car: TrafficCar) => {
      const p = this.traffic.position(car);
      const [dx, dz] = [p.x - player.x, p.z - player.z];
      const d = Math.hypot(dx, dz);
      return dx * hx + dz * hz > 0 ? Math.min(d, (d * PROMOTE) / ahead) : d;
    };
    let physical = 0;
    for (const car of this.traffic.cars) {
      if (!car.physical) continue;
      if (reach(car) > DEMOTE) this.demote(world, physics, car);
      else physical++;
    }
    const near = this.traffic.cars
      .filter((c) => !c.physical)
      .map((c) => ({ c, d: reach(c) }))
      .filter((x) => x.d < PROMOTE)
      .sort((a, b) => a.d - b.d || a.c.id - b.c.id);
    for (const { c } of near) {
      if (physical >= this.settings.physical) break;
      this.promote(world, physics, c);
      physical++;
    }
  }

  private promote(world: World, physics: Physics, car: TrafficCar): void {
    const e = this.entities.get(car.id)!;
    const p = this.traffic.position(car);
    const yaw = Math.atan2(p.dx, p.dz);
    const id = physics.spawn_car(this.spec, p.x, this.surface(physics, p.x, p.y, p.z) + RIDE_HEIGHT + 0.05, p.z, yaw);
    physics.set_car_speed(id, car.v);
    world.add(e, CarBody, { id });
    world.add(e, CarTelemetry, { state: physics.car_state(id), drive: new Float32Array(0) });
    world.add(e, CarInput, { input: { ...NEUTRAL } });
    car.physical = true;
  }

  private demote(world: World, physics: Physics, car: TrafficCar): void {
    const e = this.entities.get(car.id)!;
    physics.remove_car(world.store(CarBody).id[indexOf(e)]);
    world.remove(e, CarBody).remove(e, CarTelemetry).remove(e, CarInput);
    const [pose, i] = [world.store(Pose), indexOf(e)];
    const [qx, qy, qz, qw] = [pose.qx[i], pose.qy[i], pose.qz[i], pose.qw[i]];
    // The way it points (+z turned by its rotation), without trigonometry: the same in every browser.
    this.traffic.release(car, pose.x[i], pose.z[i], 2 * (qx * qz + qw * qy), 1 - 2 * (qx * qx + qy * qy));
  }

  private drive(world: World, e: Entity, car: TrafficCar): void {
    const input = world.get(e, CarInput);
    if (!input) return;
    const i = indexOf(e);
    const pose = world.store(Pose);
    const heading = headingOf([pose.qx[i], pose.qy[i], pose.qz[i], pose.qw[i]]);
    const speed = world.get(e, CarTelemetry)?.state[10] ?? 0;
    const pedals = this.driver.drive(this.traffic, car, { x: pose.x[i], z: pose.z[i], heading, speed }, { ...NEUTRAL });
    input.input = { ...pedals, shift: 0 };
  }
}

/** The player's car as an obstacle for traffic. */
function playerOf(world: World): { x: number; z: number; heading: number; speed: number; length: number } | undefined {
  const q = world.query([PlayerControlled, Pose]);
  if (!q.size) return undefined;
  const e = q.entities[0];
  const i = indexOf(e);
  const p = world.store(Pose);
  return {
    x: p.x[i],
    z: p.z[i],
    heading: headingOf([p.qx[i], p.qy[i], p.qz[i], p.qw[i]]),
    speed: world.get(e, CarTelemetry)?.state[10] ?? 0,
    length: 4.4,
  };
}

/**
 * Runs the traffic each tick (Input, before the car input system hands inputs to the physics).
 * While a course is set up, the ambient traffic is off and the race's traffic (if any) runs
 * instead, on every tick from the run's first: the same ticks on a replay.
 */
export class TrafficSystem extends System {
  readonly phase = Phase.Input;
  readonly order = 5;

  update({ world, services, dt }: SystemContext): void {
    const physics = services.get(PhysicsService);
    const scene = services.get(SceneService);
    const ambient = services.tryGet(TrafficService);
    const race = services.tryGet(RaceService);
    if (race?.course) {
      if (ambient?.traffic.cars.length) ambient.clear(world, physics, scene);
      const own = services.tryGet(RaceTrafficService)?.director;
      if (own && race.run) {
        own.traffic.keepClear = clearAhead(world, race);
        own.tick(world, physics, scene, dt);
      }
      return;
    }
    ambient?.tick(world, physics, scene, dt);
  }
}

/** Metres either side of the way to the next gate kept free of new traffic, past the gate's half-width. */
const CLEAR_MARGIN = 6;
/** Only this far ahead of the player, metres. */
const CLEAR_REACH = 250;

/**
 * In a race, no traffic car appears on the way from the player to the next gate (within the
 * gate's half-width and `CLEAR_MARGIN` of the line between them): the next stretch is never
 * blocked by a car popping up in front.
 */
function clearAhead(world: World, race: RaceDirector): KeepClear | undefined {
  const next = race.run?.race.nextShown;
  const gate = next && race.course?.gates[next.gate];
  const player = playerOf(world);
  if (!gate || !player) return undefined;
  const [ax, az] = [player.x, player.z];
  let [bx, bz] = gate.at;
  const length = Math.hypot(bx - ax, bz - az);
  if (length > CLEAR_REACH)
    [bx, bz] = [ax + ((bx - ax) * CLEAR_REACH) / length, az + ((bz - az) * CLEAR_REACH) / length];
  return { ax, az, bx, bz, half: gate.width / 2 + CLEAR_MARGIN };
}
