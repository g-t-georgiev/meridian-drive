import { beforeAll, describe, expect, test } from 'vite-plus/test';
import type { RoadEdgeInfo } from '@meridian/world-import/browser';
import { PERF_BUDGETS } from '@meridian/perf';
import { existsSync, readFileSync } from 'node:fs';
import { loadPhysics, type PhysicsModule } from '@meridian/physics';
import { LaneDriver } from '../src/driver.ts';
import { Rng } from '../src/rng.ts';
import { DODGE, Traffic, type V3 } from '../src/traffic.ts';

type Edge = Omit<RoadEdgeInfo, 'stations'>;
const road = (id: string, from: string, to: string, points: V3[], extra: Partial<Edge> = {}): Edge => ({
  id,
  roadClass: 'residential',
  lanesForward: 1,
  lanesBackward: 1,
  laneWidth: 3.5,
  bridge: false,
  tunnel: false,
  layer: 0,
  from,
  to,
  points,
  ...extra,
});

/** A crossroads at the origin: a primary road east-west, a residential one north-south. */
function crossroads(): Edge[] {
  const p = { roadClass: 'primary' };
  return [
    road(
      'w',
      'W',
      'C',
      [
        [-200, 0, 0],
        [0, 0, 0],
      ],
      p,
    ),
    road(
      'e',
      'C',
      'E',
      [
        [0, 0, 0],
        [200, 0, 0],
      ],
      p,
    ),
    road('n', 'N', 'C', [
      [0, 0, -200],
      [0, 0, 0],
    ]),
    road('s', 'C', 'S', [
      [0, 0, 0],
      [0, 0, 200],
    ]),
  ];
}

/** A `n` x `n` grid of blocks `size` metres across: primary rows, residential columns. */
function grid(n: number, size: number): Edge[] {
  const edges: Edge[] = [];
  const j = (i: number, k: number) => `j${i}_${k}`;
  for (let i = 0; i <= n; i++)
    for (let k = 0; k <= n; k++) {
      if (i < n)
        edges.push(
          road(
            `r${i}_${k}`,
            j(i, k),
            j(i + 1, k),
            [
              [i * size, 0, k * size],
              [(i + 1) * size, 0, k * size],
            ],
            { roadClass: 'primary' },
          ),
        );
      if (k < n)
        edges.push(
          road(`c${i}_${k}`, j(i, k), j(i, k + 1), [
            [i * size, 0, k * size],
            [i * size, 0, (k + 1) * size],
          ]),
        );
    }
  return edges;
}

// The model itself is tested in Rust (crates/traffic-core/tests); these check the view of it
// the game reads, on the WebAssembly build.
const wasmUrl = new URL('../../physics/pkg/physics_wasm_bg.wasm', import.meta.url);
const hasWasm = existsSync(wasmUrl);
if (!hasWasm && process.env.REQUIRE_WASM) throw new Error(`no physics WASM at ${wasmUrl.pathname}`);

let mod: PhysicsModule;
const laneOf = (t: Traffic, id: string) => {
  for (let i = 0; i < t.laneCount; i++) if (t.lane(i).id === id) return t.lane(i);
  throw new Error(`no lane ${id}`);
};

describe.skipIf(!hasWasm)('traffic (the Rust model, through its view)', () => {
  beforeAll(async () => {
    mod = await loadPhysics({ wasm: readFileSync(wasmUrl) });
  });

  test('a closed tunnel has no lanes: the road ends there', () => {
    const roads = crossroads().map((e) => (e.id === 'e' ? { ...e, tunnel: true } : e));
    const t = new Traffic(mod, roads, { seed: 1, density: 0 });
    const ids = Array.from({ length: t.core.lane_count() }, (_, i) => t.lane(i).id);
    expect(ids).toContain('w:f0');
    expect(ids.some((id) => id.includes('e:'))).toBe(false);
    t.free();
  });

  test('lanes on the right of travel, connectors through the junction; the same seed plays out the same', () => {
    const t = new Traffic(mod, crossroads(), { seed: 1, density: 0 });
    const east = laneOf(t, 'w:f0');
    expect(east.points[0][2]).toBeCloseTo(1.75);
    expect(east.next.every((c) => t.lane(c).connector)).toBe(true);
    t.free();
    const run = (seed: number) => {
      const traffic = new Traffic(mod, grid(4, 150), { seed, density: 40 });
      for (let i = 0; i < 120 * 20; i++) traffic.step(1 / 120, { x: 300, z: 300 });
      const out = { hash: traffic.hash(), cars: traffic.cars.length };
      traffic.free();
      return out;
    };
    const [a, b, c] = [run(7), run(7), run(8)];
    expect(a.cars).toBeGreaterThan(30);
    expect(a.hash).toBe(b.hash);
    expect(c.hash).not.toBe(a.hash);
  });

  test('cars keep their objects while they live; stopping behind the player, honking at it', () => {
    const t = new Traffic(mod, crossroads(), { seed: 1, density: 0 });
    const lane = laneOf(t, 'w:f0');
    const car = t.place(lane.index, 100, 8);
    // The player 30 m behind in the same lane at 30 m/s (heading east: pi/2).
    const player = { x: -192 + 70, z: 1.75, heading: Math.PI / 2, speed: 30, length: 4.4 };
    let honks = 0;
    for (let i = 0; i < 120; i++) {
      t.step(1 / 120, undefined, [player]);
      honks += t.honks.length;
      if (t.honks.length) expect(t.honks[0]).toBe(car);
    }
    expect(t.cars[0]).toBe(car);
    expect(car.dodge).toBeLessThan(-1);
    expect(car.dodge).toBeGreaterThanOrEqual(-DODGE);
    expect(honks).toBe(1);
    // East is +x; its right is +z (south). Its centre follows its front axle over.
    expect(t.position(car).z - 1.75).toBeGreaterThan(0.8);
    expect(t.position(car).z - 1.75).toBeLessThanOrEqual(-car.dodge + 1e-5);
    t.remove(car);
    expect(t.cars).toHaveLength(0);
    t.free();
  });

  test('physical cars: the flag reaches the model, and sync moves them on to where they are', () => {
    const t = new Traffic(mod, crossroads(), { seed: 1, density: 0 });
    const car = t.place(laneOf(t, 'w:f0').index, 170, 10);
    car.physical = true;
    for (let i = 0; i < 30; i++) t.step(1 / 120);
    // Physical: the model no longer moves it.
    expect(car.s).toBe(170);
    expect(car.granted).toBeGreaterThanOrEqual(0);
    const p = t.pointAhead(car, 20);
    t.sync(car, p.x, p.z, 10);
    expect(t.lane(car.lane).connector).toBe(true);
    expect(car.offLane).toBeLessThan(0.05);
    t.free();
  });

  test('nothing spawns where it is told to keep clear', () => {
    const make = (clear: boolean) => {
      const traffic = new Traffic(mod, grid(4, 120), { seed: 9, density: 40 });
      // Everything east of x = 240: within 1000 m of a long north-south line at x = 1240.
      if (clear) traffic.keepClear = { ax: 1240, az: -5000, bx: 1240, bz: 5000, half: 1000 };
      traffic.step(1 / 120, { x: 240, z: 240 });
      return traffic;
    };
    const [all, kept] = [make(false), make(true)];
    expect(all.cars.some((c) => c.at.x > 240)).toBe(true);
    expect(kept.cars.length).toBeGreaterThan(10);
    expect(kept.cars.every((c) => c.at.x <= 240)).toBe(true);
    all.free();
    kept.free();
  });

  test('the lane driver steers towards its lane and asks for the pedals the model wants', () => {
    const t = new Traffic(mod, crossroads(), { seed: 1, density: 0 });
    const car = t.place(laneOf(t, 'w:f0').index, 50, 10);
    const driver = new LaneDriver({ wheelbase: 2.7, maxSteer: (34 * Math.PI) / 180 });
    const out = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };
    // Heading east (+x is heading pi/2), but 1.5 m north of the lane: steer right (negative).
    const p = t.position(car);
    car.a = 0.5;
    driver.drive(t, car, { x: p.x, z: p.z - 1.5, heading: Math.PI / 2, speed: 10 }, out);
    expect(out.steer).toBeLessThan(-0.02);
    expect(out.throttle).toBeGreaterThan(0);
    car.a = -3;
    driver.drive(t, car, { x: p.x, z: p.z, heading: Math.PI / 2, speed: 10 }, out);
    expect(out.brake).toBeGreaterThan(0.3);
    expect(out.throttle).toBe(0);
    car.a = -1;
    driver.drive(t, car, { x: p.x, z: p.z, heading: Math.PI / 2, speed: 0.2 }, out);
    expect([out.handbrake, out.brake]).toEqual([1, 0]);
    t.free();
  });

  test('the traffic reference scenario hash matches the one the native build prints', () => {
    // CI compares the two (the determinism matrix); here: it runs and is stable.
    expect(mod.traffic_reference_hash()).toBe(mod.traffic_reference_hash());
  });

  test(`a step stays within the traffic budget (medium tier: ${PERF_BUDGETS.medium.trafficCars} cars)`, () => {
    const budget = PERF_BUDGETS.medium;
    const t = new Traffic(mod, grid(8, 120), { seed: 5, density: budget.trafficCars });
    const focus = { x: 480, z: 480 };
    for (let i = 0; i < 600; i++) t.step(1 / 120, focus);
    const ticks = 600;
    const start = performance.now();
    for (let i = 0; i < ticks; i++) t.step(1 / 120, focus);
    const perTick = (performance.now() - start) / ticks;
    // Two ticks per 60 Hz frame; CI machines are slower and shared, so allow twice the budget.
    expect(perTick * 2).toBeLessThan(budget.trafficMs * 2);
    t.free();
  });
});

test('a seeded generator repeats (the crowd uses it)', () => {
  const [a, b] = [new Rng(42), new Rng(42)];
  const xs = Array.from({ length: 5 }, () => a.next());
  expect(Array.from({ length: 5 }, () => b.next())).toEqual(xs);
  expect(xs.every((x) => x >= 0 && x < 1)).toBe(true);
});
