/**
 * The built-in generators (the presets' building blocks, see presets.ts): an engine at a given rpm, a
 * tyre squeal, coloured noise. Each returns mono samples that loop without a click (whole
 * periods of every tone), so the output just plays them looped and changes their speed.
 * Deterministic: the noise comes from a seeded generator.
 */

/** Small seeded PRNG (mulberry32), -1..1. */
export function noise(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
  };
}

function normalise(out: Float32Array, peak = 0.9): Float32Array {
  let max = 0;
  for (const v of out) max = Math.max(max, Math.abs(v));
  if (max > 0) for (let i = 0; i < out.length; i++) out[i] = (out[i] / max) * peak;
  return out;
}

/**
 * An engine at `rpm`: harmonics of the engine cycle (two crank turns), strongest at the
 * firing order (cylinders/2 per turn), with a little roughness between cylinders and
 * combustion noise pulsing with each firing.
 */
export function engineLoop(sampleRate: number, rpm: number, cylinders: number, seconds: number): Float32Array {
  const cycleHz = rpm / 120;
  const cycles = Math.max(1, Math.round(seconds * cycleHz));
  const length = Math.round((cycles * sampleRate) / cycleHz);
  // Retune slightly so the loop holds a whole number of cycles exactly.
  const f0 = (cycles * sampleRate) / length;
  const out = new Float32Array(length);
  const rand = noise(rpm * 7 + cylinders);
  const firing = cylinders; // firing harmonics per engine cycle
  const partials: { k: number; amp: number; phase: number }[] = [];
  for (let k = 1; k * f0 < Math.min(8000, sampleRate / 2.2); k++) {
    const order = k % firing === 0 ? 1 : k % (firing / 2) === 0 ? 0.45 : 0.12;
    partials.push({ k, amp: order / Math.pow(k / firing, 0.9), phase: rand() * Math.PI });
  }
  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    let v = 0;
    for (const p of partials) v += p.amp * Math.sin(2 * Math.PI * p.k * f0 * t + p.phase);
    // Combustion noise, pulsing at the firing rate.
    const pulse = 0.5 + 0.5 * Math.cos(2 * Math.PI * firing * f0 * t);
    v += rand() * 0.35 * pulse * pulse * partials.length ** 0.5 * 0.2;
    out[i] = v;
  }
  return normalise(out);
}

/** A tyre squeal: two tonal partials with a slow wobble, over a bed of hiss. */
export function squealLoop(sampleRate: number, seconds: number): Float32Array {
  const length = Math.round(seconds * sampleRate);
  const out = new Float32Array(length);
  const rand = noise(911);
  const whole = (hz: number) => Math.round((hz * length) / sampleRate) / (length / sampleRate);
  const [f1, f2, wobble] = [whole(980), whole(1960), whole(6)];
  let lp = 0;
  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    const mod = 1 + 0.35 * Math.sin(2 * Math.PI * wobble * t);
    lp += 0.25 * (rand() - lp);
    out[i] = mod * (Math.sin(2 * Math.PI * f1 * t) + 0.4 * Math.sin(2 * Math.PI * f2 * t)) + 0.5 * lp;
  }
  return normalise(out, 0.8);
}

/** White, pink (−3 dB/octave) or brown (−6 dB/octave) noise. */
export function noiseLoop(sampleRate: number, colour: 'white' | 'pink' | 'brown', seconds: number): Float32Array {
  const length = Math.round(seconds * sampleRate);
  const out = new Float32Array(length);
  const rand = noise(colour === 'white' ? 1 : colour === 'pink' ? 2 : 3);
  // Paul Kellet's economy pink filter; a leaky integrator for brown.
  let [b0, b1, b2, brown] = [0, 0, 0, 0];
  for (let i = 0; i < length; i++) {
    const w = rand();
    if (colour === 'white') out[i] = w;
    else if (colour === 'pink') {
      b0 = 0.99765 * b0 + w * 0.099046;
      b1 = 0.963 * b1 + w * 0.2965164;
      b2 = 0.57 * b2 + w * 1.0526913;
      out[i] = b0 + b1 + b2 + w * 0.1848;
    } else {
      brown = (brown + 0.02 * w) / 1.02;
      out[i] = brown;
    }
  }
  // Fade the seam: blend the last 20 ms into the start so the loop doesn't click.
  const fade = Math.min(length >> 1, Math.round(sampleRate * 0.02));
  for (let i = 0; i < fade; i++) {
    const t = i / fade;
    out[i] = out[i] * t + out[length - fade + i] * (1 - t);
  }
  return normalise(out.subarray(0, length - fade).slice(), 0.8);
}
