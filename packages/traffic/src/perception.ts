/**
 * Pedestrians' perception of cars, their evasion and being knocked down: layers 1 to 3 of their
 * behaviour (docs/pedestrians.md), run in the Rust core (crates/traffic-core/src/perception.rs,
 * evasion.rs and contact.rs, in the physics WASM module) so they are the same in every
 * browser.
 *
 * - **Perception.** Each pedestrian has seeded traits; it sees cars in its view cone and hears
 *   them by their speed and horn, reacts after its reaction time, and weighs each car's time to
 *   collision into a scare.
 * - **Evasion.** A pedestrian free to move whose top threat scares it enough picks a move:
 *   freeze, step back, sidestep, run, jump or dive, which way, and how (`Evasion`).
 * - **Contact.** A moving car touching a pedestrian staggers it, or knocks it down and throws
 *   it (`Knock`); `getUp` says how it gets up once its time down is over.
 * - **Bystanders.** Those who witness a knock (`witnesses`) each take a part (`bystander`):
 *   scatter, watch, film; once the car has stopped, also help or confront the driver, or leave
 *   (once it has gone, help but nobody to confront).
 */
import {
  EVASION_FIELDS,
  KNOCK_FIELDS,
  PERCEIVE_CAR_FIELDS,
  PERCEIVE_PED_FIELDS,
  PERCEIVE_THREAT_FIELDS,
  PERCEIVE_THREATS,
  type PhysicsModule,
  type Perceiver,
} from '@meridian/physics';

export interface Traits {
  /** Seconds from noticing a car to reacting to it (0.2 .. 1.2). */
  reaction: number;
  /** 0 .. 1: how much it looks around. */
  attentiveness: number;
  /** Looking at its phone: a narrow view cone, and less heard. */
  onPhone: boolean;
  /** 0 .. 1: how quick on its feet. */
  agility: number;
  /** -1 (calm) .. 1 (hot-headed). */
  temperament: number;
}

/** What a pedestrian makes of one car. */
export interface Threat {
  /** The car's id (the perceived vehicle's `id`). */
  car: number;
  seen: boolean;
  heard: boolean;
  /** Noticed for its reaction time. */
  reacted: boolean;
  /** Seconds until the car reaches it on its present course; Infinity: it won't. */
  ttc: number;
  /** How close the car's path passes, metres. */
  miss: number;
  /** How fast it closes in, m/s. */
  closing: number;
  /** Seconds left to act once reacted (negative: too late); Infinity when no collision. */
  margin: number;
  /** 0 .. 1. */
  scare: number;
}

/** A pedestrian as perception needs it. */
export interface PerceivingPed {
  id: number;
  x: number;
  z: number;
  /** Radians about +y from +z. */
  facing: number;
  /** Free to start an evasion (not in one already). */
  free?: boolean;
  /** Knocked down already: no evasion, and no car knocks it again. */
  down?: boolean;
  /** The way it would rather go when it evades (a unit vector), if any: away from the road. */
  hintX?: number;
  hintZ?: number;
}

/** The evasion moves. */
export const MOVES = ['freeze', 'step-back', 'sidestep', 'run', 'jump', 'dive'] as const;
export type Move = (typeof MOVES)[number];

/** A pedestrian's way out of a car's path. */
export interface Evasion {
  move: Move;
  /** The car it gets away from. */
  car: number;
  /** Unit direction it moves in (0, 0 for a freeze). */
  dirX: number;
  dirZ: number;
  /** Seconds before it moves. */
  delay: number;
  /** m/s, and metres it goes. */
  speed: number;
  distance: number;
  /** Seconds it holds afterwards: frozen, or on the ground after a dive. */
  hold: number;
  /** Highest point of a jump or dive above the ground, metres. */
  lift: number;
}

/** A pedestrian's mass, kg (crates/traffic-core/src/contact.rs): a knock pushes back on the car by it. */
export const PED_MASS = 75;

/** How a car touching a pedestrian leaves it. */
export const OUTCOMES = ['stagger', 'glancing', 'hit'] as const;
export type Outcome = (typeof OUTCOMES)[number];

/** A car touching a pedestrian, and what it does to it. */
export interface Knock {
  outcome: Outcome;
  car: number;
  /** 0 .. 1. */
  severity: number;
  /** How it is thrown, m/s. */
  vx: number;
  vy: number;
  vz: number;
  /** Spin about the vertical and tumble head over heels, rad/s. */
  spin: number;
  tumble: number;
  /** Seconds it stays down once at rest (0 for a stagger). */
  down: number;
}

/** How a pedestrian gets up: and then flees, shakes the dust off, rubs an arm, or limps. */
export const RECOVERIES = ['flee', 'shake-off', 'rub-arm', 'limp'] as const;
export type Recovery = (typeof RECOVERIES)[number];
export interface GetUp {
  recovery: Recovery;
  /** Seconds to get up, and of what it does after. */
  rise: number;
  after: number;
}

/** Where the car is, for bystanders: still about, stopped by the one it knocked down, or gone. */
export const SCENES = ['car-about', 'stopped', 'gone'] as const;
export type Scene = (typeof SCENES)[number];

/** A bystander's roles. */
export const ROLES = ['scatter', 'watch', 'film', 'help', 'confront', 'leave'] as const;
export type Role = (typeof ROLES)[number];
/** A bystander's part: its role, seconds before it acts, how fast it moves, how long it keeps at it. */
export interface Part {
  role: Role;
  delay: number;
  speed: number;
  duration: number;
}

/** What a pedestrian perceives in a step, and the evasion it starts or the knock it takes. */
export interface Perceived {
  threats: Threat[];
  evasion?: Evasion;
  knock?: Knock;
}

/** A car as pedestrians perceive it. */
export interface PerceivedCar {
  id: number;
  x: number;
  z: number;
  heading: number;
  speed: number;
  horn?: boolean;
  /** Half its length and width, metres (a usual car's when not given). */
  halfLength?: number;
  halfWidth?: number;
}

export class Perception {
  private readonly core: Perceiver;
  private pedBuf = new Float64Array(0);
  private carBuf = new Float64Array(0);
  private readonly traitCache = new Map<number, Traits>();

  constructor(module: Pick<PhysicsModule, 'Perceiver'>, seed: number) {
    this.core = new module.Perceiver(seed >>> 0);
  }

  /** Pedestrian `id`'s traits (the same for its id and the seed, everywhere). */
  traits(id: number): Traits {
    let t = this.traitCache.get(id);
    if (!t) {
      const f = this.core.traits(id);
      t = { reaction: f[0], attentiveness: f[1], onPhone: f[2] === 1, agility: f[3], temperament: f[4] };
      if (this.traitCache.size > 4096) this.traitCache.clear();
      this.traitCache.set(id, t);
    }
    return t;
  }

  /**
   * One step for `peds` among `cars`: per pedestrian (by id), the cars it has noticed, the most
   * threatening first (at most 3), and for one free to evade, the evasion it starts. A
   * pedestrian left out forgets what it had noticed.
   */
  perceive(peds: readonly PerceivingPed[], cars: readonly PerceivedCar[], dt: number): Map<number, Perceived> {
    if (this.pedBuf.length !== peds.length * PERCEIVE_PED_FIELDS)
      this.pedBuf = new Float64Array(peds.length * PERCEIVE_PED_FIELDS);
    peds.forEach((p, k) =>
      this.pedBuf.set(
        [p.id, p.x, p.z, p.facing, p.down ? 2 : p.free ? 0 : 1, p.hintX ?? 0, p.hintZ ?? 0],
        k * PERCEIVE_PED_FIELDS,
      ),
    );
    if (this.carBuf.length !== cars.length * PERCEIVE_CAR_FIELDS)
      this.carBuf = new Float64Array(cars.length * PERCEIVE_CAR_FIELDS);
    cars.forEach((c, k) =>
      this.carBuf.set(
        [c.id, c.x, c.z, c.heading, c.speed, c.horn ? 1 : 0, c.halfLength ?? 0, c.halfWidth ?? 0],
        k * PERCEIVE_CAR_FIELDS,
      ),
    );
    const f = this.core.perceive(this.pedBuf, this.carBuf, dt);
    const out = new Map<number, Perceived>();
    const stride = 2 + PERCEIVE_THREATS * PERCEIVE_THREAT_FIELDS + EVASION_FIELDS + KNOCK_FIELDS;
    for (let o = 0; o + stride <= f.length; o += stride) {
      const threats: Threat[] = [];
      for (let n = 0; n < f[o + 1]; n++) {
        const t = o + 2 + n * PERCEIVE_THREAT_FIELDS;
        threats.push({
          car: f[t],
          seen: f[t + 1] === 1,
          heard: f[t + 2] === 1,
          reacted: f[t + 3] === 1,
          ttc: f[t + 4] < 0 ? Infinity : f[t + 4],
          miss: f[t + 5],
          closing: f[t + 6],
          margin: f[t + 7] <= -1e9 ? Infinity : f[t + 7],
          scare: f[t + 8],
        });
      }
      const e = o + 2 + PERCEIVE_THREATS * PERCEIVE_THREAT_FIELDS;
      const evasion: Evasion | undefined =
        f[e] < 0
          ? undefined
          : {
              move: MOVES[f[e]],
              car: f[e + 1],
              dirX: f[e + 2],
              dirZ: f[e + 3],
              delay: f[e + 4],
              speed: f[e + 5],
              distance: f[e + 6],
              hold: f[e + 7],
              lift: f[e + 8],
            };
      const h = e + EVASION_FIELDS;
      const knock: Knock | undefined =
        f[h] < 0
          ? undefined
          : {
              outcome: OUTCOMES[f[h]],
              car: f[h + 1],
              severity: f[h + 2],
              vx: f[h + 3],
              vy: f[h + 4],
              vz: f[h + 5],
              spin: f[h + 6],
              tumble: f[h + 7],
              down: f[h + 8],
            };
      out.set(f[o], { threats, evasion, knock });
    }
    return out;
  }

  /** How pedestrian `id`, knocked down with `severity`, gets up `carDistance` metres from the car. */
  getUp(id: number, severity: number, carDistance: number): GetUp {
    const f = this.core.get_up(id, severity, carDistance);
    return { recovery: RECOVERIES[f[0]], rise: f[1], after: f[2] };
  }

  /** Whether pedestrian `id` at (x, z) facing `facing` witnesses a knock at (kx, kz). */
  witnesses(id: number, x: number, z: number, facing: number, kx: number, kz: number): boolean {
    return this.core.witnesses(id, x, z, facing, kx, kz);
  }

  /** The part bystander `id` takes, `toVictim` and `toCar` metres away, in `scene`. */
  bystander(id: number, toVictim: number, toCar: number, scene: Scene): Part {
    const f = this.core.bystander(id, toVictim, toCar, SCENES.indexOf(scene));
    return { role: ROLES[f[0]], delay: f[1], speed: f[2], duration: f[3] };
  }

  /** Seconds until confronting bystander `id` bangs on the car again. */
  nextBang(id: number): number {
    return this.core.next_bang(id);
  }

  free(): void {
    this.core.free();
  }
}
