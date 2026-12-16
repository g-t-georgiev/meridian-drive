/**
 * The overview pyramid: the whole world at decreasing detail, so a viewer (the editor's map,
 * later the game's far scenery) loads only the level that matches its zoom and only the part
 * in view, however large the map.
 *
 * Level L is a quadtree level over the tile grid: node (nx, nz) covers 2^L x 2^L tiles,
 * tiles nx * 2^L .. (nx + 1) * 2^L - 1 (and the same in z). Level 0 is the full tiles
 * themselves; the build writes levels 1 up to the first whose nodes are the (at most) 2 x 2
 * around the origin.
 * Each node holds, over its square:
 *
 * - `heights`: a `GRID_RES` x `GRID_RES` grid of ground heights (null where no tile is);
 * - `cover`: a `COVER_RES` x `COVER_RES` raster of land-cover classes (`COVER_CLASSES`,
 *   base64 bytes): areas, built-up ground, bare ground;
 * - `roads`: road centrelines simplified to the level's cell size, with their edge ids (so a
 *   map can select them); minor classes drop out as levels get coarser;
 * - `buildings`: footprints big enough to see at that level, simplified, with heights.
 *
 * Files: `overview/index.json` (levels and their nodes) and `overview/<L>/<nx>_<nz>.json`.
 */
import type { GraphFile, TileData } from './importer.ts';
import { HEIGHT_RES } from './importer.ts';
import { pointInPolygon, simplifyPolyline } from './overlay.ts';
import type { Vec2 } from './projection.ts';
import type { RoadClass } from './tags.ts';
import { splitByTiles, TILE_SIZE } from './tiles.ts';

export const OVERVIEW_SCHEMA_VERSION = 1;
/** Height samples per node side (32 cells). */
export const GRID_RES = 33;
/** Land-cover cells per node side. */
export const COVER_RES = 32;
/** Safety cap: level 20 nodes are 268 000 km across. */
const MAX_LEVELS = 20;

export const COVER_CLASSES = [
  'ground',
  'built',
  'water',
  'park',
  'grass',
  'forest',
  'sports',
  'parking',
  'plaza',
  'meadow',
  'cropfield',
  'cornfield',
  'desert',
  'mixed',
  'urban',
] as const;
export type CoverClass = (typeof COVER_CLASSES)[number];

/** Road classes shown per level: everything at 1, then the minor ones drop out. */
const ROAD_CLASSES_BY_LEVEL: RoadClass[][] = [
  ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'residential', 'service', 'track'],
  ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'residential'],
  ['motorway', 'trunk', 'primary', 'secondary', 'tertiary'],
  ['motorway', 'trunk', 'primary', 'secondary'],
];
/** Road classes drawn at a level. */
export const roadClassesAt = (level: number): RoadClass[] =>
  ROAD_CLASSES_BY_LEVEL[Math.min(level, ROAD_CLASSES_BY_LEVEL.length) - 1];

export interface OverviewIndex {
  schemaVersion: number;
  tileSize: number;
  gridRes: number;
  coverRes: number;
  coverClasses: readonly string[];
  levels: { level: number; nodeSize: number; nodes: string[] }[];
}

export interface OverviewNode {
  schemaVersion: number;
  level: number;
  nx: number;
  nz: number;
  /** World x, z of the node's -x, -z corner, and its side in metres. */
  origin: [number, number];
  size: number;
  /** Row-major from the -x, -z corner (row = z), GRID_RES x GRID_RES; null where there's no tile. */
  heights: (number | null)[];
  /** COVER_RES x COVER_RES class indices into COVER_CLASSES, row-major, base64. */
  cover: string;
  roads: { edge: string; roadClass: string; points: [number, number][] }[];
  buildings: { id: string; height: number; outline: [number, number][] }[];
}

export const nodeSize = (level: number): number => TILE_SIZE * 2 ** level;
export const nodeKey = (nx: number, nz: number): string => `${nx}_${nz}`;

/** Grid-cell size of a level, metres (level 0: the full tiles' 4 m heightfield). */
export function cellSize(level: number): number {
  return level === 0 ? TILE_SIZE / (HEIGHT_RES - 1) : nodeSize(level) / (GRID_RES - 1);
}

/**
 * The level to show at `metresPerPixel`: the coarsest whose cells are still no more than
 * `pixelsPerCell` pixels across, capped at `maxLevel` (0 means the full tiles).
 */
export function levelForScale(metresPerPixel: number, maxLevel: number, pixelsPerCell = 4): number {
  let level = 0;
  while (level < maxLevel && cellSize(level + 1) <= metresPerPixel * pixelsPerCell) level++;
  return level;
}

/** Keys of the level-`level` nodes that overlap a view rectangle (world metres). */
export function nodesInView(
  view: { minX: number; minZ: number; maxX: number; maxZ: number },
  level: number,
  available?: ReadonlySet<string>,
): { nx: number; nz: number; key: string }[] {
  const size = nodeSize(level);
  const out: { nx: number; nz: number; key: string }[] = [];
  for (let nz = Math.floor(view.minZ / size); nz <= Math.floor(view.maxZ / size); nz++)
    for (let nx = Math.floor(view.minX / size); nx <= Math.floor(view.maxX / size); nx++) {
      const key = nodeKey(nx, nz);
      if (!available || available.has(key)) out.push({ nx, nz, key });
    }
  return out;
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const r2 = (n: number) => Math.round(n * 100) / 100;

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function decodeCover(node: Pick<OverviewNode, 'cover'>): Uint8Array {
  const s = atob(node.cover);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

function polygonArea(pts: [number, number][]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [p, q] = [pts[i], pts[(i + 1) % pts.length]];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return Math.abs(a) / 2;
}

/** Builds every overview level from an imported world's graph and tiles. */
export function buildOverview(
  graph: GraphFile,
  tiles: Iterable<TileData>,
): { index: OverviewIndex; nodes: OverviewNode[] } {
  const byKey = new Map<string, TileData>();
  for (const t of tiles) byKey.set(`${t.tx}_${t.tz}`, t);
  if (!byKey.size) throw new Error('overview: no tiles');
  const all = [...byKey.values()];
  const step = TILE_SIZE / (HEIGHT_RES - 1);

  /** Bilinear ground height at world (x, z) from the full tiles, or null outside them. */
  const heightAt = (x: number, z: number): number | null => {
    const [tx, tz] = [Math.floor(x / TILE_SIZE), Math.floor(z / TILE_SIZE)];
    // A point on a tile border is also the neighbour's edge sample: use whichever tile exists.
    const [ex, ez] = [x % TILE_SIZE === 0, z % TILE_SIZE === 0];
    const t =
      byKey.get(`${tx}_${tz}`) ??
      (ex ? byKey.get(`${tx - 1}_${tz}`) : undefined) ??
      (ez ? byKey.get(`${tx}_${tz - 1}`) : undefined) ??
      (ex && ez ? byKey.get(`${tx - 1}_${tz - 1}`) : undefined);
    if (!t) return null;
    const fx = Math.min(HEIGHT_RES - 1, Math.max(0, (x - t.tx * TILE_SIZE) / step));
    const fz = Math.min(HEIGHT_RES - 1, Math.max(0, (z - t.tz * TILE_SIZE) / step));
    const [i, j] = [Math.min(HEIGHT_RES - 2, Math.floor(fx)), Math.min(HEIGHT_RES - 2, Math.floor(fz))];
    const [u, v] = [fx - i, fz - j];
    const h = (di: number, dj: number) => t!.heights[(j + dj) * HEIGHT_RES + i + di];
    return (h(0, 0) * (1 - u) + h(1, 0) * u) * (1 - v) + (h(0, 1) * (1 - u) + h(1, 1) * u) * v;
  };

  // Areas and buildings once, deduplicated (areas sit in every tile they overlap).
  const areas = new Map<string, { kind: string; poly: Vec2[]; box: number[] }>();
  const buildings = new Map<string, TileData['buildings'][number]>();
  for (const t of all) {
    for (const a of t.areas) {
      if (areas.has(a.id) || a.outline.length < 3) continue;
      const xs = a.outline.map((p) => p[0]);
      const zs = a.outline.map((p) => p[1]);
      areas.set(a.id, {
        kind: a.kind,
        poly: a.outline.map(([x, z]) => ({ x, z })),
        box: [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)],
      });
    }
    for (const b of t.buildings) buildings.set(b.id, b);
  }
  const coverIndex = new Map<string, number>(COVER_CLASSES.map((c, i) => [c, i]));

  const txs = all.map((t) => t.tx);
  const tzs = all.map((t) => t.tz);
  const [minTx, maxTx, minTz, maxTz] = [Math.min(...txs), Math.max(...txs), Math.min(...tzs), Math.max(...tzs)];

  const index: OverviewIndex = {
    schemaVersion: OVERVIEW_SCHEMA_VERSION,
    tileSize: TILE_SIZE,
    gridRes: GRID_RES,
    coverRes: COVER_RES,
    coverClasses: COVER_CLASSES,
    levels: [],
  };
  const nodes: OverviewNode[] = [];
  for (let level = 1; ; level++) {
    const span = 2 ** level;
    const size = nodeSize(level);
    const cell = size / (GRID_RES - 1);
    const coverCell = size / COVER_RES;
    const classes = new Set<string>(roadClassesAt(level));
    const minBuilding = (cell / 2) ** 2;

    const keys = new Set<string>();
    for (const t of all) keys.add(nodeKey(Math.floor(t.tx / span), Math.floor(t.tz / span)));
    const levelNodes = new Map<string, OverviewNode>();
    for (const key of [...keys].sort()) {
      const [nx, nz] = key.split('_').map(Number);
      const [x0, z0] = [nx * size, nz * size];
      const heights: (number | null)[] = [];
      for (let j = 0; j < GRID_RES; j++)
        for (let i = 0; i < GRID_RES; i++) {
          const h = heightAt(x0 + i * cell, z0 + j * cell);
          heights.push(h === null ? null : r1(h));
        }
      levelNodes.set(key, {
        schemaVersion: OVERVIEW_SCHEMA_VERSION,
        level,
        nx,
        nz,
        origin: [x0, z0],
        size,
        heights,
        cover: '',
        roads: [],
        buildings: [],
      });
    }

    // Land cover: the last area containing the cell centre wins (overlay edits come last),
    // then built-up where building footprints cover the cell's centre region.
    for (const node of levelNodes.values()) {
      const [x0, z0] = node.origin;
      const cover = new Uint8Array(COVER_RES * COVER_RES);
      const built = new Uint8Array(COVER_RES * COVER_RES);
      for (const b of buildings.values()) {
        const cx = b.outline.reduce((s, p) => s + p[0], 0) / b.outline.length;
        const cz = b.outline.reduce((s, p) => s + p[1], 0) / b.outline.length;
        const [ci, cj] = [Math.floor((cx - x0) / coverCell), Math.floor((cz - z0) / coverCell)];
        if (ci >= 0 && cj >= 0 && ci < COVER_RES && cj < COVER_RES) built[cj * COVER_RES + ci] = 1;
      }
      const nodeAreas = [...areas.values()].filter(
        (a) => a.box[2] >= x0 && a.box[0] <= x0 + size && a.box[3] >= z0 && a.box[1] <= z0 + size,
      );
      for (let j = 0; j < COVER_RES; j++)
        for (let i = 0; i < COVER_RES; i++) {
          const p = { x: x0 + (i + 0.5) * coverCell, z: z0 + (j + 0.5) * coverCell };
          let c = built[j * COVER_RES + i] ? 1 : 0;
          for (const a of nodeAreas) {
            if (p.x < a.box[0] || p.x > a.box[2] || p.z < a.box[1] || p.z > a.box[3]) continue;
            if (pointInPolygon(p, a.poly)) c = coverIndex.get(a.kind) ?? c;
          }
          cover[j * COVER_RES + i] = c;
        }
      node.cover = toBase64(cover);
    }

    // Roads: each edge cut at node borders, simplified to a quarter cell.
    for (const e of graph.edges) {
      if (!classes.has(e.roadClass)) continue;
      const pts = e.points.map(([x, , z]) => ({ x, z }));
      const lerp = (a: Vec2, b: Vec2, t: number): Vec2 => ({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
      for (const piece of splitByTiles(pts, lerp, size)) {
        const node = levelNodes.get(nodeKey(piece.tx, piece.tz));
        if (!node) continue;
        const simple = simplifyPolyline(piece.points, cell / 4);
        node.roads.push({ edge: e.id, roadClass: e.roadClass, points: simple.map((p) => [r1(p.x), r1(p.z)]) });
      }
    }

    // Buildings large enough to matter at this level, simplified, in the node of their centroid.
    for (const b of buildings.values()) {
      if (polygonArea(b.outline) < minBuilding) continue;
      const cx = b.outline.reduce((s, p) => s + p[0], 0) / b.outline.length;
      const cz = b.outline.reduce((s, p) => s + p[1], 0) / b.outline.length;
      const node = levelNodes.get(nodeKey(Math.floor(cx / size), Math.floor(cz / size)));
      if (!node) continue;
      const ring = b.outline.map(([x, z]) => ({ x, z }));
      const simple = simplifyPolyline([...ring, ring[0]], cell / 4).slice(0, -1);
      if (simple.length < 3) continue;
      node.buildings.push({ id: b.id, height: r2(b.height), outline: simple.map((p) => [r1(p.x), r1(p.z)]) });
    }

    nodes.push(...levelNodes.values());
    index.levels.push({ level, nodeSize: size, nodes: [...levelNodes.keys()] });
    // The quadtree is aligned at the world origin, which areas usually straddle, so the top
    // level is reached when its nodes are at most the 2 x 2 around the origin.
    const reach = Math.max(-minTx, maxTx + 1, -minTz, maxTz + 1);
    if (span >= reach || level >= MAX_LEVELS) break;
  }
  return { index, nodes };
}
