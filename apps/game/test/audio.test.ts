import { Scheduler, Services, World } from '@meridian/ecs';
import { TELEMETRY_HEADER, TELEMETRY_WHEEL_FIELDS } from '@meridian/physics';
import { expect, test } from 'vite-plus/test';
import carSounds from '../../../content/audio/car.json' with { type: 'json' };
import { AudioControls } from '../src/audio/audio-controls.ts';
import { parseSoundBank } from '@meridian/audio';
import { SoundTriggers } from '../src/audio/triggers.ts';
import {
  AudioControlsService,
  AudioService,
  CarBody,
  CarTelemetry,
  PlayerControlled,
  SoundTriggersService,
} from '../src/components.ts';
import type { InputSource } from '../src/input.ts';
import { AudioSystem } from '../src/systems.ts';

const bank = parseSoundBank(carSounds);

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

test("the audio system sends the player car's mix to the sink, plays triggered events and applies the volume keys", () => {
  const world = new World();
  const services = new Services();
  const mixes: unknown[] = [];
  const volumes: [number, boolean][] = [];
  const played: string[] = [];
  const down = new Set<string>();
  const triggers = new SoundTriggers();
  services
    .provide(AudioService, {
      bank,
      sink: { apply: (m) => mixes.push(m), play: (e) => played.push(e), setVolume: (v, m) => volumes.push([v, m]) },
    })
    .provide(SoundTriggersService, triggers)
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
  triggers.fire('countdown');
  triggers.fire('go');
  scheduler.frame(1 / 60);
  expect(volumes).toEqual([[0.5, false]]);
  expect(mixes).toHaveLength(1);
  expect(system.signals).toMatchObject({ speed: 25, rpm: 4600, throttle: 1 });
  expect(system.last!.engine.layers[2]).toEqual({ gain: 0.9, rate: 1 });
  // The race sounds raised this frame play once.
  expect(played).toEqual(['countdown', 'go']);
  scheduler.frame(1 / 60);
  expect(played).toHaveLength(2);
  down.add('KeyM');
  scheduler.frame(1 / 60);
  expect(volumes.at(-1)).toEqual([0.5, true]);
});
