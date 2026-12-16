import { FlatElevation, type ElevationSource } from './elevation.ts';
import { extractAreas, extractBuildings, extractFootpaths, type Area, type Building } from './features.ts';
import { buildRoadGraph, connectedComponents, type RoadGraph } from './graph.ts';
import { parseOsm, type LatLon, type OsmDocument } from './osm.ts';
import { LocalProjection, type Vec2 } from './projection.ts';
import { attributionFor, type DatasetCredit, type DatasetId } from './provenance.ts';
import { SCHEMA_VERSION } from './schema.ts';
import { centroid, splitByTiles, tileKey, TILE_SIZE } from './tiles.ts';

/** Heightfield samples per tile side (65 = 64 cells of 4 m on a 256 m tile, shared borders). */
export const HEIGHT_RES = 65;

type P3 = [number, number, number];
type P2 = [number, number];

export interface TileData {
  schemaVersion: number;
  tx: number;
  tz: number;
  /** Ground heights, row-major from the tile's -x,-z corner, HEIGHT_RES x HEIGHT_RES, metres. */
  heights: number[];
  /** Pieces of graph edges, by stable edge id. */
  roads: { edge: string; points: P3[] }[];
  footpaths: { id: string; kind: string; points: P3[] }[];
  buildings: { id: string; kind: string; base: number; height: number; outline: P2[] }[];
  areas: { id: string; kind: string; outline: P2[] }[];
}

export interface WorldManifest {
  schemaVersion: number;
  name: string;
  origin: LatLon;
  tileSize: number;
  heightRes: number;
  source: {
    osm: string;
    elevation: string;
    /** One line to show in the game, built from `datasets`. */
    attribution: string;
    /** Every dataset this world was built from, with its licence and credit line. */
    datasets: DatasetCredit[];
  };
  bounds: { minX: number; minZ: number; maxX: number; maxZ: number };
  tiles: { key: string; tx: number; tz: number; roads: number; buildings: number }[];
  stats: Record<string, number>;
}

export interface GraphFile {
  schemaVersion: number;
  junctions: { id: string; osmNode: number; pos: P3; edges: string[] }[];
  edges: (Omit<RoadGraph['edges'][number], 'points'> & { points: P3[] })[];
}

export interface ImportOptions {
  name: string;
  origin: LatLon;
  /** Keep only content within this many metres of the origin (square), or everything if omitted. */
  halfSize?: number;
  elevation: ElevationSource;
  elevationLabel: string;
  osmLabel: string;
  /** Datasets the inputs came from (default: OSM and the terrain tiles; OSM alone for flat ground). */
  datasets?: DatasetId[];
}

export interface ImportResult {
  manifest: WorldManifest;
  graph: GraphFile;
  tiles: Map<string, TileData>;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export function importWorld(doc: OsmDocument, opts: ImportOptions): ImportResult {
  const proj = new LocalProjection(opts.origin);
  const osm = parseOsm(doc);
  const ground = (v: Vec2) => opts.elevation.heightAt(proj.unproject(v));

  const inside = (p: Vec2) =>
    opts.halfSize === undefined || (Math.abs(p.x) <= opts.halfSize && Math.abs(p.z) <= opts.halfSize);

  // Roads: graph over the whole extract, then drop edges entirely outside the area.
  const graph = buildRoadGraph(osm.ways, proj);
  const keepEdges = graph.edges.filter((e) => e.points.some(inside));
  // Sorted by id so the output doesn't depend on the order of the input.
  const byId = <T extends { id: string }>(a: T, b: T) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const buildings = extractBuildings(osm.ways, osm.relations, proj)
    .filter((b) => inside(centroid(b.outline)))
    .sort(byId);
  const areas = extractAreas(osm.ways, osm.relations, proj)
    .filter((a) => a.outline.some(inside))
    .sort(byId);
  const footpaths = extractFootpaths(osm.ways, proj)
    .filter((f) => f.points.some(inside))
    .sort(byId);

  const tiles = new Map<string, TileData>();
  const tile = (tx: number, tz: number): TileData => {
    const key = tileKey(tx, tz);
    let t = tiles.get(key);
    if (!t) {
      t = { schemaVersion: SCHEMA_VERSION, tx, tz, heights: [], roads: [], footpaths: [], buildings: [], areas: [] };
      tiles.set(key, t);
    }
    return t;
  };

  type H = Vec2 & { y: number };
  const lerp = (a: H, b: H, t: number): H => ({
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
  });
  const p3 = (p: H): P3 => [r2(p.x), r2(p.y), r2(p.z)];

  // Bridges and tunnels ignore the terrain under them: straight grade between their ends.
  const withHeights = (pts: Vec2[], straight: boolean): H[] => {
    if (!straight) return pts.map((p) => ({ ...p, y: ground(p) }));
    const y0 = ground(pts[0]);
    const y1 = ground(pts[pts.length - 1]);
    let total = 0;
    const acc = pts.map((p, i) => (i === 0 ? 0 : (total += Math.hypot(p.x - pts[i - 1].x, p.z - pts[i - 1].z))));
    return pts.map((p, i) => ({ ...p, y: y0 + (y1 - y0) * (total ? acc[i] / total : 0) }));
  };

  const edgeHeights = new Map<string, H[]>();
  for (const e of keepEdges) {
    const pts = withHeights(e.points, e.bridge || e.tunnel);
    edgeHeights.set(e.id, pts);
    for (const piece of splitByTiles(pts, lerp)) {
      tile(piece.tx, piece.tz).roads.push({ edge: e.id, points: piece.points.map(p3) });
    }
  }

  for (const f of footpaths) {
    const pts = withHeights(f.points, false);
    for (const piece of splitByTiles(pts, lerp)) {
      tile(piece.tx, piece.tz).footpaths.push({ id: f.id, kind: f.kind, points: piece.points.map(p3) });
    }
  }

  for (const b of buildings) {
    const c = centroid(b.outline);
    const t = tile(Math.floor(c.x / TILE_SIZE), Math.floor(c.z / TILE_SIZE));
    // Sit the building on its lowest corner so no wall floats above a slope.
    const base = Math.min(...b.outline.map(ground));
    t.buildings.push(buildingOut(b, base));
  }

  for (const a of areas) {
    const c = centroid(a.outline);
    tile(Math.floor(c.x / TILE_SIZE), Math.floor(c.z / TILE_SIZE)).areas.push(areaOut(a));
  }

  // Fill the square of tiles that covers the area, so the terrain has no holes.
  if (opts.halfSize !== undefined) {
    const n = Math.ceil(opts.halfSize / TILE_SIZE);
    for (let tx = -n; tx < n; tx++) for (let tz = -n; tz < n; tz++) tile(tx, tz);
  }

  const step = TILE_SIZE / (HEIGHT_RES - 1);
  for (const t of tiles.values()) {
    const x0 = t.tx * TILE_SIZE;
    const z0 = t.tz * TILE_SIZE;
    for (let j = 0; j < HEIGHT_RES; j++) {
      for (let i = 0; i < HEIGHT_RES; i++) t.heights.push(r2(ground({ x: x0 + i * step, z: z0 + j * step })));
    }
  }

  const keys = [...tiles.values()].sort((a, b) => a.tz - b.tz || a.tx - b.tx);
  const usedJunctions = new Set(keepEdges.flatMap((e) => [e.from, e.to]));
  const graphFile: GraphFile = {
    schemaVersion: SCHEMA_VERSION,
    junctions: graph.junctions
      .filter((j) => usedJunctions.has(j.id))
      .map((j) => ({
        id: j.id,
        osmNode: j.osmNode,
        pos: p3({ ...j.pos, y: ground(j.pos) }),
        edges: j.edges.filter((id) => edgeHeights.has(id)),
      })),
    edges: keepEdges.map((e) => ({ ...e, length: r2(e.length), points: edgeHeights.get(e.id)!.map(p3) })),
  };

  const components = connectedComponents({ junctions: graph.junctions, edges: keepEdges });
  const manifest: WorldManifest = {
    schemaVersion: SCHEMA_VERSION,
    name: opts.name,
    origin: opts.origin,
    tileSize: TILE_SIZE,
    heightRes: HEIGHT_RES,
    source: {
      osm: opts.osmLabel,
      elevation: opts.elevationLabel,
      ...credits(opts.datasets ?? (opts.elevation instanceof FlatElevation ? ['osm'] : ['osm', 'terrain-tiles'])),
    },
    bounds: {
      minX: Math.min(...keys.map((t) => t.tx * TILE_SIZE)),
      minZ: Math.min(...keys.map((t) => t.tz * TILE_SIZE)),
      maxX: Math.max(...keys.map((t) => (t.tx + 1) * TILE_SIZE)),
      maxZ: Math.max(...keys.map((t) => (t.tz + 1) * TILE_SIZE)),
    },
    tiles: keys.map((t) => ({
      key: tileKey(t.tx, t.tz),
      tx: t.tx,
      tz: t.tz,
      roads: t.roads.length,
      buildings: t.buildings.length,
    })),
    stats: {
      junctions: graphFile.junctions.length,
      roadEdges: keepEdges.length,
      roadKm: r2(keepEdges.reduce((s, e) => s + e.length, 0) / 1000),
      laneKm: r2(keepEdges.reduce((s, e) => s + e.length * (e.lanesForward + e.lanesBackward), 0) / 1000),
      largestNetworkShare: r2(components[0] / Math.max(usedJunctions.size, 1)),
      buildings: buildings.length,
      areas: areas.length,
      footpaths: footpaths.length,
      tiles: tiles.size,
    },
  };

  return { manifest, graph: graphFile, tiles };
}

function buildingOut(b: Building, base: number): TileData['buildings'][number] {
  return {
    id: b.id,
    kind: b.kind,
    base: r2(base),
    height: r2(b.height),
    outline: b.outline.map((p) => [r2(p.x), r2(p.z)]),
  };
}

function areaOut(a: Area): TileData['areas'][number] {
  return { id: a.id, kind: a.kind, outline: a.outline.map((p) => [r2(p.x), r2(p.z)]) };
}

/** The attribution step: credit lines and licences of the datasets used, for the manifest. */
function credits(ids: DatasetId[]): { attribution: string; datasets: DatasetCredit[] } {
  const { text, datasets } = attributionFor(ids);
  return { attribution: text, datasets };
}
