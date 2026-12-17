/**
 * Presets: the built-in generators (an engine at an rpm, a tyre squeal, coloured noise) as
 * synth graphs. A bank's `{ kind: "preset" }` source is shorthand for the graph here; a
 * sound designer can copy the graph out and build on it.
 */
import type { SoundSource, SynthGraph } from './schema.ts';

type PresetSource = Extract<SoundSource, { kind: 'preset' }>;

export const PRESETS = {
  /** Harmonics of the engine cycle, strongest at the firing order, with combustion noise. */
  engine: (cylinders = 6): SynthGraph => ({ nodes: { engine: { type: 'engine', cylinders } }, out: 'engine' }),
  /** Two tonal partials with a slow wobble over a bed of hiss. */
  squeal: (): SynthGraph => ({ nodes: { squeal: { type: 'squeal' } }, out: 'squeal' }),
  /** White, pink or brown noise, looped without a seam. */
  noise: (colour: 'white' | 'pink' | 'brown' = 'pink'): SynthGraph => ({
    nodes: { noise: { type: 'noiseLoop', colour } },
    out: 'noise',
  }),
} as const;

/** The synth source a preset stands for. */
export function expandPreset(p: PresetSource): Extract<SoundSource, { kind: 'synth' }> {
  const graph =
    p.preset === 'engine'
      ? PRESETS.engine(p.cylinders)
      : p.preset === 'squeal'
        ? PRESETS.squeal()
        : PRESETS.noise(p.colour);
  return { kind: 'synth', graph, seconds: p.seconds };
}
