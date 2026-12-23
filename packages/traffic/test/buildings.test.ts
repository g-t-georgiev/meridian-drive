import { describe, expect, test } from 'vite-plus/test';
import { Buildings, type Outline } from '../src/buildings.ts';
import { Crowd, type Pedestrian, type Vehicle } from '../src/crowd.ts';
import { SidewalkGraph } from '../src/sidewalks.ts';

const square = (x0: number, z0: number, x1: number, z1: number): Outline => [
  [x0, z0],
  [x1, z0],
  [x1, z1],
  [x0, z1],
];

/** One street along x; its sidewalks run at z = ±5.5. */
const street = () =>
  new SidewalkGraph([
    {
      id: 'r',
      roadClass: 'residential',
      lanesForward: 1,
      lanesBackward: 1,
      laneWidth: 3.5,
      bridge: false,
      tunnel: false,
      layer: 0,
      from: 'a',
      to: 'b',
      points: [
        [-100, 0, 0],
        [100, 0, 0],
      ],
    },
  ]);

/** A crowd with one walker, on the z = +5.5 sidewalk at `x`, going +x. */
function walker(x: number): { crowd: Crowd; ped: Pedestrian; at: () => { x: number; z: number } } {
  const crowd = new Crowd(street(), { seed: 1, density: 1 });
  while (!crowd.peds.length) crowd.step(1 / 60, { x: 0, z: 0 });
  const [ped] = crowd.peds;
  const link = crowd.graph.links.find((l) => l.kind === 'walk' && l.points[0][2] > 0)!;
  const along = link.points[1][0] > link.points[0][0];
  Object.assign(ped, { link: link.index, dir: along ? 1 : -1, s: Math.abs(x - link.points[0][0]), ox: 0, oz: 0 });
  return { crowd, ped, at: () => ({ ...crowd.position(ped) }) };
}

describe('buildings', () => {
  test('a move stops at a wall, or slides along it', () => {
    const b = new Buildings();
    b.add('t', [square(0, 0, 10, 10)]);
    expect(b.inside(5, 5)).toBe(true);
    expect(b.inside(-1, 5)).toBe(false);
    expect(b.slide(-5, 5, 1, 0)).toEqual({ dx: 1, dz: 0 });
    const head = b.slide(-0.5, 5, 1, 0);
    expect(Math.hypot(head.dx, head.dz)).toBeCloseTo(0);
    const slant = b.slide(-0.5, 5, 0.4, 0.4);
    expect(slant.dx).toBeCloseTo(0);
    expect(slant.dz).toBeCloseTo(0.4);
    b.remove('t');
    expect(b.inside(5, 5)).toBe(false);
  });

  test('a walker turns back where its sidewalk runs into a building', () => {
    const { crowd, ped, at } = walker(0);
    crowd.buildings.add('t', [square(10, 0, 20, 20)]);
    let most = -Infinity;
    for (let k = 0; k < 60 * 15; k++) {
      crowd.step(1 / 60, { x: 0, z: 0 });
      most = Math.max(most, at().x);
      expect(crowd.buildings.inside(at().x, at().z)).toBe(false);
    }
    expect(crowd.peds).toContain(ped);
    expect(most).toBeGreaterThan(9);
    expect(at().x).toBeLessThan(5);
  });

  test('one running from a car keeps out of the building behind it', () => {
    const { crowd, ped, at } = walker(0);
    crowd.buildings.add('t', [square(-50, 6.5, 50, 20)]);
    ped.evasion = {
      move: 'run',
      car: 1,
      dirX: 0.3,
      dirZ: Math.sqrt(1 - 0.09),
      delay: 0,
      speed: 5,
      distance: 10,
      hold: 0,
      lift: 0,
      t: 0,
      moved: 0,
    };
    for (let k = 0; k < 60 * 3; k++) {
      crowd.step(1 / 60, { x: 0, z: 0 });
      expect(at().z).toBeLessThan(6.5);
    }
    // It ran on along the wall.
    expect(at().x).toBeGreaterThan(5);
  });

  test.each([
    ['across the sidewalk', 0, 5.2],
    ['along it', Math.PI / 2, 5.8],
    ['at an angle', 0.8, 5.5],
  ])('a walker goes round a car standing %s', (_, heading, z) => {
    const { crowd, at } = walker(0);
    const car: Vehicle = { id: 1, x: 8, z, heading, speed: 0, halfLength: 2.3, halfWidth: 0.95 };
    let x = 0;
    for (let k = 0; k < 60 * 25; k++) {
      crowd.step(1 / 60, { x: 0, z: 0 }, [car]);
      const p = at();
      const [dx, dz] = [p.x - car.x, p.z - car.z];
      const [f, r] = [dx * Math.sin(heading) + dz * Math.cos(heading), dx * Math.cos(heading) - dz * Math.sin(heading)];
      expect(Math.abs(f) < 2.3 && Math.abs(r) < 0.95, `in the car at ${p.x}, ${p.z}`).toBe(false);
      // No jumps.
      expect(Math.abs(p.x - x)).toBeLessThan(0.2);
      x = p.x;
    }
    // Past it, and back on its path.
    expect(x).toBeGreaterThan(14);
    expect(at().z).toBeCloseTo(5.5, 1);
  });
});
