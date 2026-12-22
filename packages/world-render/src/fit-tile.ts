/**
 * Makes a tile fit its roads as they are solved in the client (`RoadNetwork`), before anything is
 * built from it:
 *
 * - ground that stands above a road with its own heights (a graded road in a cut, a ramp lifted
 *   to one) is lowered under it: next to each other, two roads' earthworks can leave one's bank
 *   across the other's lanes;
 * - a building whose footprint stands in a street is drawn in until it is clear of the
 *   roadway, or left out when it can't be (map data isn't that exact).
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

/** Ground is lowered this far past a road's edge: a cell of the heightfield, corner to corner. */
const BESIDE = 6;
/** The ground stays this far under the road's own height, metres. */
const UNDER = 0.1;
/** A building may stand this far into a roadway's edge, metres. */
const INTO = 0.1;
/** Roads that may run through a building (a garage's way in, a yard). */
const THROUGH = new Set(['service', 'track']);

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
    // Roads that lie on the ground beside it keep the ground they lie on.
    const draped = network.around(e).filter((o) => !isElevated(o) && !o.graded && !o.lifted);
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
          const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[2]) * dz) / len2));
          const d = Math.hypot(a[0] + dx * t - x, a[2] + dz * t - z);
          if (d > reach) continue;
          const s = e.stations[k] + (e.stations[k + 1] - e.stations[k]) * t;
          if (e.graded ? onDeck(e.decks, s) : !onDeck(e.lifted, s)) continue;
          const top = a[1] + (b[1] - a[1]) * t - UNDER;
          const at = j * HEIGHT_RES + i;
          if (heights[at] <= top) continue;
          if (d > half && draped.some((o) => network.onRoadway(o, x, z, 1))) continue;
          heights[at] = top;
        }
    }
  }
  return heights;
}

function fitBuildings(tile: TileData, network: RoadNetwork): TileData['buildings'] {
  if (!tile.buildings.length) return tile.buildings;
  // The tile's own buildings reach past its sides: the roads near any of them.
  const all = tile.buildings.flatMap((b) => b.outline);
  const roads = [...network.all()].filter(
    (e) => !e.tunnel && !isElevated(e) && !THROUGH.has(e.roadClass) && boxesMeet(all, e, roadWidth(e) / 2),
  );
  return tile.buildings.flatMap((b) => {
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
