/**
 * Sound banks as data (`content/audio/*.json`): what to play and how it follows the car,
 * independent of any audio API. Validated with Zod; `soundBankJsonSchema()` exports the
 * same rules as JSON Schema (content/audio/sound-bank.schema.json) for editors and other
 * engines.
 *
 * A bank has:
 * - `signals`: how the car's state becomes the named signals cues follow (signals.ts);
 * - `cues`: continuous sounds. Each plays one or more layers (sources), crossfaded along a
 *   signal (engine recordings at several rpm) and/or split into on- and off-load layers;
 *   its gain, playback rate and filter are bindings of signals;
 * - `events`: one-shot sounds the game triggers (race countdown, gates, finish).
 *
 * Sources are sound files (WAV, OGG, Opus, with loop points), declarative synth graphs
 * (graph.ts), presets (the built-in generators, presets.ts) or sfxr parameters (sfxr.ts).
 * Version 1 banks (the first, fixed-cue format) still load: `parseSoundBank` migrates them.
 */
import { z } from 'zod';

export const SOUND_BANK_SCHEMA = 2;

/** Surface names in the order of the vehicle model's surface ids. */
export const SURFACE_NAMES = [
  'asphalt',
  'concrete',
  'cobbles',
  'gravel',
  'dirt',
  'grass',
  'sand',
  'snow',
  'ice',
  'kerb',
  'forest',
] as const;
export type SurfaceName = (typeof SURFACE_NAMES)[number];

/** Signals the game computes from the car (signals.ts). */
export const SIGNAL_NAMES = ['speed', 'rpm', 'throttle', 'slide', 'roughness'] as const;
export type SignalName = (typeof SIGNAL_NAMES)[number];

/** Race and car moments that trigger `events`. */
export const TRIGGERS = ['countdown', 'go', 'gate', 'lap', 'finish', 'personalBest'] as const;
export type Trigger = (typeof TRIGGERS)[number];

const surface = z.enum(SURFACE_NAMES);
const range = z
  .tuple([z.number(), z.number()])
  .refine(([a, b]) => a <= b, { message: 'must be [low, high] with low ≤ high' });
const anyPair = z.tuple([z.number(), z.number()]);

/** A value that follows a signal: `from` maps onto `to` (clamped), linearly or smoothly. */
export const SignalMap = z
  .object({
    signal: z.enum(SIGNAL_NAMES),
    from: range.optional().describe('Signal range mapped (default [0, 1]); clamped outside it.'),
    to: anyPair.optional().describe('Output at from[0] and from[1] (default [0, 1]); may fall.'),
    curve: z.enum(['linear', 'smooth']).optional().describe('smooth: smoothstep (default linear).'),
  })
  .strict();
/** A constant, a signal map, or a list of them multiplied together. */
export const Binding = z.union([z.number(), SignalMap, z.array(z.union([z.number(), SignalMap])).min(1)]);
export type SignalMap = z.infer<typeof SignalMap>;
export type Binding = z.infer<typeof Binding>;

// Synth graph nodes (graph.ts renders them). Inputs name other nodes.
const id = z.string().min(1);
const Osc = z
  .object({ type: z.literal('osc'), shape: z.enum(['sine', 'square', 'saw', 'triangle']), hz: z.number().positive() })
  .strict();
const Harmonics = z
  .object({
    type: z.literal('harmonics'),
    hz: z.number().positive(),
    partials: z
      .array(z.object({ k: z.number().positive(), amp: z.number(), phase: z.number().optional() }).strict())
      .min(1),
  })
  .strict();
const Noise = z
  .object({ type: z.literal('noise'), colour: z.enum(['white', 'pink', 'brown']), seed: z.number().int().optional() })
  .strict();
const Const = z.object({ type: z.literal('const'), value: z.number() }).strict();
const Gain = z.object({ type: z.literal('gain'), in: id, gain: z.number() }).strict();
const Mix = z
  .object({ type: z.literal('mix'), in: z.array(id).min(1), gains: z.array(z.number()).optional() })
  .strict();
const Mul = z.object({ type: z.literal('mul'), in: z.array(id).min(2) }).strict();
const Filter = z
  .object({
    type: z.literal('filter'),
    in: id,
    mode: z.enum(['lowpass', 'highpass', 'bandpass']),
    hz: z.number().positive(),
    q: z.number().positive().optional(),
  })
  .strict();
const Envelope = z
  .object({
    type: z.literal('envelope'),
    in: id,
    attack: z.number().min(0),
    hold: z.number().min(0).optional(),
    release: z.number().min(0),
  })
  .strict();
const Normalise = z.object({ type: z.literal('normalise'), in: id, peak: z.number().positive().max(1) }).strict();
// The built-in generators, as nodes (presets.ts wraps them).
const EngineNode = z
  .object({
    type: z.literal('engine'),
    cylinders: z.number().int().min(1).max(16),
    rpm: z.number().positive().optional().describe("Default: the layer's `at`."),
  })
  .strict();
const SquealNode = z.object({ type: z.literal('squeal') }).strict();
const NoiseLoopNode = z.object({ type: z.literal('noiseLoop'), colour: z.enum(['white', 'pink', 'brown']) }).strict();

export const GraphNode = z.discriminatedUnion('type', [
  Osc,
  Harmonics,
  Noise,
  Const,
  Gain,
  Mix,
  Mul,
  Filter,
  Envelope,
  Normalise,
  EngineNode,
  SquealNode,
  NoiseLoopNode,
]);
export type GraphNode = z.infer<typeof GraphNode>;

export const SynthGraph = z
  .object({ nodes: z.record(id, GraphNode), out: id })
  .strict()
  .superRefine((g, ctx) => {
    if (!(g.out in g.nodes)) ctx.addIssue({ code: 'custom', message: `out names no node (${g.out})` });
    for (const [name, n] of Object.entries(g.nodes)) {
      const inputs = 'in' in n ? (Array.isArray(n.in) ? n.in : [n.in]) : [];
      for (const i of inputs)
        if (!(i in g.nodes)) ctx.addIssue({ code: 'custom', message: `node ${name} reads ${i}, which isn't a node` });
    }
  });
export type SynthGraph = z.infer<typeof SynthGraph>;

/** sfxr / jsfxr parameters (sfxr.ts renders them); the names jsfxr exports. */
export const SfxrParams = z
  .object({
    wave_type: z.number().int().min(0).max(3),
    p_env_attack: z.number(),
    p_env_sustain: z.number(),
    p_env_punch: z.number(),
    p_env_decay: z.number(),
    p_base_freq: z.number(),
    p_freq_limit: z.number(),
    p_freq_ramp: z.number(),
    p_freq_dramp: z.number(),
    p_vib_strength: z.number(),
    p_vib_speed: z.number(),
    p_arp_mod: z.number(),
    p_arp_speed: z.number(),
    p_duty: z.number(),
    p_duty_ramp: z.number(),
    p_repeat_speed: z.number(),
    p_pha_offset: z.number(),
    p_pha_ramp: z.number(),
    p_lpf_freq: z.number(),
    p_lpf_ramp: z.number(),
    p_lpf_resonance: z.number(),
    p_hpf_freq: z.number(),
    p_hpf_ramp: z.number(),
    sound_vol: z.number().optional(),
  })
  .strip();
export type SfxrParams = z.infer<typeof SfxrParams>;

export const SoundSource = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('file'),
      path: z.string().regex(/\.(wav|ogg|opus)$/i, 'a .wav, .ogg or .opus file'),
      loop: z
        .object({ start: z.number().min(0), end: z.number().positive() })
        .strict()
        .refine((l) => l.end > l.start, { message: 'loop end must come after its start' })
        .optional()
        .describe('Loop points, seconds (default: the whole file).'),
      fallback: z
        .array(z.string().regex(/\.(wav|ogg|opus|m4a|mp3)$/i))
        .optional()
        .describe('Other encodings of the same sound, tried in order when the browser cannot decode `path`.'),
      licence: z.string().min(1),
    })
    .strict(),
  z.object({ kind: z.literal('synth'), graph: SynthGraph, seconds: z.number().positive().max(30) }).strict(),
  z
    .object({
      kind: z.literal('preset'),
      preset: z.enum(['engine', 'squeal', 'noise']),
      seconds: z.number().positive().max(30),
      cylinders: z.number().int().min(1).max(16).optional(),
      colour: z.enum(['white', 'pink', 'brown']).optional(),
    })
    .strict(),
  z.object({ kind: z.literal('sfxr'), params: SfxrParams }).strict(),
]);
export type SoundSource = z.infer<typeof SoundSource>;

export const Layer = z
  .object({
    source: SoundSource,
    at: z.number().optional().describe("Where this layer sits on the cue's crossfade signal (an engine band's rpm)."),
    load: z.enum(['on', 'off']).optional().describe('On-load layers fade in with the throttle, off-load ones out.'),
    gain: z.number().min(0).optional(),
  })
  .strict();
export type Layer = z.infer<typeof Layer>;

export const Cue = z
  .object({
    description: z.string().optional(),
    layers: z.array(Layer).min(1),
    crossfade: z
      .object({
        signal: z.enum(SIGNAL_NAMES),
        pitch: z.boolean().optional().describe('Play each layer at signal / at speed (default true).'),
      })
      .strict()
      .optional(),
    gain: Binding,
    rate: Binding.optional(),
    filter: z
      .object({
        mode: z.enum(['lowpass', 'highpass', 'bandpass']),
        cutoff: Binding,
        q: z.number().positive().optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((c, ctx) => {
    if (!c.crossfade) return;
    const at = c.layers.map((l) => l.at);
    if (at.some((a) => a === undefined))
      ctx.addIssue({ code: 'custom', message: 'every layer of a crossfaded cue needs `at`' });
    const ats = [...new Set(at as number[])].sort((a, b) => a - b);
    const sorted = at.every((a, i) => i === 0 || (a as number) >= (at[i - 1] as number));
    if (!sorted || ats.length === 0) ctx.addIssue({ code: 'custom', message: 'crossfade layers must rise in `at`' });
  });
export type Cue = z.infer<typeof Cue>;

export const SoundEvent = z
  .object({ trigger: z.enum(TRIGGERS), source: SoundSource, gain: z.number().min(0).max(2).optional() })
  .strict();
export type SoundEvent = z.infer<typeof SoundEvent>;

export const Signals = z
  .object({
    slide: z
      .object({ slipRatio: range, slipAngleDeg: range, minSpeed: z.number().min(0), surfaces: z.array(surface) })
      .strict()
      .optional()
      .describe('0..1: how much the tyres slide (load-weighted), on squealing surfaces.'),
    roughness: z
      .object({ surfaces: z.partialRecord(surface, z.number().min(0).max(1)) })
      .strict()
      .optional()
      .describe('0..1: the surfaces under the wheels on the ground, averaged.'),
  })
  .strict();
export type Signals = z.infer<typeof Signals>;

export const SoundBank = z
  .object({
    $schema: z.string().optional(),
    schemaVersion: z.literal(SOUND_BANK_SCHEMA),
    id: z.string().min(1),
    description: z.string().optional(),
    master: z.number().min(0).max(1),
    signals: Signals.optional(),
    cues: z.record(id, Cue),
    events: z.record(id, SoundEvent).optional(),
  })
  .strict();
export type SoundBank = z.infer<typeof SoundBank>;

/** The JSON Schema of a version 2 bank (what content/audio/sound-bank.schema.json holds). */
export function soundBankJsonSchema(): Record<string, unknown> {
  return {
    ...z.toJSONSchema(SoundBank, { target: 'draft-2020-12', io: 'input' }),
    $id: 'https://github.com/g-t-georgiev/meridian-drive/content/audio/sound-bank.schema.json',
    title: 'Meridian Drive sound bank',
  };
}

/** Checks a bank (version 2, or version 1 migrated to 2) and returns it typed; throws with what's wrong. */
export function parseSoundBank(json: unknown): SoundBank {
  const doc = json as { schemaVersion?: unknown; id?: unknown } | null;
  const name = doc && typeof doc === 'object' && typeof doc.id === 'string' ? ` ${doc.id}` : '';
  if (doc && typeof doc === 'object' && doc.schemaVersion === 1) json = migrateV1(json as V1Bank);
  const result = SoundBank.safeParse(json);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new Error(`sound bank${name}: ${issue.path.join('.') || '(root)'}: ${issue.message}`);
  }
  return result.data;
}

// Version 1: four fixed cues with their own parameters.
type Range = [number, number];
type V1Source =
  | { kind: 'procedural'; generator: 'engine'; cylinders: number; seconds: number }
  | { kind: 'procedural'; generator: 'squeal'; seconds: number }
  | { kind: 'procedural'; generator: 'noise'; colour: 'white' | 'pink' | 'brown'; seconds: number }
  | { kind: 'file'; path: string; licence: string };
interface V1Bank {
  schemaVersion: 1;
  id: string;
  description?: string;
  master: number;
  cues: {
    engine: {
      source: V1Source;
      bands: { id: string; rpm: number }[];
      gain: { offThrottle: number; fullThrottle: number };
      brightness: { offThrottleHz: number; fullThrottleHz: number };
    };
    tyreSqueal: {
      source: V1Source;
      slipRatio: Range;
      slipAngleDeg: Range;
      minSpeed: number;
      gain: number;
      pitch: Range;
      surfaces: SurfaceName[];
    };
    wind: { source: V1Source; speed: Range; gain: Range; cutoffHz: Range };
    rumble: {
      source: V1Source;
      speed: Range;
      gain: number;
      cutoffHz: Range;
      surfaces: Partial<Record<SurfaceName, number>>;
    };
  };
}

function v1Source(s: V1Source): unknown {
  if (s.kind === 'file') return s;
  if (s.generator === 'engine') return { kind: 'preset', preset: 'engine', cylinders: s.cylinders, seconds: s.seconds };
  if (s.generator === 'squeal') return { kind: 'preset', preset: 'squeal', seconds: s.seconds };
  return { kind: 'preset', preset: 'noise', colour: s.colour, seconds: s.seconds };
}

/** A version 1 bank as version 2, sounding the same (the mixer gives the same numbers). */
export function migrateV1(b: V1Bank): unknown {
  const c = b.cues ?? ({} as V1Bank['cues']);
  const { engine, tyreSqueal: sq, wind, rumble } = c;
  if (!engine || !sq || !wind || !rumble) return b;
  return {
    schemaVersion: 2,
    id: b.id,
    description: b.description,
    master: b.master,
    signals: {
      slide: { slipRatio: sq.slipRatio, slipAngleDeg: sq.slipAngleDeg, minSpeed: sq.minSpeed, surfaces: sq.surfaces },
      roughness: { surfaces: rumble.surfaces },
    },
    cues: {
      engine: {
        layers: (engine.bands ?? []).map((band) => ({ source: v1Source(engine.source), at: band.rpm })),
        crossfade: { signal: 'rpm' },
        gain: { signal: 'throttle', to: [engine.gain.offThrottle, engine.gain.fullThrottle] },
        filter: {
          mode: 'lowpass',
          cutoff: { signal: 'throttle', to: [engine.brightness.offThrottleHz, engine.brightness.fullThrottleHz] },
          q: 0.8,
        },
      },
      tyreSqueal: {
        layers: [{ source: v1Source(sq.source) }],
        gain: [sq.gain, { signal: 'slide' }],
        rate: { signal: 'slide', to: sq.pitch },
      },
      wind: {
        layers: [{ source: v1Source(wind.source) }],
        gain: { signal: 'speed', from: wind.speed, to: wind.gain, curve: 'smooth' },
        filter: { mode: 'lowpass', cutoff: { signal: 'speed', from: wind.speed, to: wind.cutoffHz, curve: 'smooth' } },
      },
      rumble: {
        layers: [{ source: v1Source(rumble.source) }],
        gain: [rumble.gain, { signal: 'roughness' }, { signal: 'speed', from: rumble.speed, curve: 'smooth' }],
        filter: {
          mode: 'lowpass',
          cutoff: { signal: 'speed', from: rumble.speed, to: rumble.cutoffHz, curve: 'smooth' },
        },
      },
    },
  };
}
