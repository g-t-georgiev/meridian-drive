import { describe, expect, test } from 'vite-plus/test';
import type { RoadEdgeInfo } from '@meridian/world-import/browser';
import { PERF_BUDGETS } from '@meridian/perf';
import { idmAccel, IDM } from '../src/idm.ts';
import { LaneGraph, type V3 } from '../src/lanes.ts';
import { LaneDriver } from '../src/driver.ts';
import { Rng } from '../src/rng.ts';
import { DODGE, Traffic, type TrafficCar } from '../src/traffic.ts';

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

const lanesOf = (g: LaneGraph, kind: 'road' | 'connector') => g.lanes.filter((l) => l.kind === kind);

describe('lane graph', () => {
  test('two lanes per two-way road, on the right; connectors through junctions, U-turns at dead ends', () => {
    const g = new LaneGraph(crossroads());
    expect(lanesOf(g, 'road')).toHaveLength(8);
    // 4 roads in at the crossroads, 3 ways on each; one U-turn at each dead end.
    expect(g.junctions.get('C')!.connectors).toHaveLength(12);
    for (const end of ['W', 'E', 'N', 'S']) expect(g.junctions.get(end)!.connectors).toHaveLength(1);
    // Eastbound on 'w' (forward, +x) drives on the right of travel: south of the centre (+z).
    const east = g.lanes.find((l) => l.id === 'w:f0')!;
    expect(east.pointAt(50).z).toBeCloseTo(1.75);
    expect(east.pointAt(50).dx).toBeCloseTo(1);
    const west = g.lanes.find((l) => l.id === 'w:b0')!;
    expect(west.pointAt(50).z).toBeCloseTo(-1.75);
    expect(west.pointAt(50).dx).toBeCloseTo(-1);
    // Lanes stop short of the junction; the connector joins them.
    expect(east.length).toBeCloseTo(200 - 16, 0);
    expect(east.next.every((c) => g.lanes[c].kind === 'connector')).toBe(true);
  });

  test('turns: left is positive; crossing paths conflict, so does merging into one lane', () => {
    const g = new LaneGraph(crossroads());
    const conn = (from: string, to: string) =>
      g.lanes.find((l) => l.kind === 'connector' && g.lanes[l.source].id === from && g.lanes[l.next[0]].id === to)!;
    const straightEast = conn('w:f0', 'e:f0');
    const straightWest = conn('e:b0', 'w:b0');
    // Eastbound (+x), turning to the north (-z) is a left turn.
    const leftFromWest = conn('w:f0', 'n:b0');
    const rightFromWest = conn('w:f0', 's:f0');
    expect(Math.abs(straightEast.turn)).toBeLessThan(0.05);
    expect(leftFromWest.turn).toBeCloseTo(Math.PI / 2, 1);
    expect(rightFromWest.turn).toBeCloseTo(-Math.PI / 2, 1);
    expect(g.conflicts(straightEast.index, straightWest.index)).toBe(false);
    expect(g.conflicts(leftFromWest.index, straightWest.index)).toBe(true);
    // Southbound turning right (to the west) merges into the westbound lane.
    const mergeWest = conn('n:f0', 'w:b0');
    expect(g.conflicts(mergeWest.index, straightWest.index)).toBe(true);
    // A turn is slower than the road.
    expect(Math.min(...leftFromWest.speeds)).toBeLessThan(Math.min(...straightEast.speeds));
  });

  test('a one-way road has lanes one way only, across its whole width', () => {
    const g = new LaneGraph([
      road(
        'o',
        'A',
        'B',
        [
          [0, 0, 0],
          [100, 0, 0],
        ],
        { lanesForward: 2, lanesBackward: 0 },
      ),
    ]);
    const roads = lanesOf(g, 'road');
    expect(roads.map((l) => l.id)).toEqual(['o:f0', 'o:f1']);
    expect(roads[0].pointAt(30).z).toBeCloseTo(-1.75);
    expect(roads[1].pointAt(30).z).toBeCloseTo(1.75);
  });
});

describe('car following (IDM)', () => {
  test('free road: speeds up to what it wants and holds it', () => {
    let v = 0;
    for (let t = 0; t < 120 * 60; t++) v += idmAccel(v, 14, Infinity, 0) / 120;
    expect(v).toBeGreaterThan(13.5);
    expect(v).toBeLessThanOrEqual(14);
    expect(idmAccel(0, 14, Infinity, 0)).toBeCloseTo(IDM.accel);
  });

  test('stops behind a standing car, keeping its gap', () => {
    let [v, gap] = [14, 120];
    for (let t = 0; t < 120 * 60; t++) {
      v = Math.max(0, v + idmAccel(v, 14, gap, v) / 120);
      gap -= v / 120;
    }
    expect(v).toBeLessThan(0.05);
    expect(gap).toBeGreaterThan(IDM.minGap * 0.9);
    expect(gap).toBeLessThan(IDM.minGap + 1);
  });
});

/** Runs traffic for `ticks` at 120 Hz around a focus, checking invariants each step. */
function run(t: Traffic, ticks: number, focus = { x: 0, z: 0 }, each?: (t: Traffic) => void): void {
  for (let i = 0; i < ticks; i++) {
    t.step(1 / 120, focus);
    each?.(t);
  }
}

/** No two cars in one lane overlap. */
function noOverlaps(t: Traffic): void {
  const byLane = new Map<number, TrafficCar[]>();
  for (const c of t.cars) byLane.set(c.lane, [...(byLane.get(c.lane) ?? []), c]);
  for (const list of byLane.values()) {
    list.sort((a, b) => a.s - b.s);
    for (let i = 1; i < list.length; i++) {
      const gap = list[i].s - list[i].length / 2 - (list[i - 1].s + list[i - 1].length / 2);
      if (gap < 0.5) throw new Error(`cars ${list[i - 1].id} and ${list[i].id} overlap: gap ${gap.toFixed(2)}`);
    }
  }
}

/** No two cars are on connectors of one junction that conflict. */
function noConflicts(t: Traffic): void {
  const on = t.cars.filter((c) => t.graph.lanes[c.lane].kind === 'connector');
  for (let i = 0; i < on.length; i++)
    for (let k = i + 1; k < on.length; k++)
      if (t.graph.conflicts(on[i].lane, on[k].lane))
        throw new Error(`cars ${on[i].id} and ${on[k].id} are on conflicting connectors`);
}

describe('traffic', () => {
  test('fills up around the focus, and the same seed plays out the same', () => {
    const g = new LaneGraph(grid(4, 150));
    const a = new Traffic(g, { seed: 7, density: 40 });
    const b = new Traffic(g, { seed: 7, density: 40 });
    const c = new Traffic(g, { seed: 8, density: 40 });
    const focus = { x: 300, z: 300 };
    run(a, 120 * 30, focus);
    run(b, 120 * 30, focus);
    run(c, 120 * 30, focus);
    expect(a.cars.length).toBeGreaterThan(30);
    expect(a.hash()).toBe(b.hash());
    expect(a.hash()).not.toBe(c.hash());
  });

  test('a grid at rush hour: no overlaps, no conflicting cars in a junction, and nothing gridlocks', () => {
    const g = new LaneGraph(grid(3, 120));
    const t = new Traffic(g, { seed: 3, density: 60, radius: 400 });
    const travelled = new Map<number, number>();
    let last = new Map<number, { lane: number; s: number }>();
    run(t, 120 * 90, { x: 180, z: 180 }, (tr) => {
      noOverlaps(tr);
      noConflicts(tr);
      const now = new Map(tr.cars.map((c) => [c.id, { lane: c.lane, s: c.s }]));
      for (const c of tr.cars) {
        const before = last.get(c.id);
        if (before && before.lane === c.lane) travelled.set(c.id, (travelled.get(c.id) ?? 0) + (c.s - before.s));
      }
      last = now;
    });
    // Everyone still there has kept moving: the average car covered real ground.
    const moved = [...travelled.values()];
    expect(moved.length).toBeGreaterThan(40);
    expect(moved.reduce((s, d) => s + d, 0) / moved.length).toBeGreaterThan(150);
    expect(t.cars.filter((c) => c.still > 30)).toHaveLength(0);
  });

  test('the minor road waits for the major one', () => {
    const g = new LaneGraph(crossroads());
    const t = new Traffic(g, { seed: 1, density: 0 });
    const lane = (id: string) => g.lanes.find((l) => l.id === id)!.index;
    // A car on the primary road eastbound and one on the residential road southbound, the
    // same distance from the crossroads; both want to go straight on.
    const major = t.place(lane('w:f0'), 150, 12);
    const minor = t.place(lane('n:f0'), 150, 12);
    major.path.splice(
      1,
      major.path.length,
      ...g.lanes[lane('w:f0')].next.filter((c) => g.lanes[g.lanes[c].next[0]].id === 'e:f0'),
    );
    minor.path.splice(
      1,
      minor.path.length,
      ...g.lanes[lane('n:f0')].next.filter((c) => g.lanes[g.lanes[c].next[0]].id === 's:f0'),
    );
    const entered = new Map<number, number>();
    run(t, 120 * 20, undefined, (tr) => {
      noConflicts(tr);
      for (const c of tr.cars)
        if (g.lanes[c.lane].kind === 'connector' && !entered.has(c.id)) entered.set(c.id, entered.size);
    });
    expect(entered.get(major.id)).toBe(0);
    expect(entered.get(minor.id)).toBe(1);
  });

  test('stops behind an obstacle in its lane (the player), and goes on when it moves', () => {
    const g = new LaneGraph(crossroads());
    const t = new Traffic(g, { seed: 1, density: 0 });
    const lane = g.lanes.find((l) => l.id === 'w:f0')!;
    const car = t.place(lane.index, 20, 13);
    const p = lane.pointAt(120);
    const player = { x: p.x, z: p.z, heading: Math.PI / 2, speed: 0, length: 4.4 };
    for (let i = 0; i < 120 * 20; i++) t.step(1 / 120, undefined, [player]);
    expect(car.v).toBeLessThan(0.1);
    const gap = 120 - player.length / 2 - (car.s + car.length / 2);
    expect(gap).toBeGreaterThan(1.5);
    expect(gap).toBeLessThan(4);
    for (let i = 0; i < 120 * 3; i++) t.step(1 / 120);
    expect(car.v).toBeGreaterThan(2);
  });

  test('moves over and sounds its horn for a car closing in fast from behind, then moves back', () => {
    const g = new LaneGraph(crossroads());
    const t = new Traffic(g, { seed: 1, density: 0 });
    const lane = g.lanes.find((l) => l.id === 'w:f0')!;
    const car = t.place(lane.index, 100, 8);
    // The player 30 m behind in the same lane at 30 m/s (heading east: pi/2).
    const behind = lane.pointAt(70);
    const player = { x: behind.x, z: behind.z, heading: Math.PI / 2, speed: 30, length: 4.4 };
    let honks = 0;
    for (let i = 0; i < 120; i++) {
      t.step(1 / 120, undefined, [player]);
      honks += t.honks.length;
    }
    // Dead behind: to the right (negative), by up to DODGE, one horn in that second.
    expect(car.dodge).toBeLessThan(-1);
    expect(car.dodge).toBeGreaterThanOrEqual(-DODGE);
    expect(honks).toBe(1);
    const lanePoint = lane.pointAt(car.s);
    const moved = t.position(car, { x: 0, y: 0, z: 0, dx: 0, dz: 1, grade: 0 });
    // East is +x; its right is +z (south).
    expect(moved.z - lanePoint.z).toBeCloseTo(-car.dodge, 5);
    for (let i = 0; i < 120 * 3; i++) t.step(1 / 120);
    expect(car.dodge).toBe(0);
  });

  test('a slow car beside it is no threat; nothing spawns where it is told to keep clear', () => {
    const g = new LaneGraph(crossroads());
    const t = new Traffic(g, { seed: 1, density: 0 });
    const lane = g.lanes.find((l) => l.id === 'w:f0')!;
    const car = t.place(lane.index, 100, 8);
    const beside = lane.pointAt(95);
    for (let i = 0; i < 120; i++)
      t.step(1 / 120, undefined, [{ x: beside.x, z: beside.z, heading: Math.PI / 2, speed: 9, length: 4.4 }]);
    expect(car.dodge).toBe(0);
    expect(t.honks.length).toBe(0);

    const make = (clear?: (x: number, z: number) => boolean) => {
      const traffic = new Traffic(new LaneGraph(grid(4, 120)), { seed: 9, density: 40 });
      traffic.keepClear = clear;
      // The first step fills the area: every car is where it appeared.
      traffic.step(1 / 120, { x: 240, z: 240 });
      return traffic;
    };
    const east = (x: number) => x > 240;
    const all = make();
    expect(all.cars.some((c) => east(all.position(c).x))).toBe(true);
    const kept = make((x) => east(x));
    expect(kept.cars.length).toBeGreaterThan(10);
    expect(kept.cars.every((c) => !east(kept.position(c).x))).toBe(true);
  });

  test('a seeded generator repeats', () => {
    const [a, b] = [new Rng(42), new Rng(42)];
    const xs = Array.from({ length: 5 }, () => a.next());
    expect(Array.from({ length: 5 }, () => b.next())).toEqual(xs);
    expect(xs.every((x) => x >= 0 && x < 1)).toBe(true);
  });

  test('the lane driver steers towards its lane and asks for the pedals the model wants', () => {
    const g = new LaneGraph(crossroads());
    const t = new Traffic(g, { seed: 1, density: 0 });
    const lane = g.lanes.find((l) => l.id === 'w:f0')!;
    const car = t.place(lane.index, 50, 10);
    const driver = new LaneDriver({ wheelbase: 2.7, maxSteer: (34 * Math.PI) / 180 });
    const out = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };
    // Heading east (+x is heading pi/2), but 1.5 m north of the lane: steer right (negative).
    const p = lane.pointAt(50);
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
  });

  test(`a step stays within the traffic budget (medium tier: ${PERF_BUDGETS.medium.trafficCars} cars)`, () => {
    const g = new LaneGraph(grid(8, 120));
    const budget = PERF_BUDGETS.medium;
    const t = new Traffic(g, { seed: 5, density: budget.trafficCars });
    const focus = { x: 480, z: 480 };
    run(t, 600, focus);
    const ticks = 600;
    const start = performance.now();
    run(t, ticks, focus);
    const perTick = (performance.now() - start) / ticks;
    // Two ticks per 60 Hz frame; CI machines are slower and shared, so allow twice the budget.
    expect(perTick * 2).toBeLessThan(budget.trafficMs * 2);
  });
});
