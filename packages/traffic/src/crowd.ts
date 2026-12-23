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
 * - **Contact** (layer 3). A moving car touching a pedestrian staggers it or knocks it down: it
 *   is thrown (up from a fast car), tumbles, spins and slides to a stop, stays down for a time
 *   by the hit's severity, then gets up: fast and running when the car is still close; calmly
 *   otherwise, then shaking the dust off, rubbing an arm, or limping. Each knock is reported in
 *   `hits` for the step (the game pushes the car back). Down, it is an obstacle for traffic.
 * - **Bystanders** (layer 4). A knock down makes an `Incident`. Those who witness it take a
 *   part: with the car close or moving, most scatter, some watch or film; once the car has
 *   stopped by the one it knocked down, the rest help it up, come at the car (banging on it:
 *   `bangs`), watch, film or walk off.
 *
 * - **Walls.** Nobody goes into one of the `buildings`: a step off the path stops at a wall
 *   or slides along it (one running turns along it), and a walker whose sidewalk runs into a
 *   building turns back.
 * - **Standing cars.** A walker goes round a car standing in its way (stopped on a crossing, or
 *   on the sidewalk), on the side with less to go.
 *
 * Deterministic for a seed and the same focus and vehicles each step.
 */
import type {
  Part,
  Scene,
  Evasion,
  GetUp,
  Knock,
  Move,
  Outcome,
  Perception,
  PerceivingPed,
  PerceivedCar,
  Threat,
} from './perception.ts';
import { Rng } from './rng.ts';
import { Buildings, WALL_GAP, type Outline, type Slide } from './buildings.ts';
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

/**
 * A vehicle pedestrians look out for: an `id` (for perception; default its index), its horn, and
 * half its length and width (a usual car's when not given).
 */
export type Vehicle = Pick<Obstacle, 'x' | 'z' | 'heading' | 'speed'> & {
  id?: number;
  horn?: boolean;
  halfLength?: number;
  halfWidth?: number;
};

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
/** A vehicle slower than this stands: pedestrians go round it, m/s. */
const STANDING_SPEED = 1.5;
/** They start round it this far before it, metres. */
const ROUND_AHEAD = 1.5;
/** Half a usual car's length and width, metres. */
const HALF_LENGTH = 2.3;
const HALF_WIDTH = 0.95;
/** A walker looks this far ahead for a building on its path, metres. */
const WALL_AHEAD = 0.5;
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
  /** On the ground (after a dive, or knocked down). */
  | 'down'
  /** Pushed by a slow car, keeping its feet. */
  | 'staggering'
  /** Thrown by a car: in the air, tumbling, sliding. */
  | 'knocked'
  | 'getting-up'
  /** After a knock: shaking the dust off, rubbing an arm, limping. */
  | 'shaking'
  | 'rubbing'
  | 'limping'
  /** Bystanders. */
  | 'watching'
  | 'filming'
  | 'kneeling'
  | 'helping'
  | 'confronting'
  | 'banging';

/** A car knocking someone down, and what bystanders make of it. */
export interface Incident {
  id: number;
  /** The pedestrian knocked down, and the car that did it. */
  victim: number;
  car: number;
  /** Where. */
  x: number;
  z: number;
  /** Seconds since. */
  age: number;
  /** Seconds the car has stood still near the victim; stopped once it has for `STOPPED_AFTER`. */
  still: number;
  /** The car still about, stopped by the victim, or gone (driven off). */
  scene: Scene;
  /** Seconds since the victim was back on its feet (or gone). */
  over: number;
}

/** A bystander banging on a car, as reported for a step. */
export interface Bang {
  ped: number;
  car: number;
  /** Where on the car (the side nearest the bystander). */
  x: number;
  z: number;
}

/**
 * What a pedestrian cries out (layer 5): the game's voices decide whether it is heard and
 * how it sounds. A scream when knocked down or diving; startled when jumping, running or
 * staggering; angry at a car it confronts (and at each bang); concerned on reaching someone
 * down; relieved on getting up (unless it runs).
 */
export const SHOUT_KINDS = ['scream', 'startled', 'angry', 'concerned', 'relieved'] as const;
export type ShoutKind = (typeof SHOUT_KINDS)[number];

export interface Shout {
  ped: number;
  kind: ShoutKind;
  x: number;
  z: number;
}

/** A pedestrian's part in an incident. */
export interface Bystanding extends Part {
  incident: number;
  phase: 'waiting' | 'going' | 'at';
  /** Seconds since it took the part (and since it arrived). */
  t: number;
  at: number;
  /** Seconds to its next bang on the car (confronting). */
  bang: number;
  /** Whether it has had its second part (once the car stopped). */
  second: boolean;
  /** Seconds since its last bang. */
  banged: number;
  /** Whether it has said its piece on arriving. */
  said: boolean;
}

/** Standing about (waiting, watching): the idle sway and glances, radians of stride a second. */
const IDLE_RATE = 0.9;
/** On a phone, it walks at this share of its pace. */
const PHONE_PACE = 0.8;

/** A bang shows (leaning into it) this long, seconds. */
const BANG_SHOWN = 0.3;

/** A car standing this long by the one it knocked down has stopped, seconds. */
export const STOPPED_AFTER = 1.5;
/** Near the victim for that: metres. */
const STOPPED_WITHIN = 25;
/** Further than this from the victim, the car has gone: metres. */
const GONE_BEYOND = 40;
/** An incident ends this long after the victim is up, seconds. */
const INCIDENT_AFTER = 8;
/** Witnesses are looked for every this many steps. */
const RECRUIT_EVERY = 10;

/** A car knocking a pedestrian, as reported for a step. */
export interface Hit {
  ped: number;
  car: number;
  outcome: Outcome;
  severity: number;
  /** Where, and how the pedestrian was thrown (m/s). */
  x: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
}

/** A knock being lived through. */
export interface Knocked extends Knock {
  phase: 'thrown' | 'down' | 'rising' | 'after';
  /** Seconds in this phase. */
  t: number;
  /** Height above the ground, metres. */
  y: number;
  /** Head over heels, radians (0 upright, π/2 face down, −π/2 on its back). */
  pitch: number;
  /** The lean it gets up from. */
  from: number;
  getUp?: GetUp;
}

const GRAVITY = 9.81;
/** How fast a pedestrian sliding on the ground slows, m/s². */
const SLIDE = 7;
/** Pace while limping, of its own. */
const LIMP_PACE = 0.45;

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
  /** Going round a standing car: the side it takes, +1 for (-dz, dx) of its way, -1 the other. */
  round?: 1 | -1;
  /** Walking phase (radians), for the walk animation. */
  stride = 0;
  /** The vehicles it has noticed, the most threatening first (empty when not perceiving). */
  threats: Threat[] = [];
  /** The evasion under way, with seconds since it started and metres moved. */
  evasion?: Evasion & { t: number; moved: number };
  /** Height above the ground (a jump or a dive), metres. */
  lift = 0;
  /** Forward lean in quarter turns: 0 standing, 1 lying face down, −1 on its back. */
  lean = 0;
  /** Knocked by a car: thrown, down, getting up, recovering. */
  knock?: Knocked;
  /** Seconds left limping. */
  limp = 0;
  /** Its part as a bystander, if it has one. */
  bystander?: Bystanding;
  /** Looking at a phone (from its traits): it walks slower, head down. */
  phone = false;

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
  /** The buildings they stay out of. */
  buildings = new Buildings();
  /** This step's standing vehicles, and their outlines. */
  private readonly standing: Vehicle[] = [];
  private standingOutlines: Outline[] = [];
  private readonly perceiving: PerceivingPed[] = [];
  private readonly perceived: PerceivedCar[] = [];
  /** The knocks of the last step. */
  readonly hits: Hit[] = [];
  /** Bystanders banging on cars in the last step. */
  readonly bangs: Bang[] = [];
  /** Knock-downs bystanders are reacting to. */
  readonly incidents: Incident[] = [];
  /** What pedestrians cried out in the last step. */
  readonly shouts: Shout[] = [];
  private nextIncident = 1;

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
    this.hits.length = 0;
    this.bangs.length = 0;
    this.shouts.length = 0;
    this.standing.length = 0;
    for (const v of vehicles) if (Math.abs(v.speed) < STANDING_SPEED) this.standing.push(v);
    this.standingOutlines = this.standing.map(outlineOf);
    const gone: Pedestrian[] = [];
    for (const ped of this.peds) {
      const p = this.position(ped);
      const d = focus ? Math.hypot(p.x - focus.x, p.z - focus.z) : 0;
      // Too far, or inside a building (one that loaded around it).
      if ((focus && d > this.radius + 40) || this.buildings.inside(p.x, p.z)) {
        gone.push(ped);
        continue;
      }
      let step = dt;
      if (
        d > this.nearRadius &&
        !ped.evasion &&
        !ped.knock &&
        !ped.bystander &&
        ped.state !== 'running' &&
        ped.state !== 'stepping'
      ) {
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
    if (this.perception) {
      this.perceive(this.perception, dt, vehicles);
      this.witness(this.perception, dt, vehicles);
    }
  }

  /** Layer 1: the threats each pedestrian near a moving or honking vehicle perceives. */
  private perceive(perception: Perception, dt: number, vehicles: readonly Vehicle[]): void {
    this.perceived.length = 0;
    vehicles.forEach((v, k) => {
      if (Math.abs(v.speed) > 1 || v.horn) this.perceived.push({ ...v, id: v.id ?? k });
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
      const down = !!ped.knock && ped.knock.phase !== 'after';
      const free = !ped.evasion && !ped.knock;
      this.perceiving.push({ id: ped.id, x: p.x, z: p.z, facing, free, down, hintX, hintZ });
    }
    const perceived = perception.perceive(this.perceiving, this.perceived, dt);
    for (const ped of this.peds) {
      const r = perceived.get(ped.id);
      if (!r) continue;
      ped.threats = r.threats;
      if (r.knock) this.startKnock(ped, r.knock);
      else if (r.evasion && !ped.evasion) this.startEvasion(ped, r.evasion);
    }
  }

  /** Where a pedestrian is (on its path, plus any sidestep), facing the way it walks. */
  position(ped: Pedestrian, out: WalkPoint = this.point): WalkPoint {
    this.graph.links[ped.link].pointAt(ped.s, out);
    if (ped.dir < 0) [out.dx, out.dz] = [-out.dx, -out.dz];
    if (ped.knock || ped.bystander || (ped.evasion ? ped.evasion.move !== 'freeze' : ped.state === 'running'))
      [out.dx, out.dz] = [ped.awayX, ped.awayZ];
    out.x += ped.ox;
    out.z += ped.oz;
    return out;
  }

  /** Pedestrians on a crossing or knocked down, as obstacles for traffic (in the road). */
  obstacles(): Obstacle[] {
    const out: Obstacle[] = [];
    for (const ped of this.peds) {
      const knocked = ped.knock && ped.knock.phase !== 'after';
      if (!knocked && (this.graph.links[ped.link].kind !== 'crossing' || ped.state === 'waiting')) continue;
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
    if (ped.knock) {
      this.knocked(ped, ped.knock, dt, vehicles);
      return;
    }
    if (ped.bystander) {
      this.bystand(ped, ped.bystander, dt, vehicles);
      return;
    }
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
      this.shift(ped, ped.awayX * moveBy, ped.awayZ * moveBy);
      if (link.kind === 'crossing') ped.s = clamp(ped.s + ped.dir * RUN * dt, 0, link.length);
      ped.stride += speed * dt * 2.6;
      return;
    }
    if (ped.state !== 'waiting' && this.goRound(ped, dt)) return;
    // Back onto its path.
    const back = Math.max(0, 1 - (1.5 * dt) / Math.max(0.2, Math.hypot(ped.ox, ped.oz)));
    if (ped.ox || ped.oz) this.shift(ped, ped.ox * (back - 1), ped.oz * (back - 1));
    if (ped.state === 'waiting') {
      if (this.clear_(ped.link, vehicles)) ped.state = 'walking';
      else {
        // Shifting its weight, looking about.
        ped.stride += IDLE_RATE * dt;
        return;
      }
    }
    if (ped.limp > 0) ped.limp = Math.max(0, ped.limp - dt);
    if (ped.state === 'walking' || ped.state === 'limping') ped.state = ped.limp > 0 ? 'limping' : 'walking';
    let left = ped.pace * (ped.limp > 0 ? LIMP_PACE : 1) * (ped.phone ? PHONE_PACE : 1) * dt;
    ped.stride += left * 2.6;
    for (let hop = 0; hop < 3 && left > 0; hop++) {
      const l = this.graph.links[ped.link];
      const end = ped.dir > 0 ? l.length : 0;
      const room = Math.abs(end - ped.s);
      if (this.walled(ped, ped.dir)) {
        // Its sidewalk runs into a building: back the other way, if there is one.
        if (!this.walled(ped, -ped.dir)) ped.dir = ped.dir > 0 ? -1 : 1;
        return;
      }
      if (left < room) {
        ped.s += ped.dir * left;
        return;
      }
      ped.s = end;
      left -= room;
      if (!this.next(ped, vehicles)) return;
    }
  }

  /** Moves it off its path by (dx, dz), as far as walls let it; what it did when one was in the way. */
  private shift(ped: Pedestrian, dx: number, dz: number): Slide | undefined {
    const p = this.position(ped, { x: 0, y: 0, z: 0, dx: 0, dz: 1 });
    const slid = this.buildings.slide(p.x, p.z, dx, dz, this.standingOutlines);
    ped.ox += slid.dx;
    ped.oz += slid.dz;
    return slid.wall && slid;
  }

  /** An evasion's move by `by` metres; one running turns along a wall it meets. */
  private dodge(ped: Pedestrian, e: NonNullable<Pedestrian['evasion']>, by: number): void {
    const slid = this.shift(ped, e.dirX * by, e.dirZ * by);
    if (!slid?.wall || e.move !== 'run') return;
    [e.dirX, e.dirZ] = slid.wall;
    [ped.awayX, ped.awayZ] = slid.wall;
  }

  /**
   * Round a standing car on its way: aside first, to the side with less to go, then on past it,
   * keeping its offset until the car is behind it. False when no car is in its way.
   */
  private goRound(ped: Pedestrian, dt: number): boolean {
    if (!this.standing.length) {
      ped.round = undefined;
      return false;
    }
    const p = this.position(ped, { x: 0, y: 0, z: 0, dx: 0, dz: 1 });
    for (const v of this.standing) {
      const [rx, rz] = [v.x - p.x, v.z - p.z];
      if (Math.abs(rx) > 8 || Math.abs(rz) > 8) continue;
      // The car's reach along its way and across it.
      const [hl, hw] = [v.halfLength ?? HALF_LENGTH, v.halfWidth ?? HALF_WIDTH];
      const [fx, fz] = [Math.sin(v.heading), Math.cos(v.heading)];
      const [cos, sin] = [Math.abs(fx * p.dx + fz * p.dz), Math.abs(fx * p.dz - fz * p.dx)];
      const reach = cos * hl + sin * hw + WALL_GAP;
      const width = sin * hl + cos * hw + WALL_GAP + 0.05;
      const ahead = rx * p.dx + rz * p.dz;
      if (ahead < -reach || ahead > reach + ROUND_AHEAD) continue;
      // Across: how far the car's middle is to the (-dz, dx) side of it, and of its path.
      const across = -rx * p.dz + rz * p.dx;
      const onPath = across - ped.ox * p.dz + ped.oz * p.dx;
      if (Math.abs(across) >= width && Math.abs(onPath) >= width) continue;
      const pace = ped.pace * dt;
      if (Math.abs(across) < width) {
        const side = ped.round ?? (across > 0 ? -1 : 1);
        ped.round = side;
        // Aside to clear it, and on as far as its bumper.
        const by = Math.min(pace, Math.max(0, across * side + width));
        if (this.shift(ped, -p.dz * side * by, p.dx * side * by)?.wall) ped.round = side > 0 ? -1 : 1;
        ped.stride += pace * 2.6;
        if (ahead > reach + 0.1) this.advance(ped, pace * 0.5);
        return true;
      }
      // Beside it: straight on past it.
      ped.stride += pace * 2.6;
      this.advance(ped, pace);
      return true;
    }
    ped.round = undefined;
    return false;
  }

  /** On along its link by `by` metres, no further than its end. */
  private advance(ped: Pedestrian, by: number): void {
    const l = this.graph.links[ped.link];
    if (!this.walled(ped, ped.dir)) ped.s = clamp(ped.s + ped.dir * by, 0, l.length);
  }

  /** Whether a building stands on its link just ahead of it, going `way` (+1 or -1). */
  private walled(ped: Pedestrian, way: number): boolean {
    const l = this.graph.links[ped.link];
    const p = l.pointAt(clamp(ped.s + way * WALL_AHEAD, 0, l.length), { x: 0, y: 0, z: 0, dx: 0, dz: 1 });
    return this.buildings.inside(p.x + ped.ox, p.z + ped.oz);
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
    // Getting out of a car's way comes before any part it had.
    ped.bystander = undefined;
    ped.evasion = { ...e, t: 0, moved: 0 };
    ped.state = MOVE_STATE[e.move];
    if (e.move === 'dive') this.shout(ped, 'scream');
    else if (e.move === 'jump' || e.move === 'run') this.shout(ped, 'startled');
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
        this.dodge(ped, e, by);
        by = 0;
      } else {
        const step = Math.min(by, room);
        this.dodge(ped, e, step);
        by -= step;
      }
      // The rest along its path, the way nearer its direction.
      if (by > 0) {
        const l = this.graph.links[ped.link];
        const w = l.pointAt(ped.s, this.point);
        const way = w.dx * e.dirX + w.dz * e.dirZ >= 0 ? 1 : -1;
        if (!this.walled(ped, way)) ped.s = clamp(ped.s + way * by, 0, l.length);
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

  /**
   * Bystanders: new knock-downs make incidents; each incident follows its car (stopped by the
   * victim or not) and ends a while after the victim is up; witnesses take their parts (a
   * second one once the car has stopped).
   */
  private witness(perception: Perception, dt: number, vehicles: readonly Vehicle[]): void {
    for (const h of this.hits) {
      if (h.outcome === 'stagger') continue;
      const inc = { id: this.nextIncident++, victim: h.ped, car: h.car, x: h.x, z: h.z, age: 0, still: 0, over: 0 };
      this.incidents.push({ ...inc, scene: 'car-about' });
    }
    const p: WalkPoint = { x: 0, y: 0, z: 0, dx: 0, dz: 1 };
    // A copy: ended incidents are taken out as it goes.
    for (const inc of this.incidents.slice()) {
      inc.age += dt;
      const victim = this.peds.find((q) => q.id === inc.victim);
      if (victim) {
        this.position(victim, p);
        [inc.x, inc.z] = [p.x, p.z];
      }
      const car = vehicles.find((v, i) => (v.id ?? i) === inc.car);
      const away = car ? Math.hypot(car.x - inc.x, car.z - inc.z) : Infinity;
      inc.still = away < STOPPED_WITHIN && Math.abs(car!.speed) < 0.8 ? inc.still + dt : 0;
      // Once stopped or gone, it stays so (a car driving off after stopping: still the scene
      // the bystanders took their parts in).
      const was = inc.scene;
      if (inc.scene === 'car-about' && inc.still >= STOPPED_AFTER) inc.scene = 'stopped';
      if (inc.scene === 'car-about' && away > GONE_BEYOND) inc.scene = 'gone';
      const settled = was !== inc.scene;
      if (!victim || !victim.knock) inc.over += dt;
      if (inc.over > INCIDENT_AFTER || inc.age > 90) {
        this.incidents.splice(this.incidents.indexOf(inc), 1);
        for (const q of this.peds) if (q.bystander?.incident === inc.id) this.released(q);
        continue;
      }
      if (!settled && (this.tick + inc.id) % RECRUIT_EVERY !== 0) continue;
      for (const ped of this.peds) {
        if (ped.id === inc.victim || ped.knock || ped.evasion) continue;
        const b = ped.bystander;
        // Once the car stops or goes, those watching or filming take a second part; others join.
        const settledNow = inc.scene !== 'car-about';
        if (b && (b.incident !== inc.id || b.second || !settledNow || (b.role !== 'watch' && b.role !== 'film')))
          continue;
        if (!b && ped.state !== 'walking' && ped.state !== 'waiting' && ped.state !== 'limping') continue;
        this.position(ped, p);
        if (!b && !perception.witnesses(ped.id, p.x, p.z, Math.atan2(p.dx, p.dz), inc.x, inc.z)) continue;
        const toCar = car ? Math.hypot(car.x - p.x, car.z - p.z) : Infinity;
        const part = perception.bystander(ped.id, Math.hypot(inc.x - p.x, inc.z - p.z), toCar, inc.scene);
        this.takePart(ped, inc, part, perception, car, !!b);
      }
    }
  }

  /** Takes a bystander's part in an incident. */
  private takePart(
    ped: Pedestrian,
    inc: Incident,
    part: Part,
    perception: Perception,
    car: Vehicle | undefined,
    second: boolean,
  ): void {
    if (part.role === 'scatter') {
      // Away from the car, as fast as it can.
      const p = this.position(ped, { x: 0, y: 0, z: 0, dx: 0, dz: 1 });
      let [dx, dz] = car ? [p.x - car.x, p.z - car.z] : [p.x - inc.x, p.z - inc.z];
      const n = Math.hypot(dx, dz) || 1;
      [dx, dz] = [dx / n, dz / n];
      ped.bystander = undefined;
      const run = { move: 'run' as const, car: inc.car, dirX: dx, dirZ: dz, delay: part.delay, speed: part.speed };
      this.startEvasion(ped, { ...run, distance: part.speed * part.duration, hold: 0, lift: 0 });
      return;
    }
    if (part.role === 'leave') {
      // On its way, away from the scene.
      this.released(ped);
      const l = this.graph.links[ped.link];
      const w = l.pointAt(ped.s, { x: 0, y: 0, z: 0, dx: 0, dz: 1 });
      const away = (w.x - inc.x) * w.dx + (w.z - inc.z) * w.dz;
      ped.dir = away >= 0 ? 1 : -1;
      return;
    }
    const bang = part.role === 'confront' ? perception.nextBang(ped.id) : 0;
    ped.bystander = {
      ...part,
      incident: inc.id,
      phase: 'waiting',
      t: 0,
      at: 0,
      bang,
      second,
      banged: BANG_SHOWN,
      said: false,
    };
  }

  /** A bystander's step: a moment to react, then going to where its part is, then playing it. */
  private bystand(ped: Pedestrian, b: Bystanding, dt: number, vehicles: readonly Vehicle[]): void {
    b.t += dt;
    const inc = this.incidents.find((i) => i.id === b.incident);
    if (!inc) {
      this.released(ped);
      return;
    }
    const p = this.position(ped, { x: 0, y: 0, z: 0, dx: 0, dz: 1 });
    const car = vehicles.find((v, i) => (v.id ?? i) === inc.car);
    // Where its part is: by the victim, by the car, or here (watching).
    let target: [number, number] | undefined;
    let face: [number, number] = [inc.x, inc.z];
    if (b.role === 'help') {
      // Beside the victim, on its own side.
      const [dx, dz] = [p.x - inc.x, p.z - inc.z];
      const n = Math.hypot(dx, dz) || 1;
      target = [inc.x + (dx / n) * 0.9, inc.z + (dz / n) * 0.9];
    } else if (b.role === 'confront') {
      if (!car || Math.abs(car.speed) > 1.5) {
        // The car is off: it has had its say.
        this.released(ped);
        return;
      }
      // At the car's side nearest to it.
      const [fx, fz] = [Math.sin(car.heading), Math.cos(car.heading)];
      const side = (p.x - car.x) * fz - (p.z - car.z) * fx >= 0 ? 1 : -1;
      const along = Math.max(-1.6, Math.min(1.6, (p.x - car.x) * fx + (p.z - car.z) * fz));
      target = [car.x + fx * along + fz * side * 1.6, car.z + fz * along - fx * side * 1.6];
      face = [car.x + fx * along, car.z + fz * along];
    }
    if (b.phase === 'waiting') {
      ped.state = b.role === 'film' ? 'filming' : 'watching';
      this.faceTo(ped, p, face);
      if (b.t >= b.delay) b.phase = target ? 'going' : 'at';
      return;
    }
    if (b.phase === 'going' && target) {
      const [dx, dz] = [target[0] - p.x, target[1] - p.z];
      const d = Math.hypot(dx, dz);
      const by = Math.min(d, b.speed * dt);
      this.shift(ped, (dx / (d || 1)) * by, (dz / (d || 1)) * by);
      [ped.awayX, ped.awayZ] = [dx / (d || 1), dz / (d || 1)];
      ped.stride += by * 2.6;
      ped.state = b.role === 'help' ? 'walking' : 'confronting';
      if (d < 0.3) {
        b.phase = 'at';
        b.at = 0;
        // A word on arriving (once: not again if it has to move up).
        if (!b.said) this.shout(ped, b.role === 'help' ? 'concerned' : 'angry');
        b.said = true;
      }
      return;
    }
    b.at += dt;
    this.faceTo(ped, p, face);
    const victim = this.peds.find((q) => q.id === inc.victim);
    switch (b.role) {
      case 'watch':
      case 'film':
        ped.state = b.role === 'film' ? 'filming' : 'watching';
        ped.stride += IDLE_RATE * dt;
        if (b.at >= b.duration) this.released(ped);
        return;
      case 'help': {
        // Kneeling by it while it is down, helping it up, then done.
        const k = victim?.knock;
        if (!k || k.phase === 'after') {
          this.released(ped);
          return;
        }
        ped.state = k.phase === 'rising' ? 'helping' : 'kneeling';
        if (target && Math.hypot(target[0] - p.x, target[1] - p.z) > 1.5) b.phase = 'going';
        return;
      }
      case 'confront': {
        // Yelling and gesturing, banging on the car now and then (a moment of 'banging' each).
        ped.stride += dt * 8;
        b.bang -= dt;
        if (b.bang <= 0) {
          this.bangs.push({ ped: ped.id, car: inc.car, x: face[0], z: face[1] });
          this.shout(ped, 'angry');
          b.bang = this.perception?.nextBang(ped.id) ?? 1;
          b.banged = 0;
        }
        b.banged += dt;
        ped.state = b.banged < BANG_SHOWN ? 'banging' : 'confronting';
        if (target && Math.hypot(target[0] - p.x, target[1] - p.z) > 2) b.phase = 'going';
        if (b.at >= b.duration) this.released(ped);
        return;
      }
      default:
        this.released(ped);
    }
  }

  /**
   * Puts a pedestrian at (x, z), for the lab and tests: on its way again from there, or
   * `frozen` (not seeing anything) for that many seconds.
   */
  stage(ped: Pedestrian, x: number, z: number, frozen = 0): void {
    const p = this.position(ped, { x: 0, y: 0, z: 0, dx: 0, dz: 1 });
    ped.ox += x - p.x;
    ped.oz += z - p.z;
    ped.knock = undefined;
    ped.bystander = undefined;
    ped.lift = 0;
    ped.lean = 0;
    ped.evasion = undefined;
    ped.state = 'walking';
    if (frozen > 0) {
      const still = { move: 'freeze' as const, car: -1, dirX: 0, dirZ: 0, delay: 0, speed: 0, distance: 0 };
      this.startEvasion(ped, { ...still, hold: frozen, lift: 0 });
    }
  }

  /** Cries out (where it is). */
  private shout(ped: Pedestrian, kind: ShoutKind): void {
    const p = this.position(ped);
    this.shouts.push({ ped: ped.id, kind, x: p.x, z: p.z });
  }

  /** Faces a point (standing). */
  private faceTo(ped: Pedestrian, p: { x: number; z: number }, [x, z]: [number, number]): void {
    const [dx, dz] = [x - p.x, z - p.z];
    const n = Math.hypot(dx, dz);
    if (n > 0.1) [ped.awayX, ped.awayZ] = [dx / n, dz / n];
  }

  /** Done with its part: on its way again. */
  private released(ped: Pedestrian): void {
    ped.bystander = undefined;
    if (!ped.knock && !ped.evasion) ped.state = ped.limp > 0 ? 'limping' : 'walking';
  }

  /** A car has knocked it (from the perception): thrown, or staggering. */
  private startKnock(ped: Pedestrian, k: Knock): void {
    const p = this.position(ped, { x: 0, y: 0, z: 0, dx: 0, dz: 1 });
    ped.evasion = undefined;
    // Its facing as it is hit; the knock spins it from there.
    [ped.awayX, ped.awayZ] = [p.dx, p.dz];
    const pitch = (ped.lean * Math.PI) / 2;
    ped.knock = { ...k, phase: 'thrown', t: 0, y: ped.lift, pitch, from: 0 };
    this.shout(ped, k.outcome === 'stagger' ? 'startled' : 'scream');
    ped.state = k.outcome === 'stagger' ? 'staggering' : 'knocked';
    this.hits.push({
      ped: ped.id,
      car: k.car,
      outcome: k.outcome,
      severity: k.severity,
      x: p.x,
      z: p.z,
      vx: k.vx,
      vy: k.vy,
      vz: k.vz,
    });
  }

  /**
   * A knock's step: thrown (flying, tumbling and spinning, then sliding to a stop), down for its
   * time, getting up (deciding how by where the car is then), then its recovery.
   */
  private knocked(ped: Pedestrian, k: Knocked, dt: number, vehicles: readonly Vehicle[]): void {
    k.t += dt;
    if (k.phase === 'thrown') {
      // Against a wall it keeps only its speed along it.
      const slid = this.shift(ped, k.vx * dt, k.vz * dt);
      if (slid && dt > 0) [k.vx, k.vz] = [slid.dx / dt, slid.dz / dt];
      const airborne = k.y > 0 || k.vy > 0;
      if (airborne) {
        k.vy -= GRAVITY * dt;
        k.y = Math.max(0, k.y + k.vy * dt);
        k.pitch += k.tumble * dt;
        if (k.y === 0) {
          // Landing takes some of its speed.
          k.vy = 0;
          k.vx *= 0.6;
          k.vz *= 0.6;
        }
      } else {
        const v = Math.hypot(k.vx, k.vz);
        const f = v > 0 ? Math.max(0, v - SLIDE * dt) / v : 0;
        k.vx *= f;
        k.vz *= f;
        k.spin *= Math.max(0, 1 - 3 * dt);
        if (k.outcome !== 'stagger') {
          // Rolling onto its front or back, whichever is nearer.
          const lying = Math.PI / 2 + Math.round((k.pitch - Math.PI / 2) / Math.PI) * Math.PI;
          k.pitch += (lying - k.pitch) * Math.min(1, 8 * dt);
        }
      }
      // Spun about the vertical.
      const a = k.spin * dt;
      [ped.awayX, ped.awayZ] = [
        ped.awayX * Math.cos(a) + ped.awayZ * Math.sin(a),
        -ped.awayX * Math.sin(a) + ped.awayZ * Math.cos(a),
      ];
      ped.lift = k.y;
      const still = !airborne && Math.hypot(k.vx, k.vz) < 0.15;
      if (k.outcome === 'stagger') {
        ped.stride += Math.hypot(k.vx, k.vz) * dt * 2.6;
        if (still && k.t > 0.4) this.recovered(ped);
        return;
      }
      ped.lean = k.pitch / (Math.PI / 2);
      if (still) {
        // At rest: face down or on its back.
        ped.lean = Math.sin(k.pitch) >= 0 ? 1 : -1;
        k.phase = 'down';
        k.t = 0;
        ped.state = 'down';
      }
      return;
    }
    if (k.phase === 'down') {
      if (k.t < k.down) return;
      // How it gets up depends on where the car is now.
      const p = this.position(ped, { x: 0, y: 0, z: 0, dx: 0, dz: 1 });
      const car = vehicles.find((v, i) => (v.id ?? i) === k.car);
      const distance = car ? Math.hypot(car.x - p.x, car.z - p.z) : Infinity;
      k.getUp = this.perception?.getUp(ped.id, k.severity, distance) ?? { recovery: 'shake-off', rise: 1.5, after: 2 };
      k.phase = 'rising';
      k.t = 0;
      k.from = ped.lean;
      ped.state = 'getting-up';
      return;
    }
    const g = k.getUp!;
    if (k.phase === 'rising') {
      const f = Math.min(1, k.t / g.rise);
      // Eased: slow to start, quick at the end.
      ped.lean = k.from * (1 - f * f * (3 - 2 * f));
      if (f < 1) return;
      ped.lean = 0;
      k.phase = 'after';
      k.t = 0;
      // Up: a groan or a sigh, unless it runs for it (startled, as it goes).
      if (g.recovery !== 'flee') this.shout(ped, 'relieved');
      if (g.recovery === 'flee') {
        // Away from the car, as fast as it can.
        const p = this.position(ped, { x: 0, y: 0, z: 0, dx: 0, dz: 1 });
        const car = vehicles.find((v, i) => (v.id ?? i) === k.car);
        let [dx, dz] = car ? [p.x - car.x, p.z - car.z] : [ped.awayX, ped.awayZ];
        const n = Math.hypot(dx, dz) || 1;
        [dx, dz] = [dx / n, dz / n];
        const agility = this.perception?.traits(ped.id).agility ?? 0.7;
        const speed = 3.5 + 3 * agility;
        ped.knock = undefined;
        const run = {
          move: 'run' as const,
          car: k.car,
          dirX: dx,
          dirZ: dz,
          delay: 0,
          speed,
          distance: speed * g.after,
        };
        this.startEvasion(ped, { ...run, hold: 0, lift: 0 });
        return;
      }
      if (g.recovery === 'limp') {
        ped.limp = g.after;
        this.recovered(ped);
        return;
      }
      ped.state = g.recovery === 'shake-off' ? 'shaking' : 'rubbing';
      return;
    }
    // Shaking the dust off, or rubbing an arm, standing.
    ped.stride += dt * 9;
    if (k.t >= g.after) this.recovered(ped);
  }

  /** Back on its feet and on its way (waiting again just before a crossing). */
  private recovered(ped: Pedestrian): void {
    ped.knock = undefined;
    ped.lean = 0;
    ped.lift = 0;
    const l = this.graph.links[ped.link];
    const entry = ped.dir > 0 ? ped.s === 0 : ped.s === l.length;
    ped.state = l.kind === 'crossing' && entry ? 'waiting' : ped.limp > 0 ? 'limping' : 'walking';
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
      if (d > this.radius || d < (first ? 10 : this.spawnMin) || this.buildings.inside(p.x, p.z)) continue;
      const dir: 1 | -1 = this.rng.next() < 0.5 ? 1 : -1;
      const pace = this.rng.range(1.1, 1.6);
      const look = this.rng.int(LOOKS);
      const ped = new Pedestrian(this.nextId++, link, dir, s, pace, look);
      ped.phone = this.perception?.traits(ped.id).onPhone ?? false;
      this.peds.push(ped);
    }
  }
}

/** A vehicle's outline from above. */
function outlineOf(v: Vehicle): Outline {
  const [hl, hw] = [v.halfLength ?? HALF_LENGTH, v.halfWidth ?? HALF_WIDTH];
  const [fx, fz] = [Math.sin(v.heading), Math.cos(v.heading)];
  return [
    [1, 1],
    [1, -1],
    [-1, -1],
    [-1, 1],
  ].map(([l, w]) => [v.x + fx * hl * l + fz * hw * w, v.z + fz * hl * l - fx * hw * w]);
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
