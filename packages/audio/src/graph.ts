/**
 * Renders a synth graph (schema.ts `SynthGraph`) to mono samples, deterministically (seeded
 * noise, no audio API), so the same graph sounds the same in the browser, in tests and in
 * any tool. Each node is evaluated once into a buffer of the whole length:
 *
 * - sources: `osc` (sine, square, saw, triangle), `harmonics` (a partial series), `noise`
 *   (white, pink, brown), `const`, and the built-in generators `engine`, `squeal`, `noiseLoop`;
 * - processors: `gain`, `mix`, `mul` (ring or amplitude modulation), `filter` (biquad
 *   low-, high- or band-pass), `envelope` (attack, hold, release), `normalise`.
 *
 * For a loop (the default), tones are retuned to whole cycles over the loop, so it repeats
 * without a click.
 */
import { engineLoop, noise, noiseLoop, squealLoop } from './generators.ts';
import type { GraphNode, SynthGraph } from './schema.ts';

export interface RenderOptions {
  sampleRate: number;
  seconds: number;
  /** Retune tones to whole cycles so the result loops cleanly (default true). */
  loop?: boolean;
  /** The layer's `at` (an `engine` node without `rpm` uses it). */
  at?: number;
}

/** A biquad (RBJ cookbook) over a buffer. */
function biquad(
  x: Float32Array,
  mode: 'lowpass' | 'highpass' | 'bandpass',
  hz: number,
  q: number,
  rate: number,
): Float32Array {
  const w = (2 * Math.PI * Math.min(hz, rate * 0.49)) / rate;
  const [cos, alpha] = [Math.cos(w), Math.sin(w) / (2 * q)];
  let [b0, b1, b2] = [0, 0, 0];
  if (mode === 'lowpass') [b0, b1, b2] = [(1 - cos) / 2, 1 - cos, (1 - cos) / 2];
  else if (mode === 'highpass') [b0, b1, b2] = [(1 + cos) / 2, -(1 + cos), (1 + cos) / 2];
  else [b0, b1, b2] = [alpha, 0, -alpha];
  const [a0, a1, a2] = [1 + alpha, -2 * cos, 1 - alpha];
  const y = new Float32Array(x.length);
  let [x1, x2, y1, y2] = [0, 0, 0, 0];
  for (let i = 0; i < x.length; i++) {
    const v = (b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    [x2, x1, y2, y1] = [x1, x[i], y1, v];
    y[i] = v;
  }
  return y;
}

export function renderGraph(graph: SynthGraph, o: RenderOptions): Float32Array {
  const rate = o.sampleRate;
  const length = Math.max(1, Math.round(o.seconds * rate));
  const loop = o.loop !== false;
  // Whole cycles over the loop (for a loop), else as asked.
  const tune = (hz: number) => (loop ? Math.max(1, Math.round((hz * length) / rate)) / (length / rate) : hz);
  const done = new Map<string, Float32Array>();
  const visiting = new Set<string>();

  const fit = (a: Float32Array): Float32Array => {
    if (a.length === length) return a;
    // Generators choose their own loop length: repeat to fill.
    const out = new Float32Array(length);
    for (let i = 0; i < length; i++) out[i] = a[i % a.length];
    return out;
  };

  const node = (name: string): Float32Array => {
    const hit = done.get(name);
    if (hit) return hit;
    if (visiting.has(name)) throw new Error(`synth graph: node ${name} feeds itself`);
    visiting.add(name);
    const out = evaluate(graph.nodes[name]);
    visiting.delete(name);
    done.set(name, out);
    return out;
  };

  const evaluate = (n: GraphNode): Float32Array => {
    const out = new Float32Array(length);
    switch (n.type) {
      case 'osc': {
        const f = tune(n.hz);
        for (let i = 0; i < length; i++) {
          const p = (f * i) / rate;
          const ph = p - Math.floor(p);
          out[i] =
            n.shape === 'sine'
              ? Math.sin(2 * Math.PI * p)
              : n.shape === 'square'
                ? ph < 0.5
                  ? 1
                  : -1
                : n.shape === 'saw'
                  ? 2 * ph - 1
                  : 1 - 4 * Math.abs(ph - 0.5);
        }
        return out;
      }
      case 'harmonics': {
        const f = tune(n.hz);
        for (const p of n.partials) {
          const fk = f * p.k;
          if (fk >= rate / 2) continue;
          for (let i = 0; i < length; i++) out[i] += p.amp * Math.sin(2 * Math.PI * fk * (i / rate) + (p.phase ?? 0));
        }
        return out;
      }
      case 'noise': {
        const rand = noise(n.seed ?? 1);
        let [b0, b1, b2, brown] = [0, 0, 0, 0];
        for (let i = 0; i < length; i++) {
          const w = rand();
          if (n.colour === 'white') out[i] = w;
          else if (n.colour === 'pink') {
            b0 = 0.99765 * b0 + w * 0.099046;
            b1 = 0.963 * b1 + w * 0.2965164;
            b2 = 0.57 * b2 + w * 1.0526913;
            out[i] = (b0 + b1 + b2 + w * 0.1848) * 0.25;
          } else {
            brown = (brown + 0.02 * w) / 1.02;
            out[i] = brown * 3.5;
          }
        }
        return out;
      }
      case 'const':
        return out.fill(n.value);
      case 'gain': {
        const x = node(n.in);
        for (let i = 0; i < length; i++) out[i] = x[i] * n.gain;
        return out;
      }
      case 'mix':
        n.in.forEach((name, k) => {
          const x = node(name);
          const g = n.gains?.[k] ?? 1;
          for (let i = 0; i < length; i++) out[i] += x[i] * g;
        });
        return out;
      case 'mul': {
        out.fill(1);
        for (const name of n.in) {
          const x = node(name);
          for (let i = 0; i < length; i++) out[i] *= x[i];
        }
        return out;
      }
      case 'filter':
        return biquad(node(n.in), n.mode, n.hz, n.q ?? Math.SQRT1_2, rate);
      case 'envelope': {
        const x = node(n.in);
        const [a, h, r] = [n.attack * rate, (n.hold ?? 0) * rate, n.release * rate];
        for (let i = 0; i < length; i++) {
          const e = i < a ? i / a : i < a + h ? 1 : r > 0 ? Math.max(0, 1 - (i - a - h) / r) : 0;
          out[i] = x[i] * e;
        }
        return out;
      }
      case 'normalise': {
        const x = node(n.in);
        let max = 0;
        for (const v of x) max = Math.max(max, Math.abs(v));
        for (let i = 0; i < length; i++) out[i] = max > 0 ? (x[i] / max) * n.peak : 0;
        return out;
      }
      case 'engine': {
        const rpm = n.rpm ?? o.at;
        if (!rpm) throw new Error('synth graph: an engine node needs rpm (or a layer at)');
        return fit(engineLoop(rate, rpm, n.cylinders, o.seconds));
      }
      case 'squeal':
        return fit(squealLoop(rate, o.seconds));
      case 'noiseLoop':
        return fit(noiseLoop(rate, n.colour, o.seconds));
    }
  };

  // The generators make loops of their own length; a graph of just one keeps it exactly.
  const out = graph.nodes[graph.out];
  if (out.type === 'engine') return engineLoop(rate, out.rpm ?? o.at ?? 0, out.cylinders, o.seconds);
  if (out.type === 'squeal') return squealLoop(rate, o.seconds);
  if (out.type === 'noiseLoop') return noiseLoop(rate, out.colour, o.seconds);
  return node(graph.out);
}
