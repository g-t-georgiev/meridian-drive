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
    let threats = p.perceive([ped], [car], 1 / 120).get(5)!.threats;
    expect(threats.length).toBe(1);
    expect(threats[0].car).toBe(9);
    expect(threats[0].ttc).toBeCloseTo((40 - 1.6) / 10, 6);
    expect(threats[0].reacted).toBe(false);
    const steps = Math.ceil(reaction * 120) + 1;
    for (let k = 0; k < steps; k++) threats = p.perceive([ped], [car], 1 / 120).get(5)!.threats;
    expect(threats[0].reacted).toBe(true);
    expect(threats[0].scare).toBeGreaterThan(0);
    // Driving away: no collision.
    threats = p.perceive([ped], [{ ...car, heading: 0 }], 1 / 120).get(5)!.threats;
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
  test('a pedestrian gets out of the way of a car coming at it, the same way for the same seed, and walks on after', () => {
    // Each run: a car comes along the road at a pedestrian on the sidewalk, its path through it.
    const run = (seed: number, speed: number) => {
      const crowd = new Crowd(new SidewalkGraph(street()), { seed, density: 1, radius: 400 });
      crowd.perception = new Perception(mod, seed);
      crowd.step(1 / 120, { x: 0, z: 0 });
      const ped = crowd.peds[0];
      const at = crowd.position(ped);
      const start = { ...at };
      const states = new Set<string>();
      let lifted = 0;
      let leaned = 0;
      for (let k = 0; k < 120 * 6; k++) {
        const t = k / 120;
        // From 40 m west of it along its x, straight at it; gone once past.
        const x = at.x - 40 + speed * t;
        const car = { id: 3, x, z: at.z, heading: Math.PI / 2, speed: x < at.x + 10 ? speed : 0 };
        crowd.step(1 / 120, undefined, x < at.x + 10 ? [car] : []);
        states.add(ped.state);
        lifted = Math.max(lifted, ped.lift);
        leaned = Math.max(leaned, ped.lean);
      }
      const offPath = Math.hypot(crowd.position(ped).x - start.x, crowd.position(ped).z - start.z);
      const out = { states: [...states].sort().join(' '), lifted, leaned, offPath, hash: crowd.hash(), ped };
      crowd.perception.free();
      return out;
    };
    const evasions = ['freezing', 'stepping', 'sidestepping', 'running', 'jumping', 'diving'];
    const seen = new Set<string>();
    for (let seed = 1; seed <= 24; seed++) {
      const a = run(seed, 16);
      expect(a.hash).toBe(run(seed, 16).hash);
      const moves = evasions.filter((m) => a.states.includes(m));
      expect(moves.length, a.states).toBeGreaterThan(0);
      moves.forEach((m) => seen.add(m));
      if (a.states.includes('diving')) expect(a.states).toContain('down');
      if (a.states.includes('jumping') || a.states.includes('diving')) expect(a.lifted).toBeGreaterThan(0.1);
      // Done with it: walking again, upright, on the ground.
      expect(['walking', 'waiting']).toContain(a.ped.state);
      expect(a.ped.evasion).toBeUndefined();
      expect(a.ped.lean + a.ped.lift).toBe(0);
    }
    // Across pedestrians, more than one way of getting out of the way.
    expect(seen.size, [...seen].join(' ')).toBeGreaterThanOrEqual(3);
  });
  test('a car that reaches a pedestrian knocks it down: thrown, down, up, then on its way', () => {
    // A car coming fast along the sidewalk from close by, so there is no time to get away;
    // it stops `stopAfter` metres past the pedestrian.
    const run = (seed: number, speed: number, stopAfter: number) => {
      const crowd = new Crowd(new SidewalkGraph(street()), { seed, density: 1, radius: 400 });
      crowd.perception = new Perception(mod, seed);
      crowd.step(1 / 120, { x: 0, z: 0 });
      const ped = crowd.peds[0];
      const at = { ...crowd.position(ped) };
      const states: string[] = [];
      const hits: number[] = [];
      const said: string[] = [];
      let obstacle = false;
      let x = at.x - 7;
      for (let k = 0; k < 120 * 40; k++) {
        const moving = x < at.x + stopAfter;
        if (moving) x += (speed * 1) / 120;
        const car = { id: 3, x, z: at.z, heading: Math.PI / 2, speed: moving ? speed : 0 };
        crowd.step(1 / 120, undefined, [car]);
        if (states.at(-1) !== ped.state) states.push(ped.state);
        hits.push(...crowd.hits.map((h) => h.ped));
        for (const sh of crowd.shouts) if (sh.ped === ped.id) said.push(sh.kind);
        if (ped.state === 'down') obstacle ||= crowd.obstacles().length > 0;
      }
      const out = { states, hits, said, obstacle, ped, hash: crowd.hash() };
      crowd.perception.free();
      return out;
    };
    let knocked = 0;
    for (let seed = 1; seed <= 16; seed++) {
      const a = run(seed, 14, 30);
      expect(a.hash).toBe(run(seed, 14, 30).hash);
      if (!a.states.includes('knocked')) continue;
      knocked++;
      // One knock, reported once.
      expect(a.hits).toEqual([a.ped.id]);
      // Thrown, then down (an obstacle for traffic), then getting up and recovering calmly (the car
      // stopped 30 m on).
      const from = a.states.indexOf('knocked');
      expect(a.states.slice(from, from + 3)).toEqual(['knocked', 'down', 'getting-up']);
      expect(a.obstacle).toBe(true);
      expect(['shaking', 'rubbing', 'limping']).toContain(a.states[from + 3]);
      expect(a.ped.knock).toBeUndefined();
      expect(a.ped.lean).toBe(0);
      // A scream as it is hit (after any as it dived), a groan or sigh as it is up.
      expect(a.said.slice(-2)).toEqual(['scream', 'relieved']);
    }
    expect(knocked).toBeGreaterThan(4);
    // The car stopping right by it: it gets up fast and runs.
    let fled = 0;
    for (let seed = 1; seed <= 16; seed++) {
      const a = run(seed, 14, 4);
      const from = a.states.indexOf('getting-up');
      if (from >= 0) {
        expect(a.states[from + 1]).toBe('running');
        fled++;
      }
    }
    expect(fled).toBeGreaterThan(4);
    // A car creeping into it: a stagger, no fall.
    const slow = run(1, 2, 3);
    expect(slow.states).toContain('staggering');
    expect(slow.states).not.toContain('down');
  });
  test('bystanders: scatter while the car is about, then help, confront, watch or film once it stops', () => {
    // A crowd on the street; a car runs one of them down and stops 5 m on.
    const run = (seed: number) => {
      const crowd = new Crowd(new SidewalkGraph(street()), { seed, density: 24, radius: 120 });
      crowd.perception = new Perception(mod, seed);
      for (let k = 0; k < 60; k++) crowd.step(1 / 120, { x: 0, z: 0 });
      const victim = crowd.peds.reduce((a, b) =>
        Math.abs(crowd.position(a).x) < Math.abs(crowd.position(b).x) ? a : b,
      );
      const at = { ...crowd.position(victim) };
      const states = new Map<number, Set<string>>();
      let bangs = 0;
      let incidents = 0;
      const shouts = new Set<string>();
      let x = at.x - 7;
      for (let k = 0; k < 120 * 50; k++) {
        const moving = x < at.x + 5;
        if (moving) x += 14 / 120;
        crowd.step(1 / 120, { x: 0, z: 0 }, [{ id: 3, x, z: at.z, heading: Math.PI / 2, speed: moving ? 14 : 0 }]);
        bangs += crowd.bangs.length;
        for (const sh of crowd.shouts) shouts.add(sh.kind);
        incidents = Math.max(incidents, crowd.incidents.length);
        for (const p of crowd.peds) {
          if (p.id === victim.id) continue;
          const set = states.get(p.id) ?? new Set();
          set.add(p.state);
          states.set(p.id, set);
        }
      }
      const out = { states, bangs, incidents, shouts, hash: crowd.hash(), crowd };
      crowd.perception.free();
      return out;
    };
    const seen = new Set<string>();
    let bangs = 0;
    const said = new Set<string>();
    for (let seed = 1; seed <= 10; seed++) {
      const a = run(seed);
      expect(a.hash).toBe(run(seed).hash);
      if (!a.incidents) continue;
      for (const set of a.states.values()) for (const st of set) seen.add(st);
      bangs += a.bangs;
      for (const k of a.shouts) said.add(k);
      // All over by the end: nobody still has a part, and the incident is gone.
      expect(a.crowd.incidents.length).toBe(0);
      expect(a.crowd.peds.every((p) => !p.bystander)).toBe(true);
    }
    for (const st of ['running', 'watching', 'kneeling', 'confronting', 'banging']) expect([...seen], st).toContain(st);
    expect(bangs).toBeGreaterThan(0);
    // What they cry out (layer 5): screams on the knock, anger at the car, concern for the victim.
    for (const k of ['scream', 'startled', 'angry', 'concerned']) expect([...said], k).toContain(k);
  });
  test("staged, a pedestrian stands where it is put: frozen in a car's path it is knocked down; free, it gets out of the way", () => {
    let knocked = 0;
    let dodged = 0;
    for (let seed = 1; seed <= 8; seed++)
      for (const frozen of [4, 0]) {
        const crowd = new Crowd(new SidewalkGraph(street()), { seed, density: 4, radius: 400 });
        crowd.perception = new Perception(mod, seed);
        crowd.step(1 / 120, { x: 0, z: 0 });
        const ped = crowd.peds[0];
        // In the road, 30 m ahead of a car doing 14 m/s.
        crowd.stage(ped, 30, 4, frozen);
        const p = crowd.position(ped);
        expect([p.x, p.z]).toEqual([30, 4]);
        if (frozen) expect(ped.state).toBe('freezing');
        let x = 0;
        let hit = false;
        for (let k = 0; k < 120 * 4; k++) {
          x += 14 / 120;
          crowd.step(1 / 120, undefined, [{ id: 3, x, z: 4, heading: Math.PI / 2, speed: 14 }]);
          hit ||= crowd.hits.some((h) => h.ped === ped.id && h.outcome !== 'stagger');
        }
        if (frozen) knocked += hit ? 1 : 0;
        else dodged += hit ? 0 : 1;
        crowd.perception.free();
      }
    expect(knocked).toBe(8);
    expect(dodged).toBeGreaterThan(4);
  });

  test('pedestrians on a phone walk slower', () => {
    const crowd = new Crowd(new SidewalkGraph(street()), { seed: 3, density: 40, radius: 400 });
    crowd.perception = new Perception(mod, 3);
    crowd.step(1 / 120, { x: 0, z: 0 });
    const on = crowd.peds.filter((p) => p.phone);
    expect(on.length).toBeGreaterThan(2);
    expect(on.length).toBeLessThan(crowd.peds.length / 2);
    for (const p of crowd.peds) expect(p.phone).toBe(crowd.perception.traits(p.id).onPhone);
    // Over a second, each walks its pace, at 0.8 of it on a phone (on its links, before any turn).
    const before = new Map(crowd.peds.map((p) => [p.id, p.s]));
    for (let k = 0; k < 120; k++) crowd.step(1 / 120, { x: 0, z: 0 });
    for (const p of crowd.peds) {
      const moved = Math.abs(p.s - before.get(p.id)!);
      if (p.state !== 'walking' || moved < 0.5) continue;
      expect(moved).toBeCloseTo(p.pace * (p.phone ? 0.8 : 1), 1);
    }
    crowd.perception.free();
  });
});
