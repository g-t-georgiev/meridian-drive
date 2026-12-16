/**
 * From the car to the sound, as plain numbers (no audio API): the car's state becomes the
 * bank's signals, and the signals become each cue's layer gains, playback rates and filter
 * cutoff. Any output (Web Audio in the game, another engine) plays the result.
 */
import { SURFACE_NAMES, type Binding, type Cue, type SignalName, type SoundBank } from './schema.ts';

/** What the signals are computed from (the vehicle simulation's state and telemetry). */
export interface CarInput {
  /** Forward speed, m/s (sign ignored). */
  speed: number;
  rpm: number;
  /** 0..1 */
  throttle: number;
  wheels: { slipRatio: number; slipAngle: number; load: number; inContact: boolean; surface: number }[];
}

export type SignalValues = Record<SignalName, number>;

export interface CueMix {
  /** Per layer: gain and playback rate. */
  layers: { gain: number; rate: number }[];
  /** Filter cutoff, Hz (when the cue has a filter). */
  cutoff?: number;
}

export type BankMix = Record<string, CueMix>;

/** 0 below `a`, 1 above `b`, smooth between. */
export function smoothstep([a, b]: readonly [number, number], x: number): number {
  if (b <= a) return x >= b ? 1 : 0;
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** The bank's signals for this frame. */
export function carSignals(bank: SoundBank, input: CarInput): SignalValues {
  const speed = Math.abs(input.speed);
  const onGround = input.wheels.filter((w) => w.inContact);
  let slide = 0;
  const sl = bank.signals?.slide;
  const totalLoad = onGround.reduce((s, w) => s + Math.max(0, w.load), 0);
  if (sl && speed >= sl.minSpeed && totalLoad > 0) {
    for (const w of onGround) {
      if (!sl.surfaces.includes(SURFACE_NAMES[w.surface])) continue;
      const amount = Math.max(
        smoothstep(sl.slipRatio, Math.abs(w.slipRatio)),
        smoothstep(sl.slipAngleDeg, (Math.abs(w.slipAngle) * 180) / Math.PI),
      );
      // A wheel carrying a quarter of the load and sliding fully is a full slide.
      slide += amount * Math.min(1, (4 * Math.max(0, w.load)) / totalLoad) * 0.25;
    }
    slide = Math.min(1, slide);
  }
  const rough = bank.signals?.roughness?.surfaces ?? {};
  const roughness = onGround.length
    ? onGround.reduce((s, w) => s + (rough[SURFACE_NAMES[w.surface]] ?? 0), 0) / input.wheels.length
    : 0;
  return {
    speed,
    rpm: Math.max(0, input.rpm),
    throttle: Math.min(1, Math.max(0, input.throttle)),
    slide,
    roughness,
  };
}

/** A binding's value for these signals. */
export function evaluate(b: Binding, s: SignalValues): number {
  if (typeof b === 'number') return b;
  if (Array.isArray(b)) return b.reduce<number>((v, part) => v * evaluate(part, s), 1);
  const [a, c] = b.from ?? [0, 1];
  const [lo, hi] = b.to ?? [0, 1];
  const x = s[b.signal];
  const t =
    b.curve === 'smooth' ? smoothstep([a, c], x) : c > a ? Math.min(1, Math.max(0, (x - a) / (c - a))) : x >= c ? 1 : 0;
  return lo + (hi - lo) * t;
}

function cueMix(cue: Cue, s: SignalValues): CueMix {
  const gain = evaluate(cue.gain, s);
  const rate = cue.rate === undefined ? 1 : evaluate(cue.rate, s);
  const layers = cue.layers.map((l) => ({ gain: gain * (l.gain ?? 1), rate }));
  // Along the crossfade signal: the two points around it, at equal power (layers at the
  // same point, such as its on- and off-load recordings, share its part).
  if (cue.crossfade) {
    const x = s[cue.crossfade.signal];
    const at = cue.layers.map((l) => l.at ?? 0);
    const points = [...new Set(at)].sort((a, b) => a - b);
    const part = new Map(points.map((p) => [p, 0]));
    if (x > 0) {
      const i = points.findIndex((p) => p > x);
      if (i === 0) part.set(points[0], 1);
      else if (i < 0) part.set(points[points.length - 1], 1);
      else {
        const t = (x - points[i - 1]) / (points[i] - points[i - 1]);
        part.set(points[i - 1], Math.cos((t * Math.PI) / 2));
        part.set(points[i], Math.sin((t * Math.PI) / 2));
      }
    }
    layers.forEach((l, k) => {
      l.gain *= part.get(at[k])!;
      if (cue.crossfade!.pitch !== false) l.rate = x > 0 && at[k] > 0 ? (x / at[k]) * rate : 0;
    });
  }
  // On- and off-load layers: equal-power split by the throttle.
  cue.layers.forEach((l, k) => {
    if (l.load === 'on') layers[k].gain *= Math.sin((s.throttle * Math.PI) / 2);
    else if (l.load === 'off') layers[k].gain *= Math.cos((s.throttle * Math.PI) / 2);
  });
  return cue.filter ? { layers, cutoff: evaluate(cue.filter.cutoff, s) } : { layers };
}

/** Every cue's mix for these signals. */
export function bankMix(bank: SoundBank, s: SignalValues): BankMix {
  const out: BankMix = {};
  for (const [id, cue] of Object.entries(bank.cues)) out[id] = cueMix(cue, s);
  return out;
}
