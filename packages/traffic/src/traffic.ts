/**
 * Ambient traffic around a focus point (the player): the traffic model of `crates/traffic-core`
 * (lane graph, car-following, yielding at junctions, seeded spawning, reacting to the player),
 * run in WebAssembly in the physics module, behind a TypeScript view the game reads.
 *
 * The model is in Rust so that it is the same, bit for bit, in every browser (and natively
 * for an engine): all its maths is IEEE arithmetic and `libm`, never a browser's own sin, cos
 * or atan2, which differ between engines. Race traffic and the ghosts that meet it replay
 * exactly anywhere. See crates/traffic-core for how the model works.
 *
 * `cars` mirrors the model's cars: the same `TrafficCar` object for a car while it lives, its
 * fields as of the last `step`, `sync` or `place`.
 */
import { TRAFFIC_CAR_FIELDS, TRAFFIC_OBSTACLE_FIELDS, type PhysicsModule, type TrafficSim } from '@meridian/physics';
import type { RoadEdgeInfo, RoadNetwork } from '@meridian/world-import/browser';

export type V3 = [number, number, number];

export interface TrafficOptions {
  seed: number;
  /** Cars kept around the focus. */
  density: number;
  /** Cars are dropped beyond this distance from the focus, metres (default 380). */
  radius?: number;
  /** New cars appear at least this far from the focus once the traffic has started, metres (default 160). */
  spawnMin?: number;
}

/** Something traffic must not drive into (the player's car). */
export interface Obstacle {
  x: number;
  z: number;
  /** Radians about +y from +z (the game's heading). */
  heading: number;
  speed: number;
  length: number;
  /** A person (a pedestrian on a crossing): braked for, but not moved over or honked at. */
  person?: boolean;
}

/** No car appears within `half` metres of the segment (ax, az) .. (bx, bz). */
export interface KeepClear {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  half: number;
}

/** A point on a lane, with the direction of travel there. */
export interface LanePoint {
  x: number;
  y: number;
  z: number;
  /** Unit direction of travel, horizontal (x, z). */
  dx: number;
  dz: number;
  /** Rise per metre along the lane. */
  grade: number;
}

/** One lane of the model's lane graph (for tools and tests). */
export interface LaneInfo {
  index: number;
  /** `<road>:f0`, `<road>:b1`, or `<junction>:<from lane>><to lane>` for a connector. */
  id: string;
  connector: boolean;
  points: V3[];
  /** The lanes that follow it. */
  next: number[];
}

/** Paints a traffic car may have (the game picks the colours); as in traffic-core. */
export const PAINTS = 6;
/** How long a car waits at a junction before it goes first, seconds. */
export const PATIENCE = 12;
/** How far a car moves over in its lane to let something by, metres. */
export const DODGE = 1.4;
/** At most one horn per car this often, seconds. */
export const HONK_EVERY = 3;

/** The model's view of one car. */
export class TrafficCar {
  readonly id: number;
  /** The lane it is on. */
  lane = 0;
  /** Station of its centre along its lane, metres. */
  s = 0;
  /** Speed, m/s. */
  v = 0;
  /** Acceleration for this step, m/s² (what a physical car is driven with). */
  a = 0;
  /** How far it has moved over in its lane, metres (positive is left). */
  dodge = 0;
  /** A physical car: how far it is from its lane, metres. */
  offLane = 0;
  /** The connector it may drive through, or -1. */
  granted = -1;
  /** Its colour, 0 .. PAINTS - 1. */
  paint = 0;
  /** Fraction of the limit it likes to drive at. */
  pace = 1;
  length = 4.6;
  /** Seconds it has stood still, and waited at a junction. */
  still = 0;
  waited = 0;
  /** Where it is (its centre) and the direction it points in. */
  readonly at: LanePoint = { x: 0, y: 0, z: 0, dx: 0, dz: 1, grade: 0 };
  /** The game's own: seconds a physical car has been far from its lane. */
  lost = 0;
  private readonly core: TrafficSim;
  private isPhysical = false;

  constructor(id: number, core: TrafficSim) {
    this.id = id;
    this.core = core;
  }

  /** Driven in the physics (near the player) rather than moved by the model. */
  get physical(): boolean {
    return this.isPhysical;
  }

  set physical(value: boolean) {
    if (value === this.isPhysical) return;
    this.isPhysical = value;
    this.core.set_physical(this.id, value);
  }

  /** Its fields from the model's floats at `o`. */
  read(f: Float64Array, o: number): void {
    this.lane = f[o + 1];
    this.s = f[o + 2];
    this.v = f[o + 3];
    this.a = f[o + 4];
    this.dodge = f[o + 5];
    this.isPhysical = f[o + 6] === 1;
    this.offLane = f[o + 7];
    this.granted = f[o + 8];
    this.paint = f[o + 9];
    this.pace = f[o + 10];
    this.length = f[o + 11];
    this.still = f[o + 12];
    this.waited = f[o + 13];
    const at = this.at;
    [at.x, at.y, at.z, at.dx, at.dz, at.grade] = [f[o + 14], f[o + 15], f[o + 16], f[o + 17], f[o + 18], f[o + 19]];
  }
}

type Edge = Omit<RoadEdgeInfo, 'stations'>;
const edgesJson = new WeakMap<object, string>();

/** The road graph's edges as the model reads them (JSON), kept per network. */
export function roadEdgesJson(roads: RoadNetwork | readonly Edge[]): string {
  let json = edgesJson.get(roads);
  if (json === undefined) {
    const edges: Iterable<Edge> = 'all' in roads ? roads.all() : roads;
    json = JSON.stringify(
      // A closed tunnel isn't built: cars that drove into one would run into the hill, or come
      // out of it from nowhere. Its road ends there instead.
      [...edges]
        .filter((e) => !e.tunnel)
        .map((e) => ({
          id: e.id,
          roadClass: e.roadClass,
          lanesForward: e.lanesForward,
          lanesBackward: e.lanesBackward,
          laneWidth: e.laneWidth,
          from: e.from,
          to: e.to,
          points: e.points,
          speedLimit: e.speedLimit,
        })),
    );
    edgesJson.set(roads, json);
  }
  return json;
}

export class Traffic {
  readonly core: TrafficSim;
  readonly cars: TrafficCar[] = [];
  /** The cars that sounded their horn in the last step. */
  readonly honks: TrafficCar[] = [];
  private readonly byId = new Map<number, TrafficCar>();
  private clearZone: KeepClear | undefined;
  private obstacleBuffer = new Float64Array(0);

  constructor(
    module: Pick<PhysicsModule, 'TrafficSim'>,
    roads: RoadNetwork | readonly Edge[],
    options: TrafficOptions,
  ) {
    this.core = new module.TrafficSim(
      roadEdgesJson(roads),
      options.seed >>> 0,
      options.density,
      options.radius ?? 380,
      options.spawnMin ?? 160,
    );
  }

  /** Cars kept around the focus. */
  get density(): number {
    return this.core.density;
  }

  set density(n: number) {
    this.core.density = n;
  }

  /** Where no car may appear (a race keeps the way to its next gate clear), or none. */
  get keepClear(): KeepClear | undefined {
    return this.clearZone;
  }

  set keepClear(zone: KeepClear | undefined) {
    this.clearZone = zone;
    if (zone) this.core.set_keep_clear(zone.ax, zone.az, zone.bx, zone.bz, zone.half);
    else this.core.clear_keep_clear();
  }

  /** One step of `dt` seconds around `focus` (no focus: no spawning or dropping). */
  step(dt: number, focus?: { x: number; z: number }, obstacles: readonly Obstacle[] = []): void {
    const n = obstacles.length * TRAFFIC_OBSTACLE_FIELDS;
    if (this.obstacleBuffer.length !== n) this.obstacleBuffer = new Float64Array(n);
    const f = this.obstacleBuffer;
    obstacles.forEach((o, k) => {
      const i = k * TRAFFIC_OBSTACLE_FIELDS;
      [f[i], f[i + 1], f[i + 2], f[i + 3], f[i + 4], f[i + 5]] = [
        o.x,
        o.z,
        o.heading,
        o.speed,
        o.length,
        o.person ? 1 : 0,
      ];
    });
    this.core.step(dt, focus !== undefined, focus?.x ?? 0, focus?.z ?? 0, f);
    this.refresh();
    this.honks.length = 0;
    for (const id of this.core.honks()) {
      const car = this.byId.get(id);
      if (car) this.honks.push(car);
    }
  }

  /**
   * Where a physical car is now (its centre) and its speed: moves it along its lanes. At the end
   * of a road that leads nowhere the model drops it: it is gone from `cars` after the next step.
   */
  sync(car: TrafficCar, x: number, z: number, speed: number): void {
    this.core.sync(car.id, x, z, speed);
    const f = this.core.car(car.id);
    if (f.length) car.read(f, 0);
  }

  /**
   * Takes a physical car (synced) back from the physics where it is: its centre and the
   * direction (dx, dz) it points in. The model moves it on from there, easing it back to the
   * middle of its lane.
   */
  release(car: TrafficCar, x: number, z: number, dx: number, dz: number): void {
    this.core.release(car.id, x, z, dx, dz);
    const f = this.core.car(car.id);
    if (f.length) car.read(f, 0);
  }

  /** The point `ahead` metres along a car's lanes from its centre (clamped to its plan). */
  pointAhead(car: TrafficCar, ahead: number, out: LanePoint = { x: 0, y: 0, z: 0, dx: 0, dz: 1, grade: 0 }): LanePoint {
    const f = this.core.point_ahead(car.id, ahead);
    if (f.length) [out.x, out.y, out.z, out.dx, out.dz, out.grade] = [f[0], f[1], f[2], f[3], f[4], f[5]];
    return out;
  }

  /** A car's centre, with the direction it points in. */
  position(car: TrafficCar, out?: LanePoint): LanePoint {
    if (!out) return car.at;
    Object.assign(out, car.at);
    return out;
  }

  /** Puts a car on `lane` at station `s` going `v` m/s (tests, scripted scenes). */
  place(lane: number, s: number, v: number, pace = 1, paint = 0): TrafficCar {
    const id = this.core.place(lane, s, v, pace, paint);
    this.refresh();
    return this.byId.get(id)!;
  }

  /** Drops every car. */
  clear(): void {
    this.core.clear();
    this.refresh();
  }

  /** Takes a car out of the traffic (a wreck the game gives up on). */
  remove(car: TrafficCar): void {
    this.core.remove(car.id);
    this.refresh();
  }

  /** A short digest of every car's state, for determinism checks: `<cars>:<hex>`. */
  hash(): string {
    return this.core.hash();
  }

  get laneCount(): number {
    return this.core.lane_count();
  }

  /** One lane of the lane graph. */
  lane(index: number): LaneInfo {
    const p = this.core.lane_points(index);
    const points: V3[] = [];
    for (let i = 0; i + 2 < p.length; i += 3) points.push([p[i], p[i + 1], p[i + 2]]);
    return {
      index,
      id: this.core.lane_id(index),
      connector: this.core.lane_is_connector(index),
      points,
      next: [...this.core.lane_next(index)],
    };
  }

  /** Frees the model (its WebAssembly memory); the traffic is unusable after. */
  free(): void {
    this.cars.length = 0;
    this.byId.clear();
    this.core.free();
  }

  /** The cars from the model: the same object per car while it lives. */
  private refresh(): void {
    const f = this.core.cars();
    this.cars.length = 0;
    const alive = new Map<number, TrafficCar>();
    for (let o = 0; o + TRAFFIC_CAR_FIELDS <= f.length; o += TRAFFIC_CAR_FIELDS) {
      const id = f[o];
      const car = this.byId.get(id) ?? new TrafficCar(id, this.core);
      car.read(f, o);
      alive.set(id, car);
      this.cars.push(car);
    }
    this.byId.clear();
    for (const [id, car] of alive) this.byId.set(id, car);
  }
}
