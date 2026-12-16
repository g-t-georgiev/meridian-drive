/**
 * Renders a bank source that is made, not loaded: a synth graph, a preset or an sfxr sound.
 * File sources come back `undefined`: the player loads and decodes them itself.
 */
import { renderGraph } from './graph.ts';
import { expandPreset } from './presets.ts';
import type { SoundSource } from './schema.ts';
import { renderSfxr, SFXR_SAMPLE_RATE } from './sfxr.ts';

export interface Rendered {
  samples: Float32Array;
  sampleRate: number;
  /** True for loops (graphs and presets), false for one-shots (sfxr). */
  loops: boolean;
}

export function renderSource(src: SoundSource, sampleRate: number, at?: number): Rendered | undefined {
  if (src.kind === 'file') return undefined;
  if (src.kind === 'sfxr') return { samples: renderSfxr(src.params), sampleRate: SFXR_SAMPLE_RATE, loops: false };
  const synth = src.kind === 'preset' ? expandPreset(src) : src;
  return { samples: renderGraph(synth.graph, { sampleRate, seconds: synth.seconds, at }), sampleRate, loops: true };
}
