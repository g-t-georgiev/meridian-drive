/**
 * Pedestrians' voices: layer 5 of their behaviour (docs/pedestrians.md). A **voice bank**
 * (`content/audio/voices.json`) says what each kind of bark sounds like and how it is played;
 * the `VoiceDirector` decides, for each bark the crowd asks for, whether it is heard and how.
 *
 * - **Barks** (`BARK_KINDS`): a scream, a startled cry, an angry shout ("Get out of here!",
 *   "What are you doing?!"), a concerned call, a relieved sigh. Each has its lines (sources:
 *   synth, sfxr or recorded files, so recordings replace placeholders in the data alone), a
 *   gain, how far it carries, cooldowns (per pedestrian and per kind) and a chance to be said.
 * - **Impacts** (`IMPACT_KINDS`): a fist on a car (`bang`), a body hit (`thud`).
 * - **Voices**: each pedestrian gets one of the bank's voices (by its id), which sets the pitch
 *   its lines play at, varied a little per line. A bark can also have recorded lines for a
 *   voice (`byVoice`), said as recorded by the pedestrians with that voice.
 * - **Sources**: made now (sfxr placeholders); CC0 clips or own recordings later, as `file`
 *   sources with their licence (and a credit in DATA_SOURCES.md), in `lines` or `byVoice`.
 * - **The director** keeps the cooldowns, drops what is out of earshot, never repeats a line
 *   straight away, and plays at most `maxVoices` at once (the nearer first). It is independent
 *   of any audio API: the game plays what it returns.
 */
import { z } from 'zod';
import { SoundSource } from './schema.ts';

export const VOICE_BANK_SCHEMA = 1;

export const BARK_KINDS = ['scream', 'startled', 'angry', 'concerned', 'relieved'] as const;
export type BarkKind = (typeof BARK_KINDS)[number];
export const IMPACT_KINDS = ['bang', 'thud'] as const;
export type ImpactKind = (typeof IMPACT_KINDS)[number];

const range = z.tuple([z.number().positive(), z.number().positive()]);

export const VoiceType = z
  .object({
    id: z.string().min(1),
    description: z.string().optional(),
    /** Playback rate of its lines (1: as made), picked per pedestrian within this range. */
    pitch: range.describe('Playback rate of its lines, picked per pedestrian within [low, high].'),
    gain: z.number().min(0).max(2).optional(),
  })
  .strict();
export type VoiceType = z.infer<typeof VoiceType>;

export const Bark = z
  .object({
    description: z.string().optional(),
    lines: z.array(SoundSource).min(1).describe('The lines said, one picked each time (never the same twice running).'),
    byVoice: z
      .record(z.string(), z.array(SoundSource).min(1))
      .optional()
      .describe(
        'Recorded lines by voice id: a pedestrian with that voice says these, at the speed they were recorded (varied by `jitter` only), instead of `lines` pitched to its voice.',
      ),
    gain: z.number().min(0).max(2),
    range: z.number().positive().describe('Heard within this distance of the listener, metres.'),
    cooldown: z.number().min(0).describe('Seconds before the same pedestrian barks this kind again.'),
    kindCooldown: z.number().min(0).optional().describe('Seconds before anyone barks this kind again.'),
    chance: z.number().min(0).max(1).optional().describe('How often it is said when asked for (default 1).'),
    jitter: z.number().min(0).max(0.5).optional().describe('Pitch varied per line by up to this share (default 0.06).'),
  })
  .strict();
export type Bark = z.infer<typeof Bark>;

export const Impact = z
  .object({
    description: z.string().optional(),
    lines: z.array(SoundSource).min(1),
    gain: z.number().min(0).max(2),
    range: z.number().positive(),
    cooldown: z.number().min(0).optional().describe('Seconds before the same source sounds again.'),
    jitter: z.number().min(0).max(0.5).optional(),
  })
  .strict();
export type Impact = z.infer<typeof Impact>;

export const VoiceBank = z
  .object({
    $schema: z.string().optional(),
    schemaVersion: z.literal(VOICE_BANK_SCHEMA),
    id: z.string().min(1),
    description: z.string().optional(),
    master: z.number().min(0).max(1),
    maxVoices: z.number().int().min(1).max(32).describe('At most this many barks and impacts play at once.'),
    /** Full volume within this distance, then falling off as refDistance / distance. */
    refDistance: z.number().positive(),
    voices: z.array(VoiceType).min(1),
    barks: z.partialRecord(z.enum(BARK_KINDS), Bark).describe('A kind left out is not heard.'),
    impacts: z.partialRecord(z.enum(IMPACT_KINDS), Impact).describe('A kind left out is not heard.'),
  })
  .strict();
export type VoiceBank = z.infer<typeof VoiceBank>;

/** The JSON Schema of a voice bank (what content/audio/voice-bank.schema.json holds). */
export function voiceBankJsonSchema(): Record<string, unknown> {
  return {
    ...z.toJSONSchema(VoiceBank, { target: 'draft-2020-12', io: 'input' }),
    $id: 'https://github.com/g-t-georgiev/meridian-drive/content/audio/voice-bank.schema.json',
    title: 'Meridian Drive voice bank',
  };
}

/** Checks a voice bank and returns it typed; throws with what's wrong. */
export function parseVoiceBank(json: unknown): VoiceBank {
  const r = VoiceBank.safeParse(json);
  if (!r.success) throw new Error(`voice bank: ${z.prettifyError(r.error)}`);
  return r.data;
}

/** A bark or impact asked for: who (a pedestrian's id, or any id of the source), what, where. */
export interface VoiceRequest {
  kind: BarkKind | ImpactKind;
  source: number;
  x: number;
  y?: number;
  z: number;
}

/** What to play. */
export interface VoicePlay {
  kind: BarkKind | ImpactKind;
  /** The set of lines it is from: `lineSet(kind)`, or `lineSet(kind, voice)` for a voice's own. */
  set: string;
  /** Which of the set's lines. */
  line: number;
  /** Playback rate (the voice's pitch, varied). */
  rate: number;
  /** Gain before distance (the player places it in 3D), and its distance gain if it doesn't. */
  gain: number;
  distanceGain: number;
  x: number;
  y: number;
  z: number;
  /** Seconds it lasts (the director counts it as playing until then). */
  seconds: number;
}

/** A small integer hash (for picking a pedestrian's voice and varying its lines). */
export function hash32(a: number, b = 0): number {
  let h = (Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}
const unit = (h: number) => h / 4294967296;

/** The key of a set of lines: a kind's, or a voice's own lines of that kind. */
export function lineSet(kind: string, voice?: string): string {
  return voice === undefined ? kind : `${kind}:${voice}`;
}

/** Every set of lines in a bank, by `lineSet` key (what a player loads). */
export function lineSets(bank: VoiceBank): Map<string, readonly SoundSource[]> {
  const out = new Map<string, readonly SoundSource[]>();
  for (const [kind, bark] of Object.entries(bank.barks)) {
    out.set(lineSet(kind), bark.lines);
    for (const [voice, lines] of Object.entries(bark.byVoice ?? {})) out.set(lineSet(kind, voice), lines);
  }
  for (const [kind, impact] of Object.entries(bank.impacts)) out.set(lineSet(kind), impact.lines);
  return out;
}

const isBark = (k: string): k is BarkKind => (BARK_KINDS as readonly string[]).includes(k);

export class VoiceDirector {
  readonly bank: VoiceBank;
  /** Seconds a line lasts: by set and line (the player knows; 1 s until it says). */
  private readonly length: (set: string, line: number) => number;
  private readonly lastBySource = new Map<string, number>();
  private readonly lastByKind = new Map<string, number>();
  private readonly lastLine = new Map<string, number>();
  private playing: { until: number; d: number }[] = [];
  private count = 0;

  constructor(bank: VoiceBank, length: (set: string, line: number) => number = () => 1) {
    this.bank = bank;
    this.length = length;
  }

  /** Pedestrian `id`'s voice, and the pitch it speaks at. */
  voiceOf(id: number): { voice: VoiceType; pitch: number } {
    const voices = this.bank.voices;
    const voice = voices[hash32(id, 1) % voices.length];
    const [lo, hi] = voice.pitch;
    return { voice, pitch: lo + (hi - lo) * unit(hash32(id, 2)) };
  }

  /**
   * The requests of a moment (`now`, seconds), heard by a listener at (lx, lz): what to play,
   * nearest first, within the cooldowns, ranges and the number of voices.
   */
  pick(requests: readonly VoiceRequest[], now: number, lx: number, lz: number): VoicePlay[] {
    this.playing = this.playing.filter((p) => p.until > now);
    const near = requests
      .map((r) => ({ r, d: Math.hypot(r.x - lx, r.z - lz) }))
      .sort((a, b) => a.d - b.d || a.r.source - b.r.source);
    const out: VoicePlay[] = [];
    for (const { r, d } of near) {
      const play = this.one(r, d, now);
      if (!play) continue;
      if (this.playing.length >= this.bank.maxVoices) {
        // Full: it replaces the furthest playing, if that is further.
        const far = this.playing.reduce((a, b) => (b.d > a.d ? b : a));
        if (far.d <= d) continue;
        this.playing.splice(this.playing.indexOf(far), 1);
      }
      this.playing.push({ until: now + play.seconds, d });
      out.push(play);
    }
    return out;
  }

  private one(r: VoiceRequest, d: number, now: number): VoicePlay | undefined {
    const bark = isBark(r.kind) ? this.bank.barks[r.kind] : undefined;
    const impact = isBark(r.kind) ? undefined : this.bank.impacts[r.kind];
    const slot = bark ?? impact;
    if (!slot || d > slot.range) return undefined;
    const n = this.count++;
    const key = `${r.kind}:${r.source}`;
    const cooldown = (bark ? bark.cooldown : impact?.cooldown) ?? 0;
    if (now - (this.lastBySource.get(key) ?? -Infinity) < cooldown) return undefined;
    if (bark?.kindCooldown && now - (this.lastByKind.get(r.kind) ?? -Infinity) < bark.kindCooldown) return undefined;
    if (bark && unit(hash32(r.source, n * 7 + 3)) >= (bark.chance ?? 1)) return undefined;
    this.lastBySource.set(key, now);
    this.lastByKind.set(r.kind, now);
    const voice = bark ? this.voiceOf(r.source) : undefined;
    // Its voice's own recordings if it has some (as recorded), else the kind's (at its pitch).
    const own = voice && bark?.byVoice?.[voice.voice.id];
    const set = own ? lineSet(r.kind, voice.voice.id) : lineSet(r.kind);
    // A line, not the one just said.
    const lines = (own ?? slot.lines).length;
    let line = hash32(r.source, n * 7 + 5) % lines;
    if (lines > 1 && line === this.lastLine.get(set)) line = (line + 1) % lines;
    this.lastLine.set(set, line);
    const jitter = slot.jitter ?? 0.06;
    const vary = 1 + jitter * (2 * unit(hash32(r.source, n * 7 + 6)) - 1);
    const rate = (own ? 1 : (voice?.pitch ?? 1)) * vary;
    const gain = slot.gain * (voice?.voice.gain ?? 1);
    const distanceGain = Math.min(1, this.bank.refDistance / Math.max(d, 1e-3));
    const seconds = this.length(set, line) / rate;
    return { kind: r.kind, set, line, rate, gain, distanceGain, x: r.x, y: r.y ?? 0, z: r.z, seconds };
  }
}
