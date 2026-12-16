import { Scheduler, Services, World } from '@meridian/ecs';
import { TELEMETRY_HEADER, TELEMETRY_WHEEL_FIELDS } from '@meridian/physics';
import { describe, expect, test } from 'vite-plus/test';
import carSounds from '../../../content/audio/car.json' with { type: 'json' };
import { AudioControls } from '../src/audio/audio-controls.ts';
import { parseSoundBank, type SoundBank } from '../src/audio/bank.ts';
import { audioMix, smoothstep, type AudioInput } from '../src/audio/mix.ts';
import { engineLoop, noiseLoop, squealLoop } from '../src/audio/synth.ts';
import { AudioControlsService, AudioService, CarBody, CarTelemetry, PlayerControlled } from '../src/components.ts';
import type { InputSource } from '../src/input.ts';
import { AudioSystem } from '../src/systems.ts';

const bank = parseSoundBank(carSounds);
const wheel = (over: Partial<AudioInput['wheels'][number]> = {}) => ({
  slipRatio: 0,
  slipAngle: 0,
  load: 3500,
  inContact: true,
  surface: 0,
  ...over,
});
const input = (over: Partial<AudioInput> = {}): AudioInput => ({
  speed: 20,
  rpm: 3000,
  throttle: 0.5,
  wheels: [wheel(), wheel(), wheel(), wheel()],
  ...over,
});

describe('sound bank', () => {
  test('the shipped bank parses', () => {
    expect(bank.cues.engine.bands.map((b) => b.rpm)).toEqual([900, 2600, 4600, 6800]);
  });

  test('bad banks are refused with the reason', () => {
    const bad = (change: (b: SoundBank) => void) => {
      const b = structuredClone(carSounds) as unknown as SoundBank;
      change(b);
      return () => parseSoundBank(b);
    };
    expect(bad((b) => (b.schemaVersion = 2))).toThrow(/schemaVersion/);
    expect(bad((b) => b.cues.engine.bands.reverse())).toThrow(/rise in rpm/);
    expect(bad((b) => (b.cues.wind.speed = [70, 6]))).toThrow(/wind.speed/);
    expect(bad((b) => b.cues.tyreSqueal.surfaces.push('lava' as never))).toThrow(/unknown surface lava/);
  });
});

describe('engine', () => {
  test('the two bands around the rpm crossfade at equal power, each at rpm/band speed', () => {
    const m = audioMix(bank, input({ rpm: 3600, throttle: 1 }));
    const gains = m.engine.map((e) => e.gain);
    expect(gains[0]).toBe(0);
    expect(gains[3]).toBe(0);
    // Halfway between 2600 and 4600: equal shares, constant power.
    expect(gains[1]).toBeCloseTo(gains[2]);
    expect(gains[1] ** 2 + gains[2] ** 2).toBeCloseTo(0.9 ** 2);
    expect(m.engine[1].rate).toBeCloseTo(3600 / 2600);
    expect(m.engine[2].rate).toBeCloseTo(3600 / 4600);
  });

  test('at a band rpm only that band plays, at its recorded speed', () => {
    const m = audioMix(bank, input({ rpm: 4600 }));
    expect(m.engine.map((e) => e.gain > 1e-9)).toEqual([false, false, true, false]);
    expect(m.engine[2].rate).toBe(1);
  });

  test('below the first band and above the last, the end band plays alone', () => {
    expect(audioMix(bank, input({ rpm: 700 })).engine.map((e) => e.gain > 0)).toEqual([true, false, false, false]);
    expect(audioMix(bank, input({ rpm: 7500 })).engine.map((e) => e.gain > 0)).toEqual([false, false, false, true]);
    expect(audioMix(bank, input({ rpm: 0 })).engine.every((e) => e.gain === 0)).toBe(true);
  });

  test('throttle raises the level and opens the low-pass', () => {
    const off = audioMix(bank, input({ rpm: 2600, throttle: 0 }));
    const on = audioMix(bank, input({ rpm: 2600, throttle: 1 }));
    expect(off.engine[1].gain).toBeCloseTo(0.35);
    expect(on.engine[1].gain).toBeCloseTo(0.9);
    expect(off.engineCutoff).toBe(900);
    expect(on.engineCutoff).toBe(4200);
  });
});

describe('tyres, wind and rumble', () => {
  test('no squeal while gripping; full squeal when all four slide; louder and higher with the slide', () => {
    expect(audioMix(bank, input()).squeal.gain).toBe(0);
    const sliding = (angleDeg: number) =>
      audioMix(
        bank,
        input({ wheels: Array.from({ length: 4 }, () => wheel({ slipAngle: (angleDeg * Math.PI) / 180 })) }),
      );
    expect(sliding(20).squeal.gain).toBeCloseTo(0.45);
    expect(sliding(20).squeal.rate).toBeCloseTo(1.12);
    expect(sliding(9).squeal.gain).toBeGreaterThan(0);
    expect(sliding(9).squeal.gain).toBeLessThan(sliding(12).squeal.gain);
  });

  test('wheelspin squeals by slip ratio; not on grass, not in the air, not standing still', () => {
    const spin = (over: Partial<AudioInput['wheels'][number]>, speed = 10) =>
      audioMix(
        bank,
        input({
          speed,
          wheels: [wheel(), wheel(), wheel({ slipRatio: 0.6, ...over }), wheel({ slipRatio: 0.6, ...over })],
        }),
      ).squeal.gain;
    expect(spin({})).toBeCloseTo(0.45 / 2);
    expect(spin({ surface: 5 })).toBe(0);
    expect(spin({ inContact: false })).toBe(0);
    expect(spin({}, 0.5)).toBe(0);
  });

  test('wind rises with speed', () => {
    const at = (speed: number) => audioMix(bank, input({ speed })).wind;
    expect(at(3).gain).toBe(0);
    expect(at(30).gain).toBeGreaterThan(at(15).gain);
    expect(at(90)).toEqual({ gain: 0.4, cutoff: 3000 });
  });

  test('rumble follows the surfaces under the wheels and the speed', () => {
    const on = (surface: number, speed = 40) =>
      audioMix(bank, input({ speed, wheels: Array.from({ length: 4 }, () => wheel({ surface })) })).rumble.gain;
    expect(on(0)).toBeCloseTo(0.8 * 0.06);
    expect(on(3)).toBeCloseTo(0.8 * 0.6);
    expect(on(3, 0)).toBe(0);
    // Two wheels on the kerb, two on asphalt.
    const mixed = audioMix(
      bank,
      input({ speed: 40, wheels: [wheel(), wheel(), wheel({ surface: 9 }), wheel({ surface: 9 })] }),
    );
    expect(mixed.rumble.gain).toBeCloseTo((0.8 * (0.06 + 0.7)) / 2);
    // Airborne: nothing.
    expect(
      audioMix(bank, input({ wheels: Array.from({ length: 4 }, () => wheel({ inContact: false })) })).rumble.gain,
    ).toBe(0);
  });

  test('smoothstep', () => {
    expect([smoothstep([0, 1], -1), smoothstep([0, 1], 0.5), smoothstep([0, 1], 2)]).toEqual([0, 0.5, 1]);
  });
});

describe('procedural loops', () => {
  const rate = 48000;
  // A loop is seamless when the step across the seam is no bigger than steps inside it.
  const seamless = (x: Float32Array) => {
    let maxStep = 0;
    for (let i = 1; i < x.length; i++) maxStep = Math.max(maxStep, Math.abs(x[i] - x[i - 1]));
    return Math.abs(x[0] - x[x.length - 1]) <= maxStep;
  };

  test('engine loops hold whole engine cycles and loop seamlessly', () => {
    for (const rpm of [900, 2600, 6800]) {
      const x = engineLoop(rate, rpm, 6, 0.5);
      const cycles = (x.length / rate) * (rpm / 120);
      expect(Math.abs(cycles - Math.round(cycles))).toBeLessThan(0.01);
      expect(seamless(x)).toBe(true);
      expect(Math.max(...x.map(Math.abs))).toBeCloseTo(0.9);
    }
  });

  test('squeal and noise loops are seamless, normalised and deterministic', () => {
    for (const x of [
      squealLoop(rate, 1),
      noiseLoop(rate, 'pink', 2),
      noiseLoop(rate, 'brown', 2),
      noiseLoop(rate, 'white', 1),
    ]) {
      expect(seamless(x)).toBe(true);
      expect(Math.max(...x.map(Math.abs))).toBeCloseTo(0.8);
    }
    expect(noiseLoop(rate, 'pink', 1)).toEqual(noiseLoop(rate, 'pink', 1));
  });
});

test('M mutes, - and = step the volume, once per press; changes are reported', () => {
  const down = new Set<string>();
  const source: InputSource = { isDown: (k) => down.has(k), gamepads: () => [] };
  const c = new AudioControls(source, { volume: 0.8, muted: false });
  const saved: unknown[] = [];
  c.onChange = (s) => saved.push(s);
  down.add('KeyM');
  expect(c.sample()).toBe(true);
  expect(c.sample()).toBe(false); // still held
  expect(c.state.muted).toBe(true);
  down.clear();
  c.sample();
  down.add('Equal');
  c.sample();
  expect(c.state).toEqual({ volume: 0.9, muted: false });
  down.clear();
  c.sample();
  down.add('Equal');
  c.sample();
  down.clear();
  c.sample();
  down.add('Equal');
  c.sample();
  expect(c.state.volume).toBe(1);
  expect(saved).toEqual([
    { volume: 0.8, muted: true },
    { volume: 0.9, muted: false },
    { volume: 1, muted: false },
    { volume: 1, muted: false },
  ]);
});

test("the audio system sends the player car's mix to the sink and applies the volume keys", () => {
  const world = new World();
  const services = new Services();
  const mixes: unknown[] = [];
  const volumes: [number, boolean][] = [];
  const down = new Set<string>();
  services
    .provide(AudioService, { bank, sink: { apply: (m) => mixes.push(m), setVolume: (v, m) => volumes.push([v, m]) } })
    .provide(
      AudioControlsService,
      new AudioControls({ isDown: (k) => down.has(k), gamepads: () => [] }, { volume: 0.5, muted: false }),
    );
  const system = new AudioSystem();
  const scheduler = new Scheduler(world, services).add(system);
  const e = world.create();
  const state = new Float32Array(13 + 7 * 4);
  [state[10], state[11]] = [25, 4600];
  const drive = new Float32Array(TELEMETRY_HEADER + 4 * TELEMETRY_WHEEL_FIELDS);
  drive[0] = 1; // full throttle
  world.add(e, CarBody, { id: 0 });
  world.add(e, CarTelemetry, { state, drive });
  world.add(e, PlayerControlled);
  scheduler.frame(1 / 60);
  expect(volumes).toEqual([[0.5, false]]);
  expect(mixes).toHaveLength(1);
  expect(system.last!.engine[2]).toEqual({ gain: 0.9, rate: 1 });
  down.add('KeyM');
  scheduler.frame(1 / 60);
  expect(volumes.at(-1)).toEqual([0.5, true]);
});
