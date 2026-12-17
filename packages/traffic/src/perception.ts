/**
 * Pedestrians' perception of cars: layer 1 of their behaviour (docs/pedestrians.md), run in
 * the Rust core (crates/traffic-core/src/perception.rs, in the physics WASM module) so it is
 * the same in every browser. Each pedestrian has seeded traits; it sees cars in its view cone
 * and hears them by their speed and horn, reacts after its reaction time, and weighs each
 * car's time to collision into a scare. Later layers choose what to do from that.
 */
import {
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
}

/** A car as pedestrians perceive it. */
export interface PerceivedCar {
  id: number;
  x: number;
  z: number;
  heading: number;
  speed: number;
  horn?: boolean;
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
   * threatening first (at most 3). A pedestrian left out forgets what it had noticed.
   */
  perceive(peds: readonly PerceivingPed[], cars: readonly PerceivedCar[], dt: number): Map<number, Threat[]> {
    if (this.pedBuf.length !== peds.length * PERCEIVE_PED_FIELDS)
      this.pedBuf = new Float64Array(peds.length * PERCEIVE_PED_FIELDS);
    peds.forEach((p, k) => this.pedBuf.set([p.id, p.x, p.z, p.facing], k * PERCEIVE_PED_FIELDS));
    if (this.carBuf.length !== cars.length * PERCEIVE_CAR_FIELDS)
      this.carBuf = new Float64Array(cars.length * PERCEIVE_CAR_FIELDS);
    cars.forEach((c, k) =>
      this.carBuf.set([c.id, c.x, c.z, c.heading, c.speed, c.horn ? 1 : 0], k * PERCEIVE_CAR_FIELDS),
    );
    const f = this.core.perceive(this.pedBuf, this.carBuf, dt);
    const out = new Map<number, Threat[]>();
    const stride = 2 + PERCEIVE_THREATS * PERCEIVE_THREAT_FIELDS;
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
      out.set(f[o], threats);
    }
    return out;
  }

  free(): void {
    this.core.free();
  }
}
