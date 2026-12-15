// Runs against the built module: bun run --filter @meridian/physics build:wasm first (CI does).
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { decodeCarState, loadPhysics, Surface } from '../src/index.ts';

const wasm = readFileSync(new URL('../pkg/physics_wasm_bg.wasm', import.meta.url));
const mod = await loadPhysics({ wasm });

test('a car spawns, settles and drives forward under throttle', () => {
  const p = new mod.Physics();
  p.add_ground(500, Surface.Asphalt);
  const car = p.spawn_car(mod.sample_car_json(), 0, 0.5, 0, 0);
  for (let i = 0; i < 120; i++) p.step();
  const parked = decodeCarState(p.car_state(car));
  assert.ok(parked.wheels.every((w) => w.inContact));
  p.set_input(car, 1, 0, 0, 0, 0);
  for (let i = 0; i < 600; i++) p.step();
  const s = decodeCarState(p.car_state(car));
  assert.ok(s.speed > 15, `speed ${s.speed}`);
  assert.ok(s.position[2] > 20);
  assert.equal(p.tick, 720);
  p.free();
});

test('bad car specs are refused with a message', () => {
  const p = new mod.Physics();
  assert.throws(() => p.spawn_car('{"id": "x"}', 0, 1, 0, 0), /missing field|unknown field/);
  p.free();
});

test('wire input drives the car exactly like set_input', () => {
  const run = (wire: boolean) => {
    const p = new mod.Physics();
    p.add_ground(200, Surface.Asphalt);
    const car = p.spawn_car(mod.sample_car_json(), 0, 0.5, 0, 0);
    for (let i = 0; i < 240; i++) {
      if (wire) p.set_input_wire(car, new Uint8Array([255, 0, 0, 0xff, 0x3f, 0]));
      else p.set_input(car, 1, 0, 16383 / 32767, 0, 0);
      p.step();
    }
    const h = p.state_hash();
    p.free();
    return h;
  };
  assert.equal(run(true), run(false));
});

test('WASM matches the native build bit for bit', (t) => {
  const golden = new URL('../../../target/native-reference.txt', import.meta.url);
  if (!existsSync(golden))
    return t.skip('run `cargo run --release -p physics-core --example reference > target/native-reference.txt` first');
  assert.equal(mod.reference_scenario_hash(), readFileSync(golden, 'utf8').trim());
});
