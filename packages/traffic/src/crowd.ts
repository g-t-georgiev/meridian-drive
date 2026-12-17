/**
 * Pedestrians on the sidewalk graph (sidewalks.ts), around a focus point (the player).
 *
 * - **Walking.** Each pedestrian walks its links at its own pace (1.1 to 1.6 m/s), picking a
 *   link at each node: never straight back the way it came unless there is no other way, and
 *   a crossing less often than staying on its side.
 * - **Crossing.** Before it steps onto a crossing it waits for the way to be clear: no vehicle
 *   within `CROSS_CLEAR` metres of the crossing that would reach it within `CROSS_TIME`
 *   seconds. A signalled crossing also waits for its walk phase (`SIGNAL_CYCLE`: half of it for
 *   each of a junction's two phases). On a crossing it is an obstacle for traffic
 *   (`obstacles()`), so cars stop for it.
 * - **Reacting to cars.** A vehicle closing in on it (within `ALARM_DISTANCE`, faster than
 *   `ALARM_SPEED`) makes it step back from the vehicle's path; a fast one (over `RUN_SPEED`) makes
 *   it run. It drifts back onto its path afterwards.
 * - **Around the focus.** They appear on sidewalks within `radius` (out of `spawnMin` once
 *   started), and are dropped beyond it. Beyond `nearRadius` they are stepped only every
 *   `FAR_EVERY` steps (with that step's time): far away nobody sees the difference.
 *
 * - **Perception and evasion** (layers 1 and 2 of their behaviour, `perception.ts`). With a
 *   `perception` set, each pedestrian within `PERCEIVE_RADIUS` of a moving or honking vehicle
 *   works out, every step, which vehicles it has noticed and the threat each poses
 *   (`threats`), and one that is scared enough gets out of the way (`evasion`): it freezes,
 *   steps back or aside, runs, jumps or dives, and gets up after a dive. Without one they react
 *   the simple way above.
 *
 * Deterministic for a seed and the same focus and vehicles each step.
 */
import type { Evasion, Move, Perception, PerceivingPed, PerceivedCar, Threat } from './perception.ts';
import { Rng } from './rng.ts';
import type { SidewalkGraph, WalkPoint } from './sidewalks.ts';
import type { Obstacle } from './traffic.ts';

export interface CrowdOptions {
  seed: number;
  /** Pedestrians kept around the focus. */
  density: number;
  /** Dropped beyond this distance from the focus, metres. */
  radius?: number;
  /** New ones appear at least this far from the focus once started, metres. */
  spawnMin?: number;
  /** Stepped every step within this distance of the focus, metres. */
  nearRadius?: number;
}

/** A vehicle pedestrians look out for: an `id` (for perception; default its index) and its horn. */
export type Vehicle = Pick<Obstacle, 'x' | 'z' | 'heading' | 'speed'> & { id?: number; horn?: boolean };

/** Pedestrians within this distance of a moving or honking vehicle perceive it, metres. */
export const PERCEIVE_RADIUS = 60;

const CROSS_CLEAR = 45;
const CROSS_TIME = 5;
/** Seconds of a signal cycle (half for each phase). */
export const SIGNAL_CYCLE = 40;
const ALARM_DISTANCE = 14;
const ALARM_SPEED = 3;
const RUN_SPEED = 10;
/** Sidestep: how far, and how fast; run speed. */
const STEP_BACK = 2.5;
const STEP_RATE = 3;
const RUN = 4.5;
/** How long a fright lasts, seconds. */
const FRIGHT = 1.5;
const FAR_EVERY = 4;
const SPAWN_EVERY = 15;

export type PedState =
  | 'walking'
  | 'waiting'
  | 'stepping'
  | 'running'
  | 'freezing'
  | 'sidestepping'
  | 'jumping'
  | 'diving'
  /** On the ground after a dive, and getting up. */
  | 'down';

/** The state for each evasion move. */
const MOVE_STATE: Record<Move, PedState> = {
  freeze: 'freezing',
  'step-back': 'stepping',
  sidestep: 'sidestepping',
  run: 'running',
  jump: 'jumping',
  dive: 'diving',
};
/** An evasion takes it at most this far off its path; further, it runs along the path. */
export const EVADE_OFFSET = 3.5;
/** Seconds to get up after a dive. */
export const GET_UP = 0.6;

export class Pedestrian {
  readonly id: number;
  /** The link it is on, and the way it walks it (+1 from its start, -1 from its end). */
  link: number;
  dir: 1 | -1;
  /** Station along the link. */
  s: number;
  readonly pace: number;
  /** Its look, 0 .. LOOKS - 1. */
  readonly look: number;
  state: PedState = 'walking';
  /** Sideways offset from its path (stepping back), metres, along (ox, oz). */
  ox = 0;
  oz = 0;
  /** Seconds left of a fright, and where it runs or steps to (unit x, z). */
  fright = 0;
  awayX = 0;
  awayZ = 0;
  /** The link it walked before (not straight back onto it). */
  came = -1;
  /** Walking phase (radians), for the walk animation. */
  stride = 0;
  /** The vehicles it has noticed, the most threatening first (empty when not perceiving). */
  threats: Threat[] = [];
  /** The evasion under way, with seconds since it started and metres moved. */
  evasion?: Evasion & { t: number; moved: number };
  /** Height above the ground (a jump or a dive), metres. */
  lift = 0;
  /** 0 standing .. 1 lying (a dive). */
  lean = 0;

  constructor(id: number, link: number, dir: 1 | -1, s: number, pace: number, look: number) {
    this.id = id;
    this.link = link;
    this.dir = dir;
    this.s = s;
    this.pace = pace;
    this.look = look;
  }
}

/** Looks a pedestrian may have (the game picks the clothes). */
export const LOOKS = 6;

export class Crowd {
  readonly graph: SidewalkGraph;
  readonly peds: Pedestrian[] = [];
  density: number;
  readonly radius: number;
  readonly spawnMin: number;
  readonly nearRadius: number;
  private readonly rng: Rng;
  private nextId = 1;
  private tick = 0;
  private time = 0;
  private started = false;
  private readonly far = new Map<number, number>();
  private readonly point: WalkPoint = { x: 0, y: 0, z: 0, dx: 0, dz: 1 };
  /** Layer 1: what pedestrians notice of vehicles (none: they don't perceive). */
  perception?: Perception;
  private readonly perceiving: PerceivingPed[] = [];
  private readonly perceived: PerceivedCar[] = [];

  constructor(graph: SidewalkGraph, options: CrowdOptions) {
    this.graph = graph;
    this.density = options.density;
    this.radius = options.radius ?? 180;
    this.spawnMin = options.spawnMin ?? 90;
    this.nearRadius = options.nearRadius ?? 80;
    this.rng = new Rng(options.seed);
  }

  /** Seconds since the start (signals run on it). */
  get clock(): number {
    return this.time;
  }

  /** One step of `dt` seconds around `focus`, with the vehicles to look out for. */
  step(dt: number, focus?: { x: number; z: number }, vehicles: readonly Vehicle[] = []): void {
    this.tick++;
    this.time += dt;
    const gone: Pedestrian[] = [];
    for (const ped of this.peds) {
      const p = this.position(ped);
      const d = focus ? Math.hypot(p.x - focus.x, p.z - focus.z) : 0;
      if (focus && d > this.radius + 40) {
        gone.push(ped);
        continue;
      }
      let step = dt;
      if (d > this.nearRadius && !ped.evasion && ped.state !== 'running' && ped.state !== 'stepping') {
        // Far away: every FAR_EVERY steps, with the time since.
        const owed = (this.far.get(ped.id) ?? 0) + dt;
        if ((this.tick + ped.id) % FAR_EVERY !== 0) {
          this.far.set(ped.id, owed);
          continue;
        }
        this.far.delete(ped.id);
        step = owed;
      }
      this.move(ped, step, vehicles);
    }
    for (const ped of gone) this.remove(ped);
    if (focus && (!this.started || this.tick % SPAWN_EVERY === 0)) this.spawn(focus);
    if (this.perception) this.perceive(this.perception, dt, vehicles);
  }

  /** Layer 1: the threats each pedestrian near a moving or honking vehicle perceives. */
  private perceive(perception: Perception, dt: number, vehicles: readonly Vehicle[]): void {
    this.perceived.length = 0;
    vehicles.forEach((v, k) => {
      if (Math.abs(v.speed) > 1 || v.horn)
        this.perceived.push({ id: v.id ?? k, x: v.x, z: v.z, heading: v.heading, speed: v.speed, horn: v.horn });
    });
    this.perceiving.length = 0;
    const p: WalkPoint = { x: 0, y: 0, z: 0, dx: 0, dz: 1 };
    for (const ped of this.peds) {
      this.position(ped, p);
      const near = this.perceived.some((v) => Math.hypot(v.x - p.x, v.z - p.z) < PERCEIVE_RADIUS);
      if (!near) {
        ped.threats = [];
        continue;
      }
      // On a sidewalk it would rather go away from the road.
      const link = this.graph.links[ped.link];
      let [hintX, hintZ] = [0, 0];
      if (link.kind === 'walk' && link.outward) {
        const w = link.pointAt(ped.s, this.point);
        [hintX, hintZ] = [-w.dz * link.outward, w.dx * link.outward];
      }
      const facing = Math.atan2(p.dx, p.dz);
      this.perceiving.push({ id: ped.id, x: p.x, z: p.z, facing, free: !ped.evasion, hintX, hintZ });
    }
    const perceived = perception.perceive(this.perceiving, this.perceived, dt);
    for (const ped of this.peds) {
      const r = perceived.get(ped.id);
      if (!r) continue;
      ped.threats = r.threats;
      if (r.evasion && !ped.evasion) this.startEvasion(ped, r.evasion);
    }
  }

  /** Where a pedestrian is (on its path, plus any sidestep), facing the way it walks. */
  position(ped: Pedestrian, out: WalkPoint = this.point): WalkPoint {
    this.graph.links[ped.link].pointAt(ped.s, out);
    if (ped.dir < 0) [out.dx, out.dz] = [-out.dx, -out.dz];
    if (ped.evasion ? ped.evasion.move !== 'freeze' : ped.state === 'running')
      [out.dx, out.dz] = [ped.awayX, ped.awayZ];
    out.x += ped.ox;
    out.z += ped.oz;
    return out;
  }

  /** Pedestrians on a crossing, as obstacles for traffic (standing in the road). */
  obstacles(): Obstacle[] {
    const out: Obstacle[] = [];
    for (const ped of this.peds) {
      if (this.graph.links[ped.link].kind !== 'crossing' || ped.state === 'waiting') continue;
      const p = this.position(ped, { x: 0, y: 0, z: 0, dx: 0, dz: 1 });
      out.push({ x: p.x, z: p.z, heading: Math.atan2(p.dx, p.dz), speed: 0, length: 1, person: true });
    }
    return out;
  }

  /** Whether a signalled crossing shows walk now. */
  walkSignal(link: number): boolean {
    const l = this.graph.links[link];
    if (!l.signal) return true;
    return Math.floor((this.time / SIGNAL_CYCLE) * 2) % 2 === l.phase;
  }

  /** Drops every pedestrian. */
  clear(): void {
    this.peds.length = 0;
    this.far.clear();
    this.started = false;
  }

  /** A short digest of every pedestrian's state, for determinism checks. */
  hash(): string {
    let h = 0x811c9dc5;
    const mix = (n: number) => {
      h ^= n | 0;
      h = Math.imul(h, 0x01000193) >>> 0;
    };
    for (const p of this.peds)
      for (const n of [p.id, p.link, p.dir, p.s * 1000, p.ox * 1000, p.oz * 1000]) mix(Math.round(n));
    return `${this.peds.length}:${h.toString(16).padStart(8, '0')}`;
  }

  private remove(ped: Pedestrian): void {
    this.peds.splice(this.peds.indexOf(ped), 1);
    this.far.delete(ped.id);
  }

  private move(ped: Pedestrian, dt: number, vehicles: readonly Vehicle[]): void {
    if (ped.evasion) {
      this.evade(ped, ped.evasion, dt);
      return;
    }
    if (!this.perception) this.lookOut(ped, dt, vehicles);
    const link = this.graph.links[ped.link];
    if (ped.state === 'running' || ped.state === 'stepping') {
      // Moving away from the vehicle's path; on a crossing, running on to the far side.
      const speed = ped.state === 'running' ? RUN : STEP_RATE;
      const room = Math.max(0, STEP_BACK - Math.hypot(ped.ox, ped.oz));
      const moveBy = Math.min(room, speed * dt);
      ped.ox += ped.awayX * moveBy;
      ped.oz += ped.awayZ * moveBy;
      if (link.kind === 'crossing') ped.s = clamp(ped.s + ped.dir * RUN * dt, 0, link.length);
      ped.stride += speed * dt * 2.6;
      return;
    }
    // Back onto its path.
    const back = Math.max(0, 1 - (1.5 * dt) / Math.max(0.2, Math.hypot(ped.ox, ped.oz)));
    ped.ox *= back;
    ped.oz *= back;
    if (ped.state === 'waiting') {
      if (this.clear_(ped.link, vehicles)) ped.state = 'walking';
      else return;
    }
    let left = ped.pace * dt;
    ped.stride += left * 2.6;
    for (let hop = 0; hop < 3 && left > 0; hop++) {
      const l = this.graph.links[ped.link];
      const end = ped.dir > 0 ? l.length : 0;
      const room = Math.abs(end - ped.s);
      if (left < room) {
        ped.s += ped.dir * left;
        return;
      }
      ped.s = end;
      left -= room;
      if (!this.next(ped, vehicles)) return;
    }
  }

  /** At the end of its link: picks the next one (waiting before a crossing). False when it stops here. */
  private next(ped: Pedestrian, vehicles: readonly Vehicle[]): boolean {
    const l = this.graph.links[ped.link];
    const node = ped.dir > 0 ? l.to : l.from;
    const options = this.graph.nodes[node].links.filter((k) => k !== ped.link);
    const choices = options.length ? options : [ped.link];
    const weights = choices.map((k) => (k === ped.came ? 0.05 : this.graph.links[k].kind === 'crossing' ? 0.6 : 1));
    const pick = choices[this.rng.weighted(weights)];
    const link = this.graph.links[pick];
    ped.came = ped.link;
    ped.link = pick;
    ped.dir = link.from === node ? 1 : -1;
    ped.s = ped.dir > 0 ? 0 : link.length;
    if (link.kind === 'crossing' && !this.clear_(pick, vehicles)) {
      ped.state = 'waiting';
      return false;
    }
    return true;
  }

  /** Whether a crossing may be stepped onto: walk signal, and no vehicle about to reach it. */
  private clear_(link: number, vehicles: readonly Vehicle[]): boolean {
    if (!this.walkSignal(link)) return false;
    const l = this.graph.links[link];
    const mid = l.pointAt(l.length / 2, { x: 0, y: 0, z: 0, dx: 0, dz: 1 });
    for (const v of vehicles) {
      const [rx, rz] = [mid.x - v.x, mid.z - v.z];
      const d = Math.hypot(rx, rz);
      if (d < 6) return false;
      if (d > CROSS_CLEAR) continue;
      const towards = (rx * Math.sin(v.heading) + rz * Math.cos(v.heading)) / d;
      if (towards > 0.5 && (v.speed * towards > 0.5 ? d / (v.speed * towards) : Infinity) < CROSS_TIME) return false;
    }
    return true;
  }

  /** Starts an evasion (from the perception). */
  private startEvasion(ped: Pedestrian, e: Evasion): void {
    ped.evasion = { ...e, t: 0, moved: 0 };
    ped.state = MOVE_STATE[e.move];
    if (e.move !== 'freeze') [ped.awayX, ped.awayZ] = [e.dirX, e.dirZ];
  }

  /**
   * An evasion's step: a hesitation, the move (off its path up to `EVADE_OFFSET`, then along
   * it), then its hold (frozen, or down after a dive, then getting up).
   */
  private evade(ped: Pedestrian, e: NonNullable<Pedestrian['evasion']>, dt: number): void {
    e.t += dt;
    const moving = e.t > e.delay && e.moved < e.distance;
    if (moving) {
      let by = Math.min(e.speed * dt, e.distance - e.moved);
      e.moved += by;
      // Off its path first, as far as it may go.
      const off = Math.hypot(ped.ox, ped.oz);
      const [nx, nz] = [ped.ox + e.dirX * by, ped.oz + e.dirZ * by];
      const room = Math.max(0, EVADE_OFFSET - off);
      if (Math.hypot(nx, nz) <= EVADE_OFFSET || Math.hypot(nx, nz) < off) {
        [ped.ox, ped.oz] = [nx, nz];
        by = 0;
      } else {
        const step = Math.min(by, room);
        ped.ox += e.dirX * step;
        ped.oz += e.dirZ * step;
        by -= step;
      }
      // The rest along its path, the way nearer its direction.
      if (by > 0) {
        const l = this.graph.links[ped.link];
        const w = l.pointAt(ped.s, this.point);
        const way = w.dx * e.dirX + w.dz * e.dirZ >= 0 ? 1 : -1;
        ped.s = clamp(ped.s + way * by, 0, l.length);
      }
      ped.stride += e.speed * dt * 2.6;
      const f = e.distance > 0 ? e.moved / e.distance : 1;
      if (e.move === 'jump' || e.move === 'dive') ped.lift = e.lift * 4 * f * (1 - f);
      if (e.move === 'dive') ped.lean = Math.min(1, f * 1.6);
      return;
    }
    if (e.t <= e.delay) return;
    ped.lift = 0;
    // The hold: frozen, or on the ground (a dive), then getting up.
    const held = e.t - e.delay - (e.speed > 0 ? e.distance / e.speed : 0);
    if (e.move === 'dive') {
      ped.state = 'down';
      ped.lean = held < e.hold ? 1 : Math.max(0, 1 - (held - e.hold) / GET_UP);
      if (held < e.hold + GET_UP) return;
    } else if (e.move === 'freeze' && held < e.hold) return;
    // Done: back to walking (waiting again just before a crossing).
    ped.evasion = undefined;
    ped.lean = 0;
    const l = this.graph.links[ped.link];
    const entry = ped.dir > 0 ? ped.s === 0 : ped.s === l.length;
    ped.state = l.kind === 'crossing' && entry ? 'waiting' : 'walking';
  }

  /** A vehicle closing in: step back from its path, or run. */
  private lookOut(ped: Pedestrian, dt: number, vehicles: readonly Vehicle[]): void {
    ped.fright = Math.max(0, ped.fright - dt);
    const p = this.position(ped, { x: 0, y: 0, z: 0, dx: 0, dz: 1 });
    for (const v of vehicles) {
      if (v.speed < ALARM_SPEED) continue;
      const [rx, rz] = [p.x - v.x, p.z - v.z];
      const d = Math.hypot(rx, rz);
      if (d > ALARM_DISTANCE) continue;
      const [hx, hz] = [Math.sin(v.heading), Math.cos(v.heading)];
      const ahead = rx * hx + rz * hz;
      const side = rx * hz - rz * hx;
      // Coming at it: ahead of the vehicle and within a car's width or two of its path.
      if (ahead < 0 || Math.abs(side) > 3.5) continue;
      // On a sidewalk: away from its road. Elsewhere: away from the vehicle's path, to the
      // side it is on (straight ahead: to its left).
      const link = this.graph.links[ped.link];
      if (link.kind === 'walk' && link.outward) {
        const w = link.pointAt(ped.s, { x: 0, y: 0, z: 0, dx: 0, dz: 1 });
        [ped.awayX, ped.awayZ] = [-w.dz * link.outward, w.dx * link.outward];
      } else {
        const s = side >= 0 ? 1 : -1;
        [ped.awayX, ped.awayZ] = [hz * s, -hx * s];
      }
      ped.fright = FRIGHT;
      ped.state = v.speed > RUN_SPEED ? 'running' : 'stepping';
    }
    if (ped.fright === 0 && (ped.state === 'running' || ped.state === 'stepping')) {
      // Frightened just before a crossing: wait for it again.
      const l = this.graph.links[ped.link];
      const entry = ped.dir > 0 ? ped.s === 0 : ped.s === l.length;
      ped.state = l.kind === 'crossing' && entry ? 'waiting' : 'walking';
    }
  }

  private spawn(focus: { x: number; z: number }): void {
    const first = !this.started;
    this.started = true;
    const attempts = first ? this.density * 3 : 2;
    // Cells with sidewalks in the ring where they may appear (anywhere near at the start).
    const cells = this.graph.walksAround(focus.x, focus.z, first ? 0 : this.spawnMin, this.radius);
    if (!cells.length) return;
    for (let k = 0; k < attempts && this.peds.length < this.density; k++) {
      const walks = cells[this.rng.int(cells.length)];
      const link = walks[this.rng.int(walks.length)];
      const l = this.graph.links[link];
      const s = this.rng.range(0, l.length);
      const p = l.pointAt(s, { x: 0, y: 0, z: 0, dx: 0, dz: 1 });
      const d = Math.hypot(p.x - focus.x, p.z - focus.z);
      if (d > this.radius || d < (first ? 10 : this.spawnMin)) continue;
      const dir: 1 | -1 = this.rng.next() < 0.5 ? 1 : -1;
      const pace = this.rng.range(1.1, 1.6);
      const look = this.rng.int(LOOKS);
      this.peds.push(new Pedestrian(this.nextId++, link, dir, s, pace, look));
    }
  }
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
