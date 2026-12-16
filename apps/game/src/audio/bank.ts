/**
 * A sound bank (`content/audio/*.json`, see content/audio/README.md): what to play and how
 * its parameters follow the car, independent of the audio API.
 */
export const SOUND_BANK_SCHEMA = 1;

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
] as const;
export type SurfaceName = (typeof SURFACE_NAMES)[number];

export type Range = [number, number];

export type SoundSource =
  | { kind: 'procedural'; generator: 'engine'; cylinders: number; seconds: number }
  | { kind: 'procedural'; generator: 'squeal'; seconds: number }
  | { kind: 'procedural'; generator: 'noise'; colour: 'white' | 'pink' | 'brown'; seconds: number }
  | { kind: 'file'; path: string; licence: string };

export interface SoundBank {
  schemaVersion: number;
  id: string;
  description?: string;
  master: number;
  cues: {
    engine: {
      source: SoundSource;
      bands: { id: string; rpm: number }[];
      gain: { offThrottle: number; fullThrottle: number };
      brightness: { offThrottleHz: number; fullThrottleHz: number };
    };
    tyreSqueal: {
      source: SoundSource;
      slipRatio: Range;
      slipAngleDeg: Range;
      minSpeed: number;
      gain: number;
      pitch: Range;
      surfaces: SurfaceName[];
    };
    wind: { source: SoundSource; speed: Range; gain: Range; cutoffHz: Range };
    rumble: {
      source: SoundSource;
      speed: Range;
      gain: number;
      cutoffHz: Range;
      surfaces: Partial<Record<SurfaceName, number>>;
    };
  };
}

const isRange = (r: unknown): r is Range =>
  Array.isArray(r) && r.length === 2 && r.every((v) => typeof v === 'number') && r[0] <= r[1];

/** Checks a bank's shape and returns it typed; throws with what is wrong. */
export function parseSoundBank(json: unknown): SoundBank {
  const b = json as SoundBank;
  const fail = (what: string): never => {
    throw new Error(`sound bank${b && typeof b === 'object' && 'id' in b ? ` ${b.id}` : ''}: ${what}`);
  };
  if (!b || typeof b !== 'object') fail('not an object');
  if (b.schemaVersion !== SOUND_BANK_SCHEMA) fail(`schemaVersion ${b.schemaVersion}, expected ${SOUND_BANK_SCHEMA}`);
  if (typeof b.master !== 'number' || b.master < 0 || b.master > 1) fail('master must be 0..1');
  const { engine, tyreSqueal, wind, rumble } = b.cues ?? ({} as SoundBank['cues']);
  if (!engine || !tyreSqueal || !wind || !rumble) fail('needs cues engine, tyreSqueal, wind and rumble');
  if (!engine.bands?.length) fail('engine needs at least one band');
  for (let i = 1; i < engine.bands.length; i++)
    if (!(engine.bands[i].rpm > engine.bands[i - 1].rpm)) fail('engine bands must rise in rpm');
  for (const [name, r] of [
    ['tyreSqueal.slipRatio', tyreSqueal.slipRatio],
    ['tyreSqueal.slipAngleDeg', tyreSqueal.slipAngleDeg],
    ['tyreSqueal.pitch', tyreSqueal.pitch],
    ['wind.speed', wind.speed],
    ['wind.gain', wind.gain],
    ['wind.cutoffHz', wind.cutoffHz],
    ['rumble.speed', rumble.speed],
    ['rumble.cutoffHz', rumble.cutoffHz],
  ] as const)
    if (!isRange(r)) fail(`${name} must be [low, high]`);
  for (const s of [...tyreSqueal.surfaces, ...Object.keys(rumble.surfaces)])
    if (!(SURFACE_NAMES as readonly string[]).includes(s)) fail(`unknown surface ${s}`);
  return b;
}
