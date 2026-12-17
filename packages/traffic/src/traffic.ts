/**
 * Ambient traffic around a focus point (the player), on a lane graph.
 *
 * - **Following.** Each car's acceleration comes from the Intelligent Driver Model (idm.ts),
 *   against the nearest car ahead along its planned lanes, the obstacles it is given (the
 *   player's car) and, at a junction it may not enter yet, its stop line. The speed it wants
 *   is its own pace times the limit, eased down ahead of bends and slower lanes.
 * - **Yielding.** A car asks to enter a junction once it is within braking distance of it. In
 *   each step the requests are taken in priority order (the higher road class, then the
 *   nearer car, then the older one); a request is granted when its connector conflicts with
 *   none held and none asked for by a car before it. A granted car holds its connector until
 *   it is through. A car that has waited `PATIENCE` seconds goes first.
 * - **Spawning.** Cars appear on road lanes out of sight (`spawnMin` .. `radius` from the
 *   focus; anywhere in range at the start) and are dropped beyond `radius`, at a dead end, or
 *   when stuck far from the focus.
 * - **Reacting to the player.** Besides braking for an obstacle in its lane, a car moves
 *   over within its lane (`dodge`, up to `DODGE` metres) away from an obstacle closing in fast
 *   from behind or head-on, and sounds its horn (`honks`, at most every `HONK_EVERY` s).
 * - **Two levels of detail.** A car is kinematic (moved along its lane here) or physical
 *   (driven in the physics by the game, near the player: `sync` brings its position and speed
 *   back, and `a` is the acceleration to drive it with).
 *
 * The same seed and the same focus, obstacles and `keepClear` at each step give the same
 * traffic. Spawning skips points `keepClear` rejects (a race keeps the way to its next gate
 * clear in front of the player).
 */
import { idmAccel, IDM } from './idm.ts';
import { LaneGraph, type LanePoint } from './lanes.ts';
import { Rng } from './rng.ts';

export interface TrafficOptions {
  seed: number;
  /** Cars kept around the focus. */
  density: number;
  /** Cars are dropped beyond this distance from the focus, metres. */
  radius?: number;
  /** New cars appear at least this far from the focus once the traffic has started, metres. */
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

/** Paints a traffic car may have (the game picks the colours). */
export const PAINTS = 6;
/** How long a car waits at a junction before it goes first, seconds. */
export const PATIENCE = 12;
/** How far ahead a car looks for leaders and bends, metres. */
const LOOKAHEAD = 150;
/** Lanes are planned this far ahead, metres. */
const PLAN_AHEAD = 220;
/** A car of `length` within this of a lane's centre is in the lane, metres. */
const IN_LANE = 2.2;
const SPAWN_EVERY = 6;
const STUCK_TIME = 60;
/** How far a car moves over in its lane to let something by, metres (positive is left). */
export const DODGE = 1.4;
/** How fast it moves over, m/s. */
const DODGE_RATE = 1.2;
/** It reacts to an obstacle within this distance closing in faster than `THREAT_SPEED` m/s. */
const THREAT_DISTANCE = 45;
const THREAT_SPEED = 4;
/** At most one horn per car this often, seconds. */
export const HONK_EVERY = 3;

export class TrafficCar {
  readonly id: number;
  /** The lane it is on, then the lanes it will take. */
  readonly path: number[];
  /** Station of its centre along `path[0]`, metres. */
  s: number;
  /** Speed, m/s. */
  v: number;
  /** Acceleration for this step, m/s². */
  a = 0;
  readonly length = 4.6;
  /** Fraction of the limit it likes to drive at. */
  readonly pace: number;
  /** Its colour, 0 .. PAINTS - 1. */
  readonly paint: number;
  /** Driven in the physics (near the player) rather than moved here. */
  physical = false;
  /** Seconds it has waited at a junction, and stood still. */
  waited = 0;
  still = 0;
  /** A physical car: how far it is from its lane (metres), and for how long it has been far (s). */
  offLane = 0;
  lost = 0;
  /** The connector it may drive through (granted, or on it), or -1. */
  granted = -1;
  /** How far it has moved over in its lane, metres (positive is left). */
  dodge = 0;
  /** Seconds since it last sounded its horn. */
  sinceHonk = Infinity;

  constructor(id: number, lane: number, s: number, v: number, pace: number, paint: number) {
    this.id = id;
    this.path = [lane];
    this.s = s;
    this.v = v;
    this.pace = pace;
    this.paint = paint;
  }

  get lane(): number {
    return this.path[0];
  }
}

export class Traffic {
  readonly graph: LaneGraph;
  readonly cars: TrafficCar[] = [];
  density: number;
  readonly radius: number;
  readonly spawnMin: number;
  private readonly rng: Rng;
  private nextId = 1;
  private tick = 0;
  private started = false;
  /** Cars per lane, by station (rebuilt each step). */
  private readonly occupancy = new Map<number, TrafficCar[]>();
  /** Per junction: its connectors held and by how many cars. */
  private readonly held = new Map<string, Map<number, number>>();
  private readonly scratch: LanePoint = { x: 0, y: 0, z: 0, dx: 0, dz: 1, grade: 0 };
  /** Points no car may appear at (x, z), or none. */
  keepClear?: (x: number, z: number) => boolean;
  /** The cars that sounded their horn in the last step. */
  readonly honks: TrafficCar[] = [];

  constructor(graph: LaneGraph, options: TrafficOptions) {
    this.graph = graph;
    this.density = options.density;
    this.radius = options.radius ?? 380;
    this.spawnMin = options.spawnMin ?? 160;
    this.rng = new Rng(options.seed);
  }

  /** One step of `dt` seconds around `focus` (no focus: no spawning or dropping). */
  step(dt: number, focus?: { x: number; z: number }, obstacles: readonly Obstacle[] = []): void {
    this.tick++;
    this.buildOccupancy();
    const denied = this.grant(dt);
    for (const car of this.cars) car.a = this.accelOf(car, denied.has(car.id), obstacles);
    this.react(dt, obstacles);
    const gone: TrafficCar[] = [];
    for (const car of this.cars) {
      car.still = car.v < 0.2 ? car.still + dt : 0;
      if (car.physical) continue;
      car.v = Math.max(0, car.v + car.a * dt);
      car.s += car.v * dt;
      if (!this.advance(car)) gone.push(car);
    }
    if (focus) {
      for (const car of this.cars) {
        if (car.physical) continue;
        const p = this.position(car);
        const d = Math.hypot(p.x - focus.x, p.z - focus.z);
        if (d > this.radius + 60 || (car.still > STUCK_TIME && d > 100)) gone.push(car);
      }
    }
    for (const car of new Set(gone)) this.remove(car);
    if (focus && (!this.started || this.tick % SPAWN_EVERY === 0)) this.spawn(focus, obstacles);
  }

  /** Where a physical car is now (its centre) and its speed: moves it along its lanes. */
  sync(car: TrafficCar, x: number, z: number, speed: number): void {
    car.v = Math.max(0, speed);
    for (let hop = 0; hop < 3; hop++) {
      const lane = this.graph.lanes[car.lane];
      const here = lane.project(x, z, Math.max(0, car.s - 8), Math.min(lane.length, car.s + 25));
      car.offLane = here.distance;
      if (here.s < lane.length - 0.25 || car.path.length < 2) {
        car.s = here.s;
        return;
      }
      const next = this.graph.lanes[car.path[1]];
      const there = next.project(x, z, 0, Math.min(next.length, 25));
      if (there.distance > here.distance + 0.5 && there.s <= 0.01) {
        car.s = here.s;
        return;
      }
      car.offLane = there.distance;
      car.s = lane.length + there.s;
      if (!this.advance(car)) return;
    }
  }

  /** The point `ahead` metres along a car's lanes from its centre (clamped to its plan). */
  pointAhead(car: TrafficCar, ahead: number, out: LanePoint = { x: 0, y: 0, z: 0, dx: 0, dz: 1, grade: 0 }): LanePoint {
    let s = car.s + ahead;
    for (let i = 0; i < car.path.length; i++) {
      const lane = this.graph.lanes[car.path[i]];
      if (s <= lane.length || i === car.path.length - 1) return lane.pointAt(s, out);
      s -= lane.length;
    }
    return out;
  }

  /** A car's centre (on its lane, moved over by its `dodge`), with the direction of travel. */
  position(car: TrafficCar, out: LanePoint = this.scratch): LanePoint {
    this.graph.lanes[car.lane].pointAt(car.s, out);
    // Left of the direction of travel is (dz, -dx).
    out.x += out.dz * car.dodge;
    out.z -= out.dx * car.dodge;
    return out;
  }

  /** Puts a car on `lane` at station `s` going `v` m/s (tests, scripted scenes). */
  place(lane: number, s: number, v: number, pace = 1, paint = 0): TrafficCar {
    const car = new TrafficCar(this.nextId++, lane, s, v, pace, paint);
    this.plan(car);
    this.cars.push(car);
    return car;
  }

  /** Drops every car. */
  clear(): void {
    while (this.cars.length) this.remove(this.cars[this.cars.length - 1]);
    this.started = false;
  }

  /** A short digest of every car's state, for determinism checks. */
  hash(): string {
    let h = 0x811c9dc5;
    const mix = (n: number) => {
      h ^= n | 0;
      h = Math.imul(h, 0x01000193) >>> 0;
    };
    for (const c of this.cars) {
      mix(c.id);
      mix(c.lane);
      mix(Math.round(c.s * 1000));
      mix(Math.round(c.v * 1000));
      mix(Math.round(c.dodge * 1000));
    }
    return `${this.cars.length}:${h.toString(16).padStart(8, '0')}`;
  }

  // ---- steps ---------------------------------------------------------------

  private buildOccupancy(): void {
    this.occupancy.clear();
    for (const car of this.cars) {
      const list = this.occupancy.get(car.lane);
      if (list) list.push(car);
      else this.occupancy.set(car.lane, [car]);
    }
    for (const list of this.occupancy.values()) list.sort((a, b) => a.s - b.s || a.id - b.id);
  }

  /** Takes this step's junction requests in priority order; returns the cars told to wait. */
  private grant(dt: number): Set<number> {
    const lanes = this.graph.lanes;
    const requests: { car: TrafficCar; conn: number; dist: number; priority: number }[] = [];
    for (const car of this.cars) {
      if (car.granted >= 0 || car.path.length < 2) continue;
      const lane = lanes[car.lane];
      const conn = car.path[1];
      if (lane.kind !== 'road' || lanes[conn].kind !== 'connector') continue;
      const dist = lane.length - car.s - car.length / 2;
      const window = Math.max(20, (car.v * car.v) / (2 * 3) + 1.5 * car.v + 8);
      if (dist > window) continue;
      const priority = lane.rank + (car.waited > PATIENCE ? 100 : 0);
      requests.push({ car, conn, dist, priority });
    }
    requests.sort((a, b) => b.priority - a.priority || a.dist - b.dist || a.car.id - b.car.id);
    const denied = new Set<number>();
    const asked = new Map<string, number[]>();
    for (const r of requests) {
      const j = lanes[r.conn].to;
      const before = asked.get(j) ?? [];
      const held = this.held.get(j);
      const blocked =
        before.some((c) => this.graph.conflicts(c, r.conn)) ||
        (held !== undefined && [...held.keys()].some((c) => this.graph.conflicts(c, r.conn)));
      before.push(r.conn);
      asked.set(j, before);
      if (blocked) {
        r.car.waited += dt;
        denied.add(r.car.id);
      } else {
        r.car.granted = r.conn;
        r.car.waited = 0;
        this.hold(r.conn, 1);
      }
    }
    return denied;
  }

  private hold(conn: number, delta: number): void {
    const j = this.graph.lanes[conn].to;
    let m = this.held.get(j);
    if (!m) this.held.set(j, (m = new Map()));
    const n = (m.get(conn) ?? 0) + delta;
    if (n > 0) m.set(conn, n);
    else m.delete(conn);
    if (!m.size) this.held.delete(j);
  }

  /** IDM against the nearest thing ahead: a car, an obstacle, or the stop line if told to wait. */
  private accelOf(car: TrafficCar, waiting: boolean, obstacles: readonly Obstacle[]): number {
    const lanes = this.graph.lanes;
    let gap = Infinity;
    let dv = 0;
    const front = car.s + car.length / 2;
    // Cars ahead along the planned lanes.
    let base = 0;
    for (let i = 0; i < car.path.length && base - car.s < LOOKAHEAD; i++) {
      const lane = lanes[car.path[i]];
      if (i === 1 && waiting) {
        gap = base - front;
        dv = car.v;
        break;
      }
      const list = this.occupancy.get(lane.index);
      const leader = list?.find((o) => o !== car && (i > 0 || o.s > car.s || (o.s === car.s && o.id > car.id)));
      if (leader) {
        gap = base + leader.s - leader.length / 2 - front;
        dv = car.v - leader.v;
        break;
      }
      base += lane.length;
    }
    // Obstacles in its lanes ahead.
    if (obstacles.length) {
      const here = this.position(car, { x: 0, y: 0, z: 0, dx: 0, dz: 1, grade: 0 });
      for (const ob of obstacles) {
        if (Math.hypot(ob.x - here.x, ob.z - here.z) > Math.min(LOOKAHEAD, gap + car.length + ob.length)) continue;
        let offset = 0;
        for (let i = 0; i < car.path.length && offset - car.s < LOOKAHEAD; i++) {
          const lane = lanes[car.path[i]];
          const lo = i === 0 ? car.s : 0;
          const hit = lane.project(ob.x, ob.z, lo, lane.length);
          if (hit.distance < IN_LANE && (i > 0 || hit.s > car.s + 0.01)) {
            const g = offset + hit.s - ob.length / 2 - front;
            if (g < gap) {
              const along = lane.pointAt(hit.s);
              const cos = Math.sin(ob.heading) * along.dx + Math.cos(ob.heading) * along.dz;
              gap = g;
              dv = car.v - Math.max(0, ob.speed * cos);
            }
            break;
          }
          offset += lane.length;
        }
      }
    }
    return idmAccel(car.v, this.wanted(car), gap, dv);
  }

  /**
   * Moves cars over, away from an obstacle closing in fast from behind or head-on, and back
   * when it has gone; sounds the horn when one does. Every car eases towards where it wants
   * to be at `DODGE_RATE`.
   */
  private react(dt: number, obstacles: readonly Obstacle[]): void {
    this.honks.length = 0;
    const here: LanePoint = { x: 0, y: 0, z: 0, dx: 0, dz: 1, grade: 0 };
    for (const car of this.cars) {
      car.sinceHonk += dt;
      let want = 0;
      let threat = false;
      if (obstacles.length) {
        this.graph.lanes[car.lane].pointAt(car.s, here);
        for (const ob of obstacles) {
          if (ob.person) continue;
          const [rx, rz] = [ob.x - here.x, ob.z - here.z];
          const d = Math.hypot(rx, rz);
          if (d > THREAT_DISTANCE) continue;
          const along = rx * here.dx + rz * here.dz;
          const left = rx * here.dz - rz * here.dx;
          if (Math.abs(left) > 4) continue;
          // Its speed along the lane, and how fast it closes in.
          const vAlong = ob.speed * (Math.sin(ob.heading) * here.dx + Math.cos(ob.heading) * here.dz);
          const closing = along < 0 ? vAlong - car.v : car.v - vAlong;
          if (closing < THREAT_SPEED) continue;
          threat = true;
          // Away from its side; head-on or dead behind, to the right (the kerb).
          want = Math.abs(left) > 0.5 ? -Math.sign(left) * DODGE : -DODGE;
        }
      }
      const step = DODGE_RATE * dt;
      car.dodge += Math.max(-step, Math.min(step, want - car.dodge));
      if (threat && car.sinceHonk >= HONK_EVERY) {
        car.sinceHonk = 0;
        this.honks.push(car);
      }
    }
  }

  /** The speed a car wants now: its pace of the limit, eased down ahead of slower stretches. */
  private wanted(car: TrafficCar): number {
    const lanes = this.graph.lanes;
    const reach = (car.v * car.v) / (2 * IDM.brake) + 20;
    let want = lanes[car.lane].speedAt(car.s);
    let base = -car.s;
    for (let i = 0; i < car.path.length && base < reach; i++) {
      const lane = lanes[car.path[i]];
      for (let k = 0; k < lane.points.length; k++) {
        const d = base + lane.stations[k];
        if (d <= 0) continue;
        if (d > reach) break;
        want = Math.min(want, Math.sqrt(lane.speeds[k] ** 2 + 2 * IDM.brake * d));
      }
      base += lane.length;
    }
    return Math.max(1, want * car.pace);
  }

  /**
   * Moves a car on to its next lanes while it is past the end of its lane, releasing a
   * junction it has driven through. False when it ran off the end of its plan (a dead end).
   */
  private advance(car: TrafficCar): boolean {
    const lanes = this.graph.lanes;
    this.plan(car);
    while (car.s > lanes[car.lane].length) {
      if (car.path.length < 2) return false;
      const next = car.path[1];
      if (lanes[next].kind === 'connector' && car.granted !== next) {
        // Not let through (yet): it waits at the line.
        car.s = lanes[car.lane].length;
        car.v = 0;
        return true;
      }
      car.s -= lanes[car.lane].length;
      const left = car.path.shift()!;
      if (lanes[left].kind === 'connector') {
        this.hold(left, -1);
        car.granted = -1;
      }
      this.plan(car);
    }
    return true;
  }

  /** Extends a car's plan to `PLAN_AHEAD` metres, picking turns (straight on is likelier). */
  private plan(car: TrafficCar): void {
    const lanes = this.graph.lanes;
    let ahead = -car.s;
    for (const l of car.path) ahead += lanes[l].length;
    while (ahead < PLAN_AHEAD) {
      const last = lanes[car.path[car.path.length - 1]];
      if (!last.next.length) return;
      let pick = last.next[0];
      if (last.kind === 'road' && last.next.length > 1) {
        const weights = last.next.map((c) => {
          const turn = Math.abs(lanes[c].turn);
          return turn > 2.6 ? 0.05 : turn < 0.5 ? 3 : 1;
        });
        pick = last.next[this.rng.weighted(weights)];
      }
      car.path.push(pick);
      ahead += lanes[pick].length;
    }
  }

  private spawn(focus: { x: number; z: number }, obstacles: readonly Obstacle[]): void {
    const lanes = this.graph.lanes;
    const first = !this.started;
    this.started = true;
    const attempts = first ? this.density * 4 : 3;
    for (let k = 0; k < attempts && this.cars.length < this.density; k++) {
      const angle = this.rng.next() * 2 * Math.PI;
      const r = first ? this.rng.range(30, this.radius) : this.rng.range(this.spawnMin, this.radius);
      const samples = this.graph.samplesAt(focus.x + Math.cos(angle) * r, focus.z + Math.sin(angle) * r);
      if (!samples.length) continue;
      const { lane, s } = samples[this.rng.int(samples.length)];
      const p = lanes[lane].pointAt(s);
      if (Math.hypot(p.x - focus.x, p.z - focus.z) > this.radius) continue;
      if (obstacles.some((o) => Math.hypot(o.x - p.x, o.z - p.z) < (first ? 25 : this.spawnMin))) continue;
      if (this.keepClear?.(p.x, p.z)) continue;
      const list = this.occupancy.get(lane) ?? [];
      if (list.some((o) => Math.abs(o.s - s) < 30)) continue;
      const pace = this.rng.range(0.85, 1.08);
      const paint = this.rng.int(PAINTS);
      const car = new TrafficCar(this.nextId++, lane, s, 0.8 * pace * lanes[lane].speedAt(s), pace, paint);
      this.plan(car);
      this.cars.push(car);
      list.push(car);
      list.sort((a, b) => a.s - b.s || a.id - b.id);
      this.occupancy.set(lane, list);
    }
  }

  /** Takes a car out of the traffic (a wreck the game gives up on). */
  remove(car: TrafficCar): void {
    const i = this.cars.indexOf(car);
    if (i < 0) return;
    if (car.granted >= 0) this.hold(car.granted, -1);
    car.granted = -1;
    this.cars.splice(i, 1);
  }
}
