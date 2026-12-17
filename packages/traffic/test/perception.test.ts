import { beforeAll, describe, expect, test } from 'vite-plus/test';
import type { RoadEdgeInfo } from '@meridian/world-import/browser';
import { existsSync, readFileSync } from 'node:fs';
import { loadPhysics, type PhysicsModule } from '@meridian/physics';
import { Crowd } from '../src/crowd.ts';
import { Perception } from '../src/perception.ts';
import { SidewalkGraph } from '../src/sidewalks.ts';

// The perception itself is tested in Rust (crates/traffic-core/src/perception.rs); these
// check the view of it and the crowd's use of it, on the WebAssembly build.
const wasmUrl = new URL('../../physics/pkg/physics_wasm_bg.wasm', import.meta.url);
const hasWasm = existsSync(wasmUrl);
if (!hasWasm && process.env.REQUIRE_WASM) throw new Error(`no physics WASM at ${wasmUrl.pathname}`);
let mod: PhysicsModule;

type Edge = Omit<RoadEdgeInfo, 'stations'>;
const street = (): Edge[] => [
  {
    id: 'a',
    roadClass: 'residential',
    lanesForward: 1,
    lanesBackward: 1,
    laneWidth: 3.5,
    bridge: false,
    tunnel: false,
    layer: 0,
    from: 'A',
    to: 'B',
    points: [
      [-200, 0, 0],
      [200, 0, 0],
    ],
  },
];

describe.skipIf(!hasWasm)('pedestrian perception (the Rust model, through its view)', () => {
  beforeAll(async () => {
    mod = await loadPhysics({ wasm: readFileSync(wasmUrl) });
  });

  test('traits are seeded per pedestrian and in range', () => {
    const a = new Perception(mod, 3);
    const b = new Perception(mod, 3);
    expect(a.traits(17)).toEqual(b.traits(17));
    expect(a.traits(17)).not.toEqual(a.traits(18));
    for (let id = 0; id < 200; id++) {
      const t = a.traits(id);
      expect(t.reaction).toBeGreaterThanOrEqual(0.2);
      expect(t.reaction).toBeLessThanOrEqual(1.2);
    }
    a.free();
    b.free();
  });

  test('a car coming straight at a pedestrian: seen, a time to collision, reacted after its reaction time', () => {
    const p = new Perception(mod, 1);
    const reaction = p.traits(5).reaction;
    // Facing the car, 40 m off, coming at 10 m/s.
    const ped = { id: 5, x: 0, z: 0, facing: 0 };
    const car = { id: 9, x: 0, z: 40, heading: Math.PI, speed: 10 };
    let threats = p.perceive([ped], [car], 1 / 120).get(5)!;
    expect(threats.length).toBe(1);
    expect(threats[0].car).toBe(9);
    expect(threats[0].ttc).toBeCloseTo((40 - 1.6) / 10, 6);
    expect(threats[0].reacted).toBe(false);
    const steps = Math.ceil(reaction * 120) + 1;
    for (let k = 0; k < steps; k++) threats = p.perceive([ped], [car], 1 / 120).get(5)!;
    expect(threats[0].reacted).toBe(true);
    expect(threats[0].scare).toBeGreaterThan(0);
    // Driving away: no collision.
    threats = p.perceive([ped], [{ ...car, heading: 0 }], 1 / 120).get(5)!;
    expect(threats[0].ttc).toBe(Infinity);
    expect(threats[0].scare).toBe(0);
    p.free();
  });

  test('the crowd gives the pedestrians near a moving car their threats, and none far away', () => {
    const crowd = new Crowd(new SidewalkGraph(street()), { seed: 2, density: 20, radius: 200 });
    crowd.perception = new Perception(mod, 2);
    crowd.step(1 / 120, { x: 0, z: 0 });
    const near = crowd.peds.find((p) => Math.abs(crowd.position(p).x) < 30)!;
    const at = crowd.position(near);
    // A car on the road coming along it towards the pedestrian, honking (heard either way).
    const car = { id: 4, x: at.x - 25, z: 0, heading: Math.PI / 2, speed: 14, horn: true };
    for (let k = 0; k < 10; k++) crowd.step(1 / 120, undefined, [car]);
    expect(near.threats.map((t) => t.car)).toContain(4);
    expect(crowd.peds.filter((p) => Math.abs(crowd.position(p).x - car.x) > 70).every((p) => !p.threats.length)).toBe(
      true,
    );
    // Parked and silent: nobody perceives it any more.
    for (let k = 0; k < 400; k++) crowd.step(1 / 120, undefined, [{ ...car, speed: 0, horn: false }]);
    expect(crowd.peds.every((p) => !p.threats.length)).toBe(true);
    crowd.perception.free();
  });
});
