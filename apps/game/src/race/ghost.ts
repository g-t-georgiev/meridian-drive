/**
 * Ghosts: a run recorded so it can be raced against and replayed.
 *
 * A ghost keeps two things from the moment the car is put on the start line:
 * - every tick's driver input in the simulation's 6-byte wire form (the same quantisation
 *   the physics applies, so replaying the inputs in the same setup reproduces the run bit
 *   for bit; see `replayGhost`), plus the assist settings and when they changed;
 * - the chassis pose every `KEYFRAME_EVERY` ticks, so the game can draw the ghost car
 *   without simulating it.
 */
import type { DriverInput } from '../input.ts';
import type { RaceTraffic } from './race-traffic.ts';

export const GHOST_VERSION = 1;
/** One pose keyframe every 4 ticks (30 per second at 120 Hz). */
export const KEYFRAME_EVERY = 4;
/** Floats per keyframe: position, rotation (x, y, z, w). */
export const KEYFRAME_FLOATS = 7;
/** Bytes per tick of input. */
export const INPUT_BYTES = 6;

export interface Ghost {
  version: 1;
  /** The course id and the car it was driven with (a hash of its spec). */
  course: string;
  car: string;
  /** Finish time in ticks since the green light, and the split ticks. */
  ticks: number;
  splits: number[];
  tickRate: number;
  countdownTicks: number;
  /** INPUT_BYTES per tick from the start line. */
  inputs: Uint8Array;
  /** [tick, abs, tcs, esc] whenever the assists were set (the first at tick 0). */
  assists: [number, number, number, number][];
  /** KEYFRAME_FLOATS per keyframe, one every `KEYFRAME_EVERY` ticks from tick 0. */
  keyframes: Float32Array;
  /** When it was driven (ms since 1970). */
  date: number;
  /** The physics state hash at the finish (a replay must reach the same). */
  hash?: string;
  /** The AI traffic it was driven in (none when left out); a replay brings back the same. */
  traffic?: RaceTraffic;
  /** The traffic model's state hash at the finish, when there was traffic. */
  trafficHash?: string;
}

/** The simulation's wire form of an input (vehicle crate `DriverInput::to_wire`). */
export function encodeInput(input: DriverInput, out = new Uint8Array(INPUT_BYTES), offset = 0): Uint8Array {
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  // f32 first, as Rust sees it; `as u8` truncates; i16 rounds half away from zero.
  const q = (v: number) => Math.trunc(Math.fround(Math.fround(clamp(Math.fround(v), 0, 1) * 255) + 0.5)) & 0xff;
  const steerF = Math.fround(clamp(Math.fround(input.steer), -1, 1) * 32767);
  const steer = Math.sign(steerF) * Math.round(Math.abs(steerF));
  out[offset] = q(input.throttle);
  out[offset + 1] = q(input.brake);
  out[offset + 2] = q(input.handbrake);
  out[offset + 3] = steer & 0xff;
  out[offset + 4] = (steer >> 8) & 0xff;
  out[offset + 5] = clamp(Math.trunc(input.shift), -1, 1) & 0xff;
  return out;
}

/** The input a wire form stands for (vehicle crate `DriverInput::from_wire`). */
export function decodeInput(bytes: Uint8Array, offset = 0): DriverInput {
  const steer = ((bytes[offset + 3] | (bytes[offset + 4] << 8)) << 16) >> 16;
  return {
    throttle: bytes[offset] / 255,
    brake: bytes[offset + 1] / 255,
    handbrake: bytes[offset + 2] / 255,
    steer: steer / 32767,
    shift: (bytes[offset + 5] << 24) >> 24,
  };
}

/** Collects a run tick by tick. */
export class GhostRecorder {
  private inputs = new Uint8Array(INPUT_BYTES * 120 * 60);
  private keys = new Float32Array(KEYFRAME_FLOATS * 30 * 60);
  private readonly assists: [number, number, number, number][] = [];
  ticks = 0;

  /** The wire form of this tick's input, recorded (apply exactly these bytes to the car). */
  input(input: DriverInput): Uint8Array {
    const at = this.ticks * INPUT_BYTES;
    if (at + INPUT_BYTES > this.inputs.length) this.inputs = grow(this.inputs);
    encodeInput(input, this.inputs, at);
    return this.inputs.subarray(at, at + INPUT_BYTES);
  }

  /** Records this tick's input as given in wire form (a replay); returns the recorded bytes. */
  wire(bytes: Uint8Array): Uint8Array {
    const at = this.ticks * INPUT_BYTES;
    if (at + INPUT_BYTES > this.inputs.length) this.inputs = grow(this.inputs);
    this.inputs.set(bytes.subarray(0, INPUT_BYTES), at);
    return this.inputs.subarray(at, at + INPUT_BYTES);
  }

  /** The assist levels from this tick on. */
  setAssists(abs: number, tcs: number, esc: number): void {
    const last = this.assists[this.assists.length - 1];
    if (last && last[1] === abs && last[2] === tcs && last[3] === esc) return;
    if (last && last[0] === this.ticks) last.splice(1, 3, abs, tcs, esc);
    else this.assists.push([this.ticks, abs, tcs, esc]);
  }

  /** The chassis pose after this tick's step; ends the tick. */
  endTick(pose: ArrayLike<number>): void {
    if (this.ticks % KEYFRAME_EVERY === 0) {
      const at = (this.ticks / KEYFRAME_EVERY) * KEYFRAME_FLOATS;
      if (at + KEYFRAME_FLOATS > this.keys.length) this.keys = grow(this.keys);
      for (let k = 0; k < KEYFRAME_FLOATS; k++) this.keys[at + k] = pose[k];
    }
    this.ticks++;
  }

  finish(meta: Pick<Ghost, 'course' | 'car' | 'ticks' | 'splits' | 'tickRate' | 'countdownTicks' | 'traffic'>): Ghost {
    const frames = Math.ceil(this.ticks / KEYFRAME_EVERY);
    return {
      version: GHOST_VERSION,
      ...meta,
      inputs: this.inputs.slice(0, this.ticks * INPUT_BYTES),
      assists: this.assists.map((a) => [...a] as [number, number, number, number]),
      keyframes: this.keys.slice(0, frames * KEYFRAME_FLOATS),
      date: Date.now(),
    };
  }
}

function grow<T extends Uint8Array | Float32Array>(a: T): T {
  const b = new (a.constructor as new (n: number) => T)(a.length * 2);
  b.set(a);
  return b;
}

/**
 * The ghost's pose at `tick` (ticks since the start line, fractional for frames between
 * ticks), interpolated between keyframes; undefined past its end.
 */
export function ghostPose(
  g: Pick<Ghost, 'keyframes'>,
  tick: number,
  out = { position: [0, 0, 0] as [number, number, number], rotation: [0, 0, 0, 1] as [number, number, number, number] },
): typeof out | undefined {
  const frames = g.keyframes.length / KEYFRAME_FLOATS;
  if (!frames || tick < 0) return undefined;
  const f = tick / KEYFRAME_EVERY;
  if (f > frames - 1) return undefined;
  const i = Math.min(frames - 2, Math.floor(f));
  const t = frames === 1 ? 0 : f - i;
  const k = g.keyframes;
  const a = i * KEYFRAME_FLOATS;
  const b = Math.min(frames - 1, i + 1) * KEYFRAME_FLOATS;
  for (let c = 0; c < 3; c++) out.position[c] = k[a + c] + (k[b + c] - k[a + c]) * t;
  const dot = k[a + 3] * k[b + 3] + k[a + 4] * k[b + 4] + k[a + 5] * k[b + 5] + k[a + 6] * k[b + 6];
  const s = dot < 0 ? -1 : 1;
  let len = 0;
  for (let c = 0; c < 4; c++) {
    out.rotation[c] = k[a + 3 + c] + (s * k[b + 3 + c] - k[a + 3 + c]) * t;
    len += out.rotation[c] ** 2;
  }
  len = Math.sqrt(len) || 1;
  for (let c = 0; c < 4; c++) out.rotation[c] /= len;
  return out;
}

/** A short stable id for a car spec (FNV-1a of its JSON). */
export function carId(spec: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < spec.length; i++) {
    h ^= spec.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}
