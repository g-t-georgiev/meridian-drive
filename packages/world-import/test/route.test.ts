import { describe, expect, test } from 'vite-plus/test';
import { RoadNetwork, type RoadEdgeInfo } from '../src/clearance.ts';
import { crossesGate, migrateCourse, parseCourse } from '../src/course.ts';
import {
  autoGates,
  chainDirections,
  chainEnd,
  extendRoute,
  remapRoute,
  RoutePath,
  shortestRoute,
} from '../src/route.ts';
import { splitPieces } from '../src/overlay.ts';

type Edge = Omit<RoadEdgeInfo, 'stations'>;
type P2 = [number, number];

/** A straight road from a to b, with a point every 25 m. */
const road = (id: string, from: string, to: string, a: P2, b: P2): Edge => {
  const n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 25));
  return {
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
    points: Array.from({ length: n + 1 }, (_, k) => [
      a[0] + ((b[0] - a[0]) * k) / n,
      0,
      a[1] + ((b[1] - a[1]) * k) / n,
    ]),
  };
};

/** A 3×3 grid of junctions 200 m apart: n{i}{j} at (200i, 200j); h runs +x, v runs +z. */
function grid(): RoadNetwork {
  const edges: Edge[] = [];
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++) {
      if (i < 2)
        edges.push(road(`h${i}${j}`, `n${i}${j}`, `n${i + 1}${j}`, [200 * i, 200 * j], [200 * (i + 1), 200 * j]));
      if (j < 2)
        edges.push(road(`v${i}${j}`, `n${i}${j}`, `n${i}${j + 1}`, [200 * i, 200 * j], [200 * i, 200 * (j + 1)]));
    }
  return new RoadNetwork(edges);
}

describe('route chains', () => {
  test('each road is driven the way it joins the next', () => {
    const roads = grid();
    // n20 -> n10 -> n00: both roads backwards.
    expect(chainDirections(roads, ['h10', 'h00'])).toEqual([false, false]);
    // n00 -> n10 -> n11.
    expect(chainDirections(roads, ['h00', 'v10'])).toEqual([true, true]);
    expect(chainEnd(roads, ['h00', 'v10'])).toBe('n11');
  });

  test('the shortest way to a road, and a route extended by it', () => {
    const roads = grid();
    const way = shortestRoute(roads, 'n00', 'h12')!;
    // 600 m to n12 (three roads), then the road itself.
    expect(way[way.length - 1]).toBe('h12');
    expect(way.length).toBe(4);
    const route = extendRoute(roads, ['h00'], 'v21');
    expect(route[0]).toBe('h00');
    expect(route[route.length - 1]).toBe('v21');
    // A chain: every road joins the one before.
    const dirs = chainDirections(roads, route);
    for (let k = 1; k < route.length; k++) {
      const [a, b] = [roads.edge(route[k - 1])!, roads.edge(route[k])!];
      expect(dirs[k] ? b.from : b.to).toBe(dirs[k - 1] ? a.to : a.from);
    }
    // A road not in the network leaves the route as it was.
    expect(extendRoute(roads, ['h00'], 'nope')).toEqual(['h00']);
  });

  test('a route path: length, projection, direction, loops', () => {
    const roads = grid();
    const path = new RoutePath(roads, ['h00', 'v10']);
    expect(path.length).toBeCloseTo(400, 3);
    const p = path.project(210, 100);
    expect(p.s).toBeCloseTo(300, 1);
    expect(p.distance).toBeCloseTo(10, 3);
    expect(p.dir[1]).toBeCloseTo(1, 5);
    expect(p.halfWidth).toBeCloseTo(3.5, 5);
    expect(path.closed).toBe(false);
    const loop = new RoutePath(roads, ['h00', 'v10', 'h01', 'v00']);
    expect(loop.closed).toBe(true);
    expect(loop.length).toBeCloseTo(800, 3);
    expect(new RoutePath(roads, ['h00', 'gone']).missing).toEqual(['gone']);
  });
});

describe('auto gates', () => {
  test('a checkpoint past a junction where the route turns off, the finish at the end', () => {
    const roads = grid();
    const c = autoGates(roads, ['h00', 'v10']);
    expect(c.kind).toBe('sprint');
    expect(c.start.at[0]).toBeLessThan(10);
    expect(c.start.yaw).toBeCloseTo(Math.PI / 2, 3);
    // Past the turn at n10 (200, 0), on the road going +z.
    const turn = c.gates.find((g) => Math.abs(g.at[0] - 200) < 1 && g.at[1] > 5 && g.at[1] < 40);
    expect(turn).toBeDefined();
    expect(turn!.kind).toBeUndefined();
    expect(turn!.heading).toBeCloseTo(0, 3);
    const finish = c.gates[c.gates.length - 1];
    expect(finish.at[1]).toBeGreaterThan(190);
    expect(finish.kind).toBeUndefined();
    // Every gate spans the road with room to spare.
    for (const g of c.gates) expect(g.width).toBeGreaterThanOrEqual(7 + 6);
    // The course it makes is valid.
    parseCourse({ schemaVersion: 2, id: 'auto', name: 'Auto', world: 'test', laps: 1, route: ['h00', 'v10'], ...c });
  });

  test('no long gaps: sectors on straights', () => {
    const roads = grid();
    const c = autoGates(roads, ['h00', 'h10'], { every: 150 });
    const xs = [c.start.at[0], ...c.gates.map((g) => g.at[0])];
    for (let k = 1; k < xs.length; k++) expect(xs[k] - xs[k - 1]).toBeLessThanOrEqual(150 + 1);
    expect(c.gates.slice(0, -1).every((g) => g.kind === 'sector')).toBe(true);
  });

  test('a stretch that could be cut gets a checkpoint inside it', () => {
    // A hairpin: out 300 m, across 120 m, back 300 m. Its ends are 120 m apart.
    const roads = new RoadNetwork([
      road('a', 'A', 'B', [0, 0], [300, 0]),
      road('b', 'B', 'C', [300, 0], [300, 120]),
      road('c', 'C', 'D', [300, 120], [0, 120]),
    ]);
    const c = autoGates(roads, ['a', 'b', 'c'], { every: 5000 });
    const inside = c.gates.slice(0, -1).filter((g) => g.kind === undefined && g.at[0] > 100);
    expect(inside.length).toBeGreaterThan(0);
  });

  test('a loop is a circuit whose first gate is the start line', () => {
    const roads = grid();
    const c = autoGates(roads, ['h00', 'v10', 'h01', 'v00'], { every: 250 });
    expect(c.kind).toBe('circuit');
    expect(Math.hypot(c.gates[0].at[0] - c.start.at[0], c.gates[0].at[1] - c.start.at[1])).toBeLessThan(15);
    expect(c.gates[0].kind).toBeUndefined();
  });
});

describe('course schema 2', () => {
  const v1 = {
    schemaVersion: 1,
    id: 'old',
    name: 'Old',
    world: 'test',
    kind: 'sprint',
    laps: 1,
    start: { at: [0, 0], yaw: 0 },
    gates: [{ at: [0, 100], heading: 0, width: 20 }],
  };

  test('version 1 files migrate: their gates are checkpoints', () => {
    expect((migrateCourse(v1) as { schemaVersion: number }).schemaVersion).toBe(2);
    const c = parseCourse(v1);
    expect(c.schemaVersion).toBe(2);
    expect(c.gates[0].kind).toBeUndefined();
  });

  test('gate kinds are checked', () => {
    const at = { at: [0, 50], heading: 0, width: 6 };
    const course = (gates: unknown[], extra = {}) => ({ ...v1, schemaVersion: 2, gates, ...extra });
    const finish = { at: [0, 100], heading: 0, width: 20 };
    expect(() => parseCourse(course([{ ...at, kind: 'hoop' }, finish]))).toThrow(/kind must be/);
    expect(() => parseCourse(course([{ ...at, kind: 'bonus' }, finish]))).toThrow(/bonus seconds/);
    expect(() => parseCourse(course([{ ...at, kind: 'slalom' }, finish]))).toThrow(/side/);
    expect(() => parseCourse(course([{ ...finish, kind: 'sector' }]))).toThrow(/finish gate/);
    expect(() => parseCourse(course([finish], { countdown: -1 }))).toThrow(/countdown/);
    expect(() => parseCourse(course([finish], { route: [1] }))).toThrow(/route/);
    const ok = parseCourse(
      course(
        [{ ...at, kind: 'bonus', bonus: 5 }, { ...at, kind: 'slalom', side: 'left' }, { ...at, kind: 'pair' }, finish],
        { countdown: 30, route: ['a'], offRoute: { seconds: 3, metres: 20 } },
      ),
    );
    expect(ok.gates.map((g) => g.kind)).toEqual(['bonus', 'slalom', 'pair', undefined]);
  });

  test('a slalom gate counts only on its side of the pole', () => {
    const left = { at: [0, 10] as P2, heading: 0, width: 6, kind: 'slalom' as const, side: 'left' as const };
    // Heading +z, the driver's left is +x.
    expect(crossesGate(left, [3, 9], [3, 11])).toBe(true);
    expect(crossesGate(left, [-3, 9], [-3, 11])).toBe(false);
    expect(crossesGate(left, [7, 9], [7, 11])).toBe(false);
    const right = { ...left, side: 'right' as const };
    expect(crossesGate(right, [-3, 9], [-3, 11])).toBe(true);
    expect(crossesGate(right, [3, 9], [3, 11])).toBe(false);
  });
});

describe('routes over split roads', () => {
  /** The grid with h10 (n10 -> n20) split at x = 300, and its second half split again at x = 350. */
  function splitGrid(): { roads: RoadNetwork; pieces: Map<string, [string, string]> } {
    const pieces = splitPieces([
      { op: 'splitRoad', id: 's1', target: 'h10', at: [300, 0] },
      { op: 'addJunction', id: 'j1', pos: [350, 0], on: ['x:s1:b'] },
    ]);
    const edges = [...grid().all()]
      .filter((e) => e.id !== 'h10')
      .map((e) => {
        const copy: Partial<RoadEdgeInfo> = { ...e };
        delete copy.stations;
        return copy as Edge;
      });
    edges.push(
      road('x:s1:a', 'n10', 'x:s1', [200, 0], [300, 0]),
      road('x:j1:0:a', 'x:s1', 'x:j1', [300, 0], [350, 0]),
      road('x:j1:0:b', 'x:j1', 'n20', [350, 0], [400, 0]),
    );
    return { roads: new RoadNetwork(edges), pieces };
  }
  const joined = (roads: RoadNetwork, route: string[]) => {
    const path = new RoutePath(roads, route);
    expect(path.missing).toEqual([]);
    // No jumps: consecutive points are close (the pieces join end to end).
    for (let k = 1; k < path.points.length; k++)
      expect(
        Math.hypot(path.points[k][0] - path.points[k - 1][0], path.points[k][1] - path.points[k - 1][1]),
      ).toBeLessThan(30);
    return path;
  };

  test('a split road becomes its pieces, in driving order, either way, and split again', () => {
    const { roads, pieces } = splitGrid();
    const forward = remapRoute(roads, ['h00', 'h10', 'v20'], pieces);
    expect(forward).toEqual(['h00', 'x:s1:a', 'x:j1:0:a', 'x:j1:0:b', 'v20']);
    expect(joined(roads, forward).length).toBeCloseTo(600, 0);
    // n21 -> n20, then west along the split road, then on west.
    const back = remapRoute(roads, ['v20', 'h10', 'h00'], pieces);
    expect(back).toEqual(['v20', 'x:j1:0:b', 'x:j1:0:a', 'x:s1:a', 'h00']);
    joined(roads, back);
    // First on the route: its way is read from the road after it.
    expect(remapRoute(roads, ['h10', 'v20'], pieces)).toEqual(['x:s1:a', 'x:j1:0:a', 'x:j1:0:b', 'v20']);
    expect(remapRoute(roads, ['h10', 'h00'], pieces)).toEqual(['x:j1:0:b', 'x:j1:0:a', 'x:s1:a', 'h00']);
  });

  test('a route of the split road alone goes the way its start says; an untouched route is unchanged', () => {
    const { roads, pieces } = splitGrid();
    expect(remapRoute(roads, ['h10'], pieces, [395, 0])).toEqual(['x:j1:0:b', 'x:j1:0:a', 'x:s1:a']);
    expect(remapRoute(roads, ['h10'], pieces, [205, 0])).toEqual(['x:s1:a', 'x:j1:0:a', 'x:j1:0:b']);
    expect(remapRoute(roads, ['h00', 'v10'], pieces)).toEqual(['h00', 'v10']);
    // A road neither here nor split stays, so the course still shows what's missing.
    expect(remapRoute(roads, ['h00', 'gone'], pieces)).toEqual(['h00', 'gone']);
  });
});
