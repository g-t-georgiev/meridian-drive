// Runs against the built module: bun run --filter @meridian/physics build:wasm first (CI does).
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { AssistLevel, decodeCarState, decodeTelemetry, loadPhysics, Surface } from '../src/index.ts';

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

test('telemetry reports loads, assists and tyre state, and assists can change', () => {
  const p = new mod.Physics();
  p.add_ground(500, Surface.Asphalt);
  const car = p.spawn_car(mod.sample_car_json(), 0, 0.5, 0, 0);
  for (let i = 0; i < 120; i++) p.step();
  const t = decodeTelemetry(p.car_telemetry(car));
  assert.equal(t.wheels.length, 4);
  const load = t.wheels.reduce((sum, w) => sum + w.load, 0);
  assert.ok(load > 9000 && load < 20000, `total load ${load} N`);
  assert.ok(t.redlineRpm > t.idleRpm && t.gears >= 4);
  p.set_assists(car, AssistLevel.high, AssistLevel.low, AssistLevel.off);
  assert.deepEqual(decodeTelemetry(p.car_telemetry(car)).assists, { abs: 2, tcs: 1, esc: 0 });
  assert.throws(() => p.set_assists(car, 3 as AssistLevel, 0, 0), /0, 1 or 2/);
  assert.equal(p.car_telemetry(999).length, 0);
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

test('handling scenarios match the native build bit for bit', (t) => {
  const golden = new URL('../../../target/native-handling.txt', import.meta.url);
  if (!existsSync(golden))
    return t.skip('run `cargo run --release -p physics-core --example handling > target/native-handling.txt` first');
  assert.equal(mod.handling_scenarios_hash(), readFileSync(golden, 'utf8').trim());
});

test('WASM matches the native build bit for bit', (t) => {
  const golden = new URL('../../../target/native-reference.txt', import.meta.url);
  if (!existsSync(golden))
    return t.skip(
      'run `cargo run --release -p physics-core --example physics-reference > target/native-reference.txt` first',
    );
  assert.equal(mod.reference_scenario_hash(), readFileSync(golden, 'utf8').trim());
});

test('terrain tiles stream as heightfields', () => {
  const p = new mod.Physics();
  const res = 65;
  const step = 256 / (res - 1);
  const tile = (tx: number, tz: number, coarse: boolean) => {
    const n = coarse ? 17 : res;
    const k = coarse ? 4 : 1;
    const h = new Float32Array(n * n);
    for (let r = 0; r < n; r++)
      for (let c = 0; c < n; c++) h[r * n + c] = 0.05 * (tx * 256 + c * k * step) + 0.02 * (tz * 256 + r * k * step);
    return h;
  };
  const plan = p.terrain_plan(new Float32Array([10, 10]), 1, 2);
  assert.equal(plan.length, 25 * 3);
  for (let i = 0; i < plan.length; i += 3) {
    const [op, tx, tz] = [plan[i], plan[i + 1], plan[i + 2]];
    assert.ok(op === 1 || op === 2);
    p.add_terrain_tile(tx, tz, tile(tx, tz, op === 2), op === 2 ? 17 : res, op === 2, Surface.Grass);
  }
  assert.equal(p.terrain_plan(new Float32Array([10, 10]), 1, 2).length, 0);
  // The plane is exact on both levels of detail.
  for (const [x, z] of [
    [10, 10],
    [255.5, 3],
    [-300, 400],
    [600, -500],
  ])
    assert.ok(Math.abs(p.ground_height(x, z) - (0.05 * x + 0.02 * z)) < 2e-3, `${x}, ${z}`);
  assert.ok(Number.isNaN(p.ground_height(5000, 0)));
  // Moving one tile east unloads the west column and loads a new east one.
  const next = p.terrain_plan(new Float32Array([266, 10]), 1, 2);
  const ops = [0, 0, 0];
  for (let i = 0; i < next.length; i += 3) ops[next[i]]++;
  assert.deepEqual([ops[0], ops[2] >= 5], [5, true]);
  assert.ok(p.remove_terrain_tile(0, 0) && !p.remove_terrain_tile(0, 0));
  p.free();
});
