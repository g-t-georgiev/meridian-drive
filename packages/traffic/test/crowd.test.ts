import { describe, expect, test } from 'vite-plus/test';
import type { RoadEdgeInfo } from '@meridian/world-import/browser';
import { Crowd, SIGNAL_CYCLE } from '../src/crowd.ts';
import type { V3 } from '../src/traffic.ts';
import { SIDEWALK, SidewalkGraph } from '../src/sidewalks.ts';

type Edge = Omit<RoadEdgeInfo, 'stations'>;
const road = (id: string, from: string, to: string, points: V3[], roadClass = 'residential'): Edge => ({
  id,
  roadClass,
  lanesForward: 1,
  lanesBackward: 1,
  laneWidth: 3.5,
  bridge: false,
  tunnel: false,
  layer: 0,
  from,
  to,
  points,
});

/** A crossroads at the origin: a primary road east-west, a residential one north-south. */
const crossroads = (): Edge[] => [
  road(
    'w',
    'W',
    'C',
    [
      [-200, 0, 0],
      [0, 0, 0],
    ],
    'primary',
  ),
  road(
    'e',
    'C',
    'E',
    [
      [0, 0, 0],
      [200, 0, 0],
    ],
    'primary',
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

describe('sidewalks', () => {
  test('two sidewalks per street, corners round each junction, crossings with signals at a main crossroads', () => {
    const g = new SidewalkGraph(crossroads());
    const kinds = (k: string) => g.links.filter((l) => l.kind === k);
    expect(kinds('walk').length).toBe(8);
    // Four corners at the crossroads; the dead ends have crossings, not corners.
    expect(kinds('corner').length).toBe(4);
    // Four at the crossroads (signalled: a primary road), one at each of the four dead ends.
    const crossings = kinds('crossing');
    expect(crossings.length).toBe(8);
    expect(crossings.filter((c) => c.junction === 'C').every((c) => c.signal)).toBe(true);
    expect(crossings.filter((c) => c.junction !== 'C').some((c) => c.signal)).toBe(false);
    // Opposite legs share a phase.
    const phase = (r: string) => crossings.find((c) => c.junction === 'C' && c.road === r)!.phase;
    expect(phase('w')).toBe(phase('e'));
    expect(phase('n')).toBe(phase('s'));
    expect(phase('n')).not.toBe(phase('e'));
    // Sidewalks stand beside the road: half its width (two 3.5 m lanes), then SIDEWALK.
    const east = kinds('walk').filter(
      (l) => Math.min(...l.points.map((p) => p[0])) > 4 && Math.max(...l.points.map((p) => p[0])) > 100,
    );
    expect(east.map((l) => Math.abs(l.points[0][2])).sort((a, b) => a - b)).toEqual([3.5 + SIDEWALK, 3.5 + SIDEWALK]);
    // Every node is joined to something else: the graph has no loose ends.
    expect(g.nodes.every((n) => n.links.length >= 2)).toBe(true);
    // A corner joins sidewalks of two different roads on the same quadrant.
    for (const c of kinds('corner')) {
      const [a, b] = [c.points[0], c.points[c.points.length - 1]];
      expect(Math.sign(a[0] + b[0]) !== 0 && Math.sign(a[2] + b[2]) !== 0).toBe(true);
      expect(Math.hypot(a[0] - b[0], a[2] - b[2])).toBeLessThan(10);
    }
  });

  test('no sidewalks on a motorway or in a tunnel', () => {
    const g = new SidewalkGraph([
      road(
        'm',
        'A',
        'B',
        [
          [0, 0, 0],
          [300, 0, 0],
        ],
        'motorway',
      ),
      {
        ...road('t', 'B', 'C', [
          [300, 0, 0],
          [600, 0, 0],
        ]),
        tunnel: true,
      },
    ]);
    expect(g.links.length).toBe(0);
  });
});

describe('pedestrians', () => {
  test('fill up around the focus, walk, and the same seed plays out the same', () => {
    const run = () => {
      const crowd = new Crowd(new SidewalkGraph(crossroads()), { seed: 5, density: 30 });
      for (let i = 0; i < 120 * 20; i++) crowd.step(1 / 120, { x: 0, z: 0 });
      return crowd;
    };
    const a = run();
    expect(a.peds.length).toBe(30);
    expect(a.hash()).toBe(run().hash());
    // Some walked across a crossing in 20 s.
    expect(a.peds.some((p) => p.came >= 0)).toBe(true);
  });

  test('waits at a crossing for a car on its way, steps onto it once the car has passed', () => {
    const g = new SidewalkGraph(crossroads());
    const crowd = new Crowd(g, { seed: 1, density: 0 });
    // A crossing over the north road (not signalled: at the dead end N).
    const crossing = g.links.find((l) => l.kind === 'crossing' && l.junction === 'N')!;
    const mid = crossing.pointAt(crossing.length / 2);
    const car = { x: mid.x, z: mid.z - 30, heading: 0, speed: 12 };
    expect((crowd as unknown as { clear_(l: number, v: unknown[]): boolean }).clear_(crossing.index, [car])).toBe(
      false,
    );
    expect(
      (crowd as unknown as { clear_(l: number, v: unknown[]): boolean }).clear_(crossing.index, [
        { ...car, z: mid.z + 30 },
      ]),
    ).toBe(true);
  });

  test('a signalled crossing shows walk for half of each cycle, its phase', () => {
    const g = new SidewalkGraph(crossroads());
    const crowd = new Crowd(g, { seed: 1, density: 0 });
    const c = g.links.find((l) => l.kind === 'crossing' && l.signal && l.phase === 0)!;
    const seen: boolean[] = [];
    for (let t = 0; t < SIGNAL_CYCLE; t += 5) {
      seen.push(crowd.walkSignal(c.index));
      for (let i = 0; i < 5 * 10; i++) crowd.step(1 / 10);
    }
    expect(seen.filter(Boolean).length).toBe(seen.length / 2);
  });

  test('steps back from a car coming at it, runs from a fast one, and stands in the road for traffic on a crossing', () => {
    const g = new SidewalkGraph(crossroads());
    const crowd = new Crowd(g, { seed: 1, density: 1 });
    crowd.step(1 / 120, { x: 0, z: 0 });
    const ped = crowd.peds[0];
    const p = crowd.position(ped, { x: 0, y: 0, z: 0, dx: 0, dz: 1 });
    // A car 8 m away heading straight at it.
    const slow = { x: p.x - 8, z: p.z, heading: Math.PI / 2, speed: 6 };
    crowd.step(1 / 120, undefined, [slow]);
    expect(ped.state).toBe('stepping');
    for (let i = 0; i < 60; i++) crowd.step(1 / 120, undefined, [slow]);
    expect(Math.hypot(ped.ox, ped.oz)).toBeGreaterThan(1);
    const fast = { ...slow, x: crowd.position(ped).x - 10, speed: 20 };
    crowd.step(1 / 120, undefined, [fast]);
    expect(ped.state).toBe('running');
    // Calm again after the fright, and back on its path.
    for (let i = 0; i < 120 * 5; i++) crowd.step(1 / 120);
    expect(['walking', 'waiting']).toContain(ped.state);
    expect(Math.hypot(ped.ox, ped.oz)).toBeLessThan(0.1);
    // On a crossing it is an obstacle.
    const crossing = g.links.find((l) => l.kind === 'crossing')!;
    Object.assign(ped, { link: crossing.index, s: crossing.length / 2, state: 'walking' });
    expect(crowd.obstacles().length).toBe(1);
  });
});
