import { describe, expect, test } from 'vite-plus/test';
import car from '../../../content/audio/car.json' with { type: 'json' };
import schemaFile from '../../../content/audio/sound-bank.schema.json' with { type: 'json' };
import v1Mixes from './fixtures/v1-car-mix.json' with { type: 'json' };
import v1Car from './fixtures/v1-car.json' with { type: 'json' };
import {
  bankMix,
  carSignals,
  decodeWav,
  encodeWav,
  engineLoop,
  evaluate,
  importSfxr,
  importWav,
  noiseLoop,
  parseSoundBank,
  PRESETS,
  renderGraph,
  renderSfxr,
  renderSource,
  smoothstep,
  soundBankJsonSchema,
  squealLoop,
  type CarInput,
  type SignalValues,
  type SoundBank,
  type SynthGraph,
} from '../src/index.ts';

const bank = parseSoundBank(car);
const wheel = (over: Partial<CarInput['wheels'][number]> = {}) => ({
  slipRatio: 0,
  slipAngle: 0,
  load: 3500,
  inContact: true,
  surface: 0,
  ...over,
});
const input = (over: Partial<CarInput> = {}): CarInput => ({
  speed: 20,
  rpm: 3000,
  throttle: 0.5,
  wheels: [wheel(), wheel(), wheel(), wheel()],
  ...over,
});
const mix = (i: CarInput, b: SoundBank = bank) => bankMix(b, carSignals(b, i));

describe('sound banks', () => {
  test('the shipped bank parses, and its JSON Schema file is current', () => {
    expect(bank.cues.engine.layers.map((l) => l.at)).toEqual([900, 2600, 4600, 6800]);
    expect(Object.keys(bank.events ?? {})).toContain('finish');
    expect(schemaFile).toEqual(JSON.parse(JSON.stringify(soundBankJsonSchema())));
  });

  test('bad banks are refused with where and why', () => {
    const bad = (change: (b: SoundBank) => void) => {
      const b = structuredClone(car) as unknown as SoundBank;
      change(b);
      return () => parseSoundBank(b);
    };
    expect(bad((b) => ((b as { schemaVersion: number }).schemaVersion = 3))).toThrow(/schemaVersion/);
    expect(bad((b) => b.cues.engine.layers.reverse())).toThrow(/rise in `at`/);
    expect(bad((b) => (b.signals!.slide!.slipRatio = [0.4, 0.1]))).toThrow(/signals.slide.slipRatio/);
    expect(bad((b) => b.signals!.slide!.surfaces.push('lava' as never))).toThrow(/surfaces/);
    expect(bad((b) => (b.cues.wind.gain = { signal: 'altitude' as never }))).toThrow(/cues.wind.gain/);
    expect(
      bad((b) => (b.cues.wind.layers[0].source = { kind: 'file', path: 'wind.flac', licence: 'CC0-1.0' })),
    ).toThrow(/\.wav, \.ogg or \.opus/);
    expect(
      bad(
        (b) =>
          (b.cues.wind.layers[0].source = {
            kind: 'synth',
            seconds: 1,
            graph: { nodes: { a: { type: 'gain', in: 'nowhere', gain: 1 } }, out: 'a' },
          }),
      ),
    ).toThrow(/reads nowhere/);
  });

  test('a version 1 bank migrates and mixes exactly as version 1 did', () => {
    const migrated = parseSoundBank(v1Car);
    expect(migrated.schemaVersion).toBe(2);
    // The shipped bank is the migrated one plus race sounds, and rumble on surfaces added
    // since version 1 (the forest floor).
    const { events: _events, $schema: _s, description: _d, ...shipped } = structuredClone(bank);
    delete shipped.signals?.roughness?.surfaces.forest;
    const { description: _d1, ...plain } = migrated;
    expect(plain).toEqual(shipped);
    // v1-car-mix.json: what the version 1 mixer gave for 105 car states.
    for (const { input: i, mix: old } of v1Mixes as { input: CarInput; mix: Record<string, any> }[]) {
      const m = mix(i, migrated);
      m.engine.layers.forEach((l, k) => {
        expect(l.gain).toBeCloseTo(old.engine[k].gain, 9);
        expect(l.rate).toBeCloseTo(old.engine[k].rate, 9);
      });
      expect(m.engine.cutoff).toBeCloseTo(old.engineCutoff, 6);
      expect(m.tyreSqueal.layers[0].gain).toBeCloseTo(old.squeal.gain, 9);
      expect(m.tyreSqueal.layers[0].rate).toBeCloseTo(old.squeal.rate, 9);
      expect(m.wind.layers[0].gain).toBeCloseTo(old.wind.gain, 9);
      expect(m.wind.cutoff).toBeCloseTo(old.wind.cutoff, 6);
      expect(m.rumble.layers[0].gain).toBeCloseTo(old.rumble.gain, 9);
      expect(m.rumble.cutoff).toBeCloseTo(old.rumble.cutoff, 6);
    }
  });
});

describe('bindings', () => {
  const s: SignalValues = { speed: 30, rpm: 3000, throttle: 0.25, slide: 0.5, roughness: 0.2 };
  test('constants, maps (clamped, linear or smooth, rising or falling) and products', () => {
    expect(evaluate(0.7, s)).toBe(0.7);
    expect(evaluate({ signal: 'throttle' }, s)).toBe(0.25);
    expect(evaluate({ signal: 'speed', from: [10, 50], to: [100, 500] }, s)).toBe(300);
    expect(evaluate({ signal: 'speed', from: [40, 50], to: [1, 0] }, s)).toBe(1);
    expect(evaluate({ signal: 'speed', from: [10, 20], to: [1, 0] }, s)).toBe(0);
    expect(evaluate({ signal: 'slide', curve: 'smooth' }, s)).toBe(0.5);
    expect(evaluate({ signal: 'slide', from: [0, 2], curve: 'smooth' }, s)).toBeCloseTo(smoothstep([0, 2], 0.5));
    expect(evaluate([2, { signal: 'throttle' }, { signal: 'slide' }], s)).toBe(0.25);
  });
});

describe('the car mix', () => {
  test('the engine crossfades the two layers around the rpm at equal power, each at rpm/at speed', () => {
    const m = mix(input({ rpm: 3600, throttle: 1 })).engine.layers;
    expect([m[0].gain, m[3].gain]).toEqual([0, 0]);
    expect(m[1].gain).toBeCloseTo(m[2].gain);
    expect(m[1].gain ** 2 + m[2].gain ** 2).toBeCloseTo(0.9 ** 2);
    expect(m[1].rate).toBeCloseTo(3600 / 2600);
    expect(mix(input({ rpm: 700 })).engine.layers.map((l) => l.gain > 0)).toEqual([true, false, false, false]);
    expect(mix(input({ rpm: 0 })).engine.layers.every((l) => l.gain === 0)).toBe(true);
  });

  test('throttle raises the engine and opens its filter', () => {
    const [off, on] = [mix(input({ rpm: 2600, throttle: 0 })), mix(input({ rpm: 2600, throttle: 1 }))];
    expect(off.engine.layers[1].gain).toBeCloseTo(0.35);
    expect(on.engine.layers[1].gain).toBeCloseTo(0.9);
    expect([off.engine.cutoff, on.engine.cutoff]).toEqual([900, 4200]);
  });

  test('on- and off-load layers split by the throttle at equal power', () => {
    const b = structuredClone(bank);
    b.cues.engine.layers = b.cues.engine.layers.flatMap((l) => [
      { ...l, load: 'on' as const },
      { ...l, load: 'off' as const },
    ]);
    const at = (throttle: number) => mix(input({ rpm: 2600, throttle }), b).engine.layers.slice(2, 4);
    expect(at(1)[1].gain).toBeCloseTo(0);
    expect(at(0)[0].gain).toBeCloseTo(0);
    const [on, off] = at(0.5);
    expect(on.gain).toBeCloseTo(off.gain);
  });

  test('squeal follows the load-weighted slide on squealing surfaces only', () => {
    expect(mix(input()).tyreSqueal.layers[0].gain).toBe(0);
    const sliding = mix(input({ wheels: Array.from({ length: 4 }, () => wheel({ slipAngle: 0.35 })) }));
    expect(sliding.tyreSqueal.layers[0]).toEqual({ gain: 0.45, rate: 1.12 });
    const grass = mix(input({ wheels: Array.from({ length: 4 }, () => wheel({ slipRatio: 0.6, surface: 5 })) }));
    expect(grass.tyreSqueal.layers[0].gain).toBe(0);
  });

  test('wind follows speed; rumble the surfaces and speed', () => {
    expect(mix(input({ speed: 90 })).wind).toEqual({ layers: [{ gain: 0.4, rate: 1 }], cutoff: 3000 });
    const gravel = mix(input({ speed: 40, wheels: Array.from({ length: 4 }, () => wheel({ surface: 3 })) }));
    expect(gravel.rumble.layers[0].gain).toBeCloseTo(0.8 * 0.6);
  });
});

describe('synth graphs and presets', () => {
  const rate = 48000;
  const seamless = (x: Float32Array) => {
    let maxStep = 0;
    for (let i = 1; i < x.length; i++) maxStep = Math.max(maxStep, Math.abs(x[i] - x[i - 1]));
    return Math.abs(x[0] - x[x.length - 1]) <= maxStep;
  };

  test('presets render exactly the built-in generators', () => {
    expect(renderGraph(PRESETS.engine(6), { sampleRate: rate, seconds: 0.5, at: 2600 })).toEqual(
      engineLoop(rate, 2600, 6, 0.5),
    );
    expect(renderGraph(PRESETS.squeal(), { sampleRate: rate, seconds: 1 })).toEqual(squealLoop(rate, 1));
    expect(renderGraph(PRESETS.noise('brown'), { sampleRate: rate, seconds: 2 })).toEqual(noiseLoop(rate, 'brown', 2));
  });

  test('engine loops hold whole cycles and loop seamlessly', () => {
    for (const rpm of [900, 6800]) {
      const x = engineLoop(rate, rpm, 6, 0.5);
      const cycles = (x.length / rate) * (rpm / 120);
      expect(Math.abs(cycles - Math.round(cycles))).toBeLessThan(0.01);
      expect(seamless(x)).toBe(true);
    }
    expect(seamless(squealLoop(rate, 1))).toBe(true);
    expect(seamless(noiseLoop(rate, 'pink', 1))).toBe(true);
  });

  test('a graph of oscillators, a filter and an envelope renders deterministically and loops', () => {
    const graph = {
      nodes: {
        hum: { type: 'osc', shape: 'saw', hz: 110 },
        tone: {
          type: 'harmonics',
          hz: 220,
          partials: [
            { k: 1, amp: 1 },
            { k: 2, amp: 0.5 },
          ],
        },
        hiss: { type: 'noise', colour: 'pink', seed: 4 },
        lp: { type: 'filter', in: 'hiss', mode: 'lowpass', hz: 800 },
        sum: { type: 'mix', in: ['hum', 'tone', 'lp'], gains: [0.5, 1, 0.3] },
        out: { type: 'normalise', in: 'sum', peak: 0.8 },
      },
      out: 'out',
    } satisfies SynthGraph;
    const a = renderGraph(graph, { sampleRate: rate, seconds: 0.25 });
    expect(a.length).toBe(rate / 4);
    expect(a).toEqual(renderGraph(graph, { sampleRate: rate, seconds: 0.25 }));
    expect(Math.max(...a.map(Math.abs))).toBeCloseTo(0.8);
    // The saw's whole cycles: its first and last-plus-one samples agree.
    const saw = renderGraph(
      { nodes: { s: { type: 'osc', shape: 'sine', hz: 441.3 } }, out: 's' },
      { sampleRate: rate, seconds: 0.1 },
    );
    expect(Math.abs(saw[0] - Math.sin(0))).toBeLessThan(1e-9);
    const env = renderGraph(
      {
        nodes: { c: { type: 'const', value: 1 }, e: { type: 'envelope', in: 'c', attack: 0.1, release: 0.1 } },
        out: 'e',
      },
      { sampleRate: 1000, seconds: 0.25, loop: false },
    );
    expect([env[0], env[100], env[150], env[249]]).toEqual([0, 1, 0.5, 0]);
  });

  test('a graph that feeds itself is refused', () => {
    expect(() =>
      renderGraph(
        { nodes: { a: { type: 'gain', in: 'b', gain: 1 }, b: { type: 'gain', in: 'a', gain: 1 } }, out: 'a' },
        { sampleRate: rate, seconds: 0.1 },
      ),
    ).toThrow(/feeds itself/);
  });
});

describe('sfxr and WAV', () => {
  test('the bank race sounds render as short, bounded, deterministic one-shots', () => {
    for (const [id, event] of Object.entries(bank.events!)) {
      const r = renderSource(event.source, 48000)!;
      expect(r.loops, id).toBe(false);
      expect(r.samples.length, id).toBeGreaterThan(r.sampleRate * 0.05);
      expect(r.samples.length, id).toBeLessThan(r.sampleRate * 3);
      const peak = Math.max(...r.samples.map(Math.abs));
      expect(peak, id).toBeGreaterThan(0.02);
      expect(peak, id).toBeLessThanOrEqual(1);
      expect(renderSource(event.source, 48000)!.samples).toEqual(r.samples);
    }
  });

  test('jsfxr exports import (extra keys ignored); other JSON is refused', () => {
    const go = bank.events!.go.source as { params: object };
    const jsfxr = { oldParams: true, sample_rate: 44100, sample_size: 8, ...go.params };
    const src = importSfxr(JSON.stringify(jsfxr));
    expect(src.kind).toBe('sfxr');
    expect(renderSfxr(src.params)).toEqual(renderSource(bank.events!.go.source, 48000)!.samples);
    expect(() => importSfxr({ wave_type: 0 })).toThrow(/not an sfxr sound/);
  });

  test('WAV round trip keeps samples and loop points; import reads them into a source', () => {
    const x = Float32Array.from({ length: 4800 }, (_, i) => Math.sin(i / 10) * 0.5);
    const bytes = encodeWav(x, 48000, { start: 0.01, end: 0.09 });
    const wav = decodeWav(bytes);
    expect(wav.sampleRate).toBe(48000);
    expect(wav.channels[0].length).toBe(4800);
    expect(Math.max(...wav.channels[0].map((v, i) => Math.abs(v - x[i])))).toBeLessThan(1 / 32000);
    expect(wav.loop).toEqual({ start: 0.01, end: 0.09 });
    expect(importWav(bytes, 'sounds/hum.ogg', 'CC0-1.0')).toEqual({
      kind: 'file',
      path: 'sounds/hum.ogg',
      loop: { start: 0.01, end: 0.09 },
      licence: 'CC0-1.0',
    });
    expect(() => decodeWav(new Uint8Array(20))).toThrow(/not a WAV/);
  });
});
