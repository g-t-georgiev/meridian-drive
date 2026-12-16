/**
 * From the car to the sound: the parameters each cue should have this frame, computed from
 * the vehicle simulation's state and telemetry and the bank's mapping. Plain numbers, no
 * audio API, so it is tested on its own and any output (Web Audio, another engine) can play it.
 */
import { decodeTelemetry } from '@meridian/physics';
import { SURFACE_NAMES, type Range, type SoundBank } from './bank.ts';

/** What the sound follows. */
export interface AudioInput {
  /** Forward speed, m/s (sign ignored). */
  speed: number;
  rpm: number;
  /** 0..1 */
  throttle: number;
  wheels: { slipRatio: number; slipAngle: number; load: number; inContact: boolean; surface: number }[];
}

export interface AudioMix {
  /** One entry per bank band: equal-power crossfade gain and playback rate. */
  engine: { gain: number; rate: number }[];
  /** Low-pass cutoff of the engine, Hz. */
  engineCutoff: number;
  squeal: { gain: number; rate: number };
  wind: { gain: number; cutoff: number };
  rumble: { gain: number; cutoff: number };
}

/** 0 below `a`, 1 above `b`, smooth between. */
export function smoothstep([a, b]: Range, x: number): number {
  if (b <= a) return x >= b ? 1 : 0;
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

const lerp = ([a, b]: Range, t: number) => a + (b - a) * t;

/** The input from `car_state` and `car_telemetry` floats. */
export function audioInput(state: Float32Array, telemetry: Float32Array): AudioInput {
  const t = decodeTelemetry(telemetry);
  return {
    speed: state[10] ?? 0,
    rpm: state[11] ?? 0,
    throttle: t.throttle ?? 0,
    wheels: t.wheels,
  };
}

export function audioMix(bank: SoundBank, input: AudioInput): AudioMix {
  const { engine: eng, tyreSqueal: sq, wind, rumble } = bank.cues;
  const speed = Math.abs(input.speed);
  const throttle = Math.min(1, Math.max(0, input.throttle));
  const rpm = Math.max(0, input.rpm);

  // Engine: the two bands around the rpm, equal-power crossfaded; each played at rpm/band.
  const bands = eng.bands;
  const level = lerp([eng.gain.offThrottle, eng.gain.fullThrottle], throttle);
  const engine = bands.map((b) => ({ gain: 0, rate: rpm > 0 ? rpm / b.rpm : 0 }));
  if (rpm > 0) {
    let i = bands.findIndex((b) => b.rpm > rpm);
    if (i === 0) engine[0].gain = level;
    else if (i < 0) engine[bands.length - 1].gain = level;
    else {
      const t = (rpm - bands[i - 1].rpm) / (bands[i].rpm - bands[i - 1].rpm);
      engine[i - 1].gain = level * Math.cos((t * Math.PI) / 2);
      engine[i].gain = level * Math.sin((t * Math.PI) / 2);
    }
  }
  const engineCutoff = lerp([eng.brightness.offThrottleHz, eng.brightness.fullThrottleHz], throttle);

  // Squeal: each wheel's slide, weighted by its share of the load, on squealing surfaces.
  const onGround = input.wheels.filter((w) => w.inContact);
  const totalLoad = onGround.reduce((s, w) => s + Math.max(0, w.load), 0);
  let slide = 0;
  if (speed >= sq.minSpeed && totalLoad > 0)
    for (const w of onGround) {
      if (!sq.surfaces.includes(SURFACE_NAMES[w.surface])) continue;
      const amount = Math.max(
        smoothstep(sq.slipRatio, Math.abs(w.slipRatio)),
        smoothstep(sq.slipAngleDeg, (Math.abs(w.slipAngle) * 180) / Math.PI),
      );
      // A wheel carrying a quarter of the load and sliding fully is a full squeal.
      slide += amount * Math.min(1, (4 * Math.max(0, w.load)) / totalLoad) * 0.25;
    }
  slide = Math.min(1, slide);
  const squeal = { gain: sq.gain * slide, rate: lerp(sq.pitch, slide) };

  // Wind follows the speed.
  const w = smoothstep(wind.speed, speed);
  const windMix = { gain: lerp(wind.gain, w), cutoff: lerp(wind.cutoffHz, w) };

  // Rumble: the surfaces under the wheels on the ground, faded in with speed.
  const roughness = onGround.length
    ? onGround.reduce((s, wh) => s + (rumble.surfaces[SURFACE_NAMES[wh.surface]] ?? 0), 0) / input.wheels.length
    : 0;
  const r = smoothstep(rumble.speed, speed);
  const rumbleMix = { gain: rumble.gain * roughness * r, cutoff: lerp(rumble.cutoffHz, r) };

  return { engine, engineCutoff, squeal, wind: windMix, rumble: rumbleMix };
}
