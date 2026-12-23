/**
 * Makes a tile fit its roads as they are solved in the client (`RoadNetwork`), before anything is
 * built from it:
 *
 * - ground that stands above a road with its own heights (a graded road in a cut, a ramp lifted
 *   to one) is lowered under it: next to each other, two roads' earthworks can leave one's bank
 *   across the other's lanes;
 * - a building whose footprint stands in a street is drawn in until it is clear of the
 *   roadway, or left out when it can't be (map data isn't that exact);
 * - a building the map lists as lower than a person gets one storey: such heights are survey
 *   mistakes, and draw as a bare slab.
 */
import {
  HEIGHT_RES,
  isElevated,
  onDeck,
  roadWidth,
  TILE_SIZE,
  type RoadEdgeInfo,
  type RoadNetwork,
  type TileData,
} from '@meridian/world-import/browser';
import { tileHeightAt, type MeshBuilder, type V3 } from './mesh-builder.ts';
import { liftWeight } from './roads.ts';

/** Ground is lowered this far past a road's edge: a cell of the heightfield, corner to corner. */
const BESIDE = 6;
/** The ground stays this far under the road's own height, metres. */
const UNDER = 0.1;
/** ... and under its height this far along it either way, so that it stays under where the grade changes, metres. */
const ALONG = 3;
/** A building may stand this far into a roadway's edge, metres. */
const INTO = 0.1;
/** Roads that may run through a building (a garage's way in, a yard). */
const THROUGH = new Set(['service', 'track']);

/** A mapped building lower than this has a wrong height, metres ... */
const TOO_LOW = 2;
/** ... and gets this one. */
const ONE_STOREY = 3;

type Outline = [number, number][];

/** The tile with its ground and buildings fitted to the network's roads. */
export const fitTile = (tile: TileData, network: RoadNetwork): TileData => ({
  ...tile,
  heights: fitGround(tile, network),
  buildings: fitBuildings(tile, network),
});

function fitGround(tile: TileData, network: RoadNetwork): number[] {
  const [x0, z0] = [tile.tx * TILE_SIZE, tile.tz * TILE_SIZE];
  const step = TILE_SIZE / (HEIGHT_RES - 1);
  const heights = [...tile.heights];
  for (const e of network.all()) {
    if (e.tunnel || isElevated(e) || !(e.graded || e.lifted)) continue;
    const half = roadWidth(e) / 2;
    const reach = half + BESIDE;
    // Roads that lie on the ground beside it keep the ground they lie on; past its ends, so does
    // every road that goes on from there, up a hill say.
    const others = network.around(e).filter((o) => !isElevated(o));
    const draped = others.filter((o) => !o.graded && !o.lifted);
    // Per height sample, the point of the road nearest to it.
    const nearest = new Map<number, { d: number; s: number; past: boolean }>();
    for (let k = 0; k + 1 < e.points.length; k++) {
      const [a, b] = [e.points[k], e.points[k + 1]];
      const cells = (p: number, q: number, o: number): [number, number] => [
        Math.max(0, Math.ceil((Math.min(p, q) - reach - o) / step)),
        Math.min(HEIGHT_RES - 1, Math.floor((Math.max(p, q) + reach - o) / step)),
      ];
      const [i0, i1] = cells(a[0], b[0], x0);
      const [j0, j1] = cells(a[2], b[2], z0);
      const [dx, dz] = [b[0] - a[0], b[2] - a[2]];
      const len2 = dx * dx + dz * dz || 1;
      for (let j = j0; j <= j1; j++)
        for (let i = i0; i <= i1; i++) {
          const [x, z] = [x0 + i * step, z0 + j * step];
          const along = ((x - a[0]) * dx + (z - a[2]) * dz) / len2;
          const t = Math.max(0, Math.min(1, along));
          const d = Math.hypot(a[0] + dx * t - x, a[2] + dz * t - z);
          const at = j * HEIGHT_RES + i;
          if (d > reach || d >= (nearest.get(at)?.d ?? Infinity)) continue;
          const past = (k === 0 && along < 0) || (k + 2 === e.points.length && along > 1);
          nearest.set(at, { d, s: e.stations[k] + (e.stations[k + 1] - e.stations[k]) * t, past });
        }
    }
    for (const [at, { d, s, past }] of nearest) {
      // Past a lifted stretch the road comes back to the ground over a few metres, and so does this.
      const weight = e.graded ? (onDeck(e.decks, s) ? 0 : 1) : liftWeight(e, s);
      if (weight === 0) continue;
      const top = Math.min(...[s - ALONG, s, s + ALONG].map((v) => network.heightAlong(e, v))) - UNDER;
      if (heights[at] <= top) continue;
      const [x, z] = [x0 + (at % HEIGHT_RES) * step, z0 + Math.floor(at / HEIGHT_RES) * step];
      if (d > half && draped.some((o) => network.onRoadway(o, x, z, 1))) continue;
      if (past && others.some((o) => network.onRoadway(o, x, z, step))) continue;
      heights[at] += (top - heights[at]) * weight;
    }
  }
  return heights;
}

/** The ground is brought this far under the asphalt, metres ... */
const CLEAR = 0.03;
/** ... where it stands less than this above it (more is another road's level, over this one), metres. */
const POKE = 1.2;

/**
 * The tile's ground, lowered wherever it would stick up through the asphalt built on it: a road's
 * surface and the ground bend at different points, so a ridge between two samples shows as a pale
 * patch on the road. The tile's border keeps its heights, which the next tile shares.
 */
export function clearAsphalt(tile: TileData, asphalt: Pick<MeshBuilder, 'positions' | 'indices'>): number[] {
  const step = TILE_SIZE / (HEIGHT_RES - 1);
  const heights = [...tile.heights];
  const [x0, z0] = [tile.tx * TILE_SIZE, tile.tz * TILE_SIZE];
  const { positions, indices } = asphalt;
  const corner = (k: number): V3 => {
    const v = indices[k] * 3;
    return [positions[v], positions[v + 1], positions[v + 2]];
  };
  /** Lowers the samples around a point until the ground there is under `y`. */
  const clear = (x: number, y: number, z: number): void => {
    const over = tileHeightAt(heights, tile.tx, tile.tz, x, z) - (y - CLEAR);
    if (over <= 0 || over > POKE) return;
    const [i, j] = [Math.floor((x - x0) / step), Math.floor((z - z0) / step)];
    for (const [a, b] of [
      [i, j],
      [i + 1, j],
      [i, j + 1],
      [i + 1, j + 1],
    ])
      if (a > 0 && b > 0 && a < HEIGHT_RES - 1 && b < HEIGHT_RES - 1) heights[b * HEIGHT_RES + a] -= over;
  };
  /** The highest asphalt at each metre: where roads run on each other, that is the one driven on. */
  const tops = new Float64Array(TILE_SIZE * TILE_SIZE).fill(-Infinity);
  for (let k = 0; k < indices.length; k += 3) {
    const [a, b, c] = [corner(k), corner(k + 1), corner(k + 2)];
    const den = (b[2] - c[2]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[2] - c[2]);
    if (Math.abs(den) < 1e-6) continue;
    const range = (axis: 0 | 2, from: number): [number, number] => [
      Math.max(from, Math.ceil(Math.min(a[axis], b[axis], c[axis]))),
      Math.min(from + TILE_SIZE - 1, Math.floor(Math.max(a[axis], b[axis], c[axis]))),
    ];
    const [xa, xb] = range(0, x0);
    const [za, zb] = range(2, z0);
    for (let x = xa; x <= xb; x++)
      for (let z = za; z <= zb; z++) {
        const u = ((b[2] - c[2]) * (x - c[0]) + (c[0] - b[0]) * (z - c[2])) / den;
        const v = ((c[2] - a[2]) * (x - c[0]) + (a[0] - c[0]) * (z - c[2])) / den;
        if (u < 0 || v < 0 || u + v > 1) continue;
        const at = (z - z0) * TILE_SIZE + x - x0;
        tops[at] = Math.max(tops[at], u * a[1] + v * b[1] + (1 - u - v) * c[1]);
      }
  }
  // Along the triangles' sides too: at a road's edge a bank can cut in by less than a metre.
  const sides = (): void => {
    for (let k = 0; k < indices.length; k++) {
      const [a, b] = [corner(k), corner(k % 3 === 2 ? k - 2 : k + 1)];
      const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[2] - a[2])));
      for (let i = 0; i <= n; i++) {
        const [x, y, z] = [0, 1, 2].map((c) => a[c] + ((b[c] - a[c]) * i) / n);
        const [i0, j0] = [Math.floor(x - x0), Math.floor(z - z0)];
        if (i0 < 0 || j0 < 0 || i0 >= TILE_SIZE || j0 >= TILE_SIZE) continue;
        // Under another road's surface it isn't seen.
        if (tops[j0 * TILE_SIZE + i0] <= y + 0.1) clear(x, y, z);
      }
    }
  };
  tops.forEach((y, at) => {
    if (y > -Infinity) clear(x0 + (at % TILE_SIZE), y, z0 + Math.floor(at / TILE_SIZE));
  });
  sides();
  return heights;
}

function fitBuildings(tile: TileData, network: RoadNetwork): TileData['buildings'] {
  if (!tile.buildings.length) return tile.buildings;
  const buildings = tile.buildings.map((b) => (isTooLow(b) ? { ...b, height: ONE_STOREY } : b));
  // The tile's own buildings reach past its sides: the roads near any of them.
  const all = tile.buildings.flatMap((b) => b.outline);
  const roads = [...network.all()].filter(
    (e) => !e.tunnel && !isElevated(e) && !THROUGH.has(e.roadClass) && boxesMeet(all, e, roadWidth(e) / 2),
  );
  return buildings.flatMap((b) => {
    const near = roads.filter((e) => boxesMeet(b.outline, e, roadWidth(e) / 2));
    if (!near.some((e) => standsIn(b.outline, e))) return [b];
    const [cx, cz] = [0, 1].map((i) => b.outline.reduce((n, p) => n + p[i], 0) / b.outline.length);
    for (let f = 0.95; f > 0.55; f -= 0.05) {
      const outline = b.outline.map((p): [number, number] => [cx + (p[0] - cx) * f, cz + (p[1] - cz) * f]);
      if (!near.some((e) => standsIn(outline, e))) return [{ ...b, outline }];
    }
    return [];
  });
}

/** Buildings added in the editor (`x:`) are as low as their author made them. */
const isTooLow = (b: TileData['buildings'][number]) => b.height > 0 && b.height < TOO_LOW && !b.id.startsWith('x:');

function boxesMeet(outline: Outline, e: RoadEdgeInfo, half: number): boolean {
  for (const [i, k] of [
    [0, 0],
    [1, 2],
  ]) {
    const o = outline.map((p) => p[i]);
    const r = e.points.map((p) => p[k]);
    if (Math.max(...o) < Math.min(...r) - half || Math.min(...o) > Math.max(...r) + half) return false;
  }
  return true;
}

/** Whether a footprint's walls (looked at every metre) stand in the roadway. */
function standsIn(outline: Outline, e: RoadEdgeInfo): boolean {
  const half = roadWidth(e) / 2 - INTO;
  const [xs, zs] = [outline.map((p) => p[0]), outline.map((p) => p[1])];
  const [x0, x1] = [Math.min(...xs) - half, Math.max(...xs) + half];
  const [z0, z1] = [Math.min(...zs) - half, Math.max(...zs) + half];
  // The stretches of the road near the building.
  const near: [number[], number[]][] = [];
  for (let m = 0; m + 1 < e.points.length; m++) {
    const [a, b] = [e.points[m], e.points[m + 1]];
    if (
      Math.max(a[0], b[0]) > x0 &&
      Math.min(a[0], b[0]) < x1 &&
      Math.max(a[2], b[2]) > z0 &&
      Math.min(a[2], b[2]) < z1
    )
      near.push([a, b]);
  }
  if (!near.length) return false;
  for (let i = 0; i < outline.length; i++) {
    const [p, q] = [outline[i], outline[(i + 1) % outline.length]];
    const n = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1])));
    for (let k = 0; k < n; k++) {
      const [x, z] = [p[0] + ((q[0] - p[0]) * k) / n, p[1] + ((q[1] - p[1]) * k) / n];
      for (const [a, b] of near) {
        const [dx, dz] = [b[0] - a[0], b[2] - a[2]];
        const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[2]) * dz) / (dx * dx + dz * dz || 1)));
        if (Math.hypot(a[0] + dx * t - x, a[2] + dz * t - z) < half) return true;
      }
    }
  }
  return false;
}
