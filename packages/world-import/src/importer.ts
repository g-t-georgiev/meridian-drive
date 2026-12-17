import { roadWidth } from './clearance.ts';
import { deckSpans, Earthworks, levelledRoad, type GradedRoad } from './earthworks.ts';
import { FlatElevation, type ElevationSource } from './elevation.ts';
import { extractAreas, extractBuildings, extractFootpaths, type Area, type Building } from './features.ts';
import { buildRoadGraph, connectedComponents, type RoadGraph } from './graph.ts';
import { parseOsm, type LatLon, type OsmDocument } from './osm.ts';
import { LocalProjection, type Vec2 } from './projection.ts';
import { attributionFor, type DatasetCredit, type DatasetId } from './provenance.ts';
import {
  applyOverlay,
  linearProfile,
  MAX_GRADE,
  monotoneCubic,
  type OverlayReport,
  type WorldModel,
  type WorldOverlay,
} from './overlay.ts';
import { SCHEMA_VERSION } from './schema.ts';
import { centroid, HEIGHT_RES, splitByTiles, tileKey, TILE_SIZE } from './tiles.ts';

export { HEIGHT_RES } from './tiles.ts';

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
  /** What the edits overlay did, when the world was built with one (see overlay.ts). */
  overlay?: OverlayReport;
  /** A race track rather than a city: no AI traffic, ambient or in races (set by hand). */
  noTraffic?: boolean;
  tiles: { key: string; tx: number; tz: number; roads: number; buildings: number }[];
  stats: Record<string, number>;
}

export interface GraphFile {
  schemaVersion: number;
  junctions: { id: string; osmNode: number; pos: P3; edges: string[] }[];
  edges: (Omit<RoadGraph['edges'][number], 'points'> & {
    points: P3[];
    /** Banking per point, radians, positive raises the left edge (only on edited roads that set it). */
    bank?: number[];
    /**
     * The road has its own height profile and the ground was shaped to it (earthworks.ts):
     * it is drawn at its heights, not draped on the ground.
     */
    graded?: boolean;
    /** Stretches of a graded road that are a deck on supports, [start, end] metres along it. */
    decks?: [number, number][];
    /** A graded road's original ground under each point (before its earthworks), metres. */
    ground?: number[];
  })[];
}

export interface ImportOptions {
  name: string;
  origin: LatLon;
  /** Keep only content within this many metres of the origin (square), or everything if omitted. */
  halfSize?: number;
  /** Level the ground across roads on the ground (default true; see earthworks.ts). */
  levelRoads?: boolean;
  elevation: ElevationSource;
  elevationLabel: string;
  osmLabel: string;
  /** Datasets the inputs came from (default: OSM and the terrain tiles; OSM alone for flat ground). */
  datasets?: DatasetId[];
  /** Edits applied on top of the OSM data before tiling (a hybrid map). */
  overlay?: WorldOverlay;
}

export interface ImportResult {
  manifest: WorldManifest;
  graph: GraphFile;
  tiles: Map<string, TileData>;
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const r3 = (n: number) => Math.round(n * 1000) / 1000;

export function importWorld(doc: OsmDocument, opts: ImportOptions): ImportResult {
  const proj = new LocalProjection(opts.origin);
  const osm = parseOsm(doc);
  const elevation = (v: Vec2) => opts.elevation.heightAt(proj.unproject(v));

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

  // The hybrid-map edits work on this model; with no overlay it is the OSM data as read.
  const keptIds = new Set(keepEdges.map((e) => e.id));
  const model: WorldModel = {
    junctions: graph.junctions.map((j) => ({ ...j, edges: j.edges.filter((id) => keptIds.has(id)) })),
    edges: keepEdges.map((e) => ({ ...e })),
    buildings,
    areas,
    footpaths,
    curves: new Map(),
    ground: elevation,
  };
  const overlayReport = opts.overlay ? applyOverlay(model, opts.overlay) : undefined;
  const original = (v: Vec2) => model.ground(v);
  // Once the roads are placed, the ground with their earthworks (below).
  let ground = original;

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
  // Graded roads (edited heights) and their deck spans; the roads the ground is shaped to.
  const graded = new Map<string, { decks: [number, number][]; ground: number[] }>();
  const shaped: GradedRoad[] = [];
  const edgeBanking = new Map<string, number[]>();
  const stationsOf = (pts: Vec2[]) => {
    const out = [0];
    for (let i = 1; i < pts.length; i++)
      out.push(out[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
    return out;
  };
  for (const e of model.edges) {
    const pts = withHeights(e.points, e.bridge || e.tunnel);
    const curve = model.curves.get(e.id);
    if (curve?.profile?.length) {
      // An edited height profile, anchored to the junctions' ground at the ends it doesn't set.
      const s = stationsOf(pts);
      const total = s[s.length - 1];
      const anchors = [...curve.profile];
      if (!anchors.some((p) => p[0] <= 0.01)) anchors.push([0, pts[0].y]);
      if (!anchors.some((p) => p[0] >= total - 0.01)) anchors.push([total, pts[pts.length - 1].y]);
      const y = monotoneCubic(anchors);
      pts.forEach((p, i) => (p.y = y(s[i])));
      const limit = MAX_GRADE[e.roadClass] ?? 0.12;
      let steepest = 0;
      for (let i = 1; i < pts.length; i++)
        if (s[i] > s[i - 1]) steepest = Math.max(steepest, Math.abs(pts[i].y - pts[i - 1].y) / (s[i] - s[i - 1]));
      if (steepest > limit + 1e-6)
        overlayReport?.warnings.push({
          edit: curve.edit,
          reason: `${e.id} reaches a ${(steepest * 100).toFixed(1)} % grade (${e.roadClass} limit ${limit * 100} %)`,
        });
    }
    if (curve?.banking?.length) {
      const s = stationsOf(pts);
      const bank = linearProfile(curve.banking);
      edgeBanking.set(
        e.id,
        s.map((v) => r3(bank(v))),
      );
    }
    edgeHeights.set(e.id, pts);
    if (curve?.profile?.length && !e.bridge && !e.tunnel) {
      // Its own heights: the ground will be shaped to it, with a deck where it is high.
      const s = stationsOf(pts);
      const offsets = pts.map((p) => p.y - original(p));
      const decks = deckSpans(s, offsets, curve.mode).map(([a, b]): [number, number] => [r2(a), r2(b)]);
      graded.set(e.id, { decks, ground: offsets.map((d, i) => r2(pts[i].y - d)) });
      const bank = edgeBanking.get(e.id);
      shaped.push({
        points: pts.map((p) => [p.x, p.y, p.z]),
        halfWidth: roadWidth(e) / 2,
        decks,
        ...(bank ? { bank } : {}),
      });
    } else if (!e.bridge && !e.tunnel && e.layer <= 0 && opts.levelRoads !== false) {
      // On the ground: levelled across, at the ground's smoothed heights along it.
      const level = levelledRoad(
        pts.map((p) => [p.x, p.z]),
        roadWidth(e) / 2,
        (x, z) => original({ x, z }),
      );
      const s = stationsOf(pts);
      pts.forEach((p, i) => (p.y = level.height(s[i])));
      shaped.push(level.road);
    }
    for (const piece of splitByTiles(pts, lerp)) {
      tile(piece.tx, piece.tz).roads.push({ edge: e.id, points: piece.points.map(p3) });
    }
  }
  if (shaped.length) {
    const works = new Earthworks(shaped, (x, z) => original({ x, z }));
    ground = (v) => works.heightAt(v.x, v.z);
  }

  for (const f of model.footpaths) {
    const pts = withHeights(f.points, false);
    for (const piece of splitByTiles(pts, lerp)) {
      tile(piece.tx, piece.tz).footpaths.push({ id: f.id, kind: f.kind, points: piece.points.map(p3) });
    }
  }

  for (const b of model.buildings) {
    const c = centroid(b.outline);
    const t = tile(Math.floor(c.x / TILE_SIZE), Math.floor(c.z / TILE_SIZE));
    // Sit the building on its lowest corner so no wall floats above a slope.
    const base = Math.min(...b.outline.map(ground));
    t.buildings.push(buildingOut(b, base));
  }

  // Areas go into every tile they overlap (within the area's square), so a large park or a
  // painted field colours all the ground it covers.
  const span = opts.halfSize === undefined ? Infinity : Math.ceil(opts.halfSize / TILE_SIZE);
  for (const a of model.areas) {
    const xs = a.outline.map((p) => p.x);
    const zs = a.outline.map((p) => p.z);
    const [tx0, tx1] = [
      Math.max(-span, Math.floor(Math.min(...xs) / TILE_SIZE)),
      Math.min(span - 1, Math.floor(Math.max(...xs) / TILE_SIZE)),
    ];
    const [tz0, tz1] = [
      Math.max(-span, Math.floor(Math.min(...zs) / TILE_SIZE)),
      Math.min(span - 1, Math.floor(Math.max(...zs) / TILE_SIZE)),
    ];
    for (let tz = tz0; tz <= tz1; tz++) for (let tx = tx0; tx <= tx1; tx++) tile(tx, tz).areas.push(areaOut(a));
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
  const usedJunctions = new Set(model.edges.flatMap((e) => [e.from, e.to]));
  const graphFile: GraphFile = {
    schemaVersion: SCHEMA_VERSION,
    junctions: model.junctions
      .filter((j) => usedJunctions.has(j.id))
      .map((j) => ({
        id: j.id,
        osmNode: j.osmNode,
        pos: p3({ ...j.pos, y: ground(j.pos) }),
        edges: j.edges.filter((id) => edgeHeights.has(id)),
      })),
    edges: model.edges.map((e) => {
      const bank = edgeBanking.get(e.id);
      const g = graded.get(e.id);
      return {
        ...e,
        length: r2(e.length),
        points: edgeHeights.get(e.id)!.map(p3),
        ...(bank ? { bank } : {}),
        ...(g ? { graded: true, ...(g.decks.length ? { decks: g.decks } : {}), ground: g.ground } : {}),
      };
    }),
  };

  const components = connectedComponents({ junctions: model.junctions, edges: model.edges });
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
      roadEdges: model.edges.length,
      roadKm: r2(model.edges.reduce((s, e) => s + e.length, 0) / 1000),
      laneKm: r2(model.edges.reduce((s, e) => s + e.length * (e.lanesForward + e.lanesBackward), 0) / 1000),
      largestNetworkShare: r2(components[0] / Math.max(usedJunctions.size, 1)),
      buildings: model.buildings.length,
      areas: model.areas.length,
      footpaths: model.footpaths.length,
      tiles: tiles.size,
    },
  };

  if (overlayReport) manifest.overlay = overlayReport;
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

function areaOut(a: Pick<Area, 'id' | 'outline'> & { kind: string }): TileData['areas'][number] {
  return { id: a.id, kind: a.kind, outline: a.outline.map((p) => [r2(p.x), r2(p.z)]) };
}

/** The attribution step: credit lines and licences of the datasets used, for the manifest. */
function credits(ids: DatasetId[]): { attribution: string; datasets: DatasetCredit[] } {
  const { text, datasets } = attributionFor(ids);
  return { attribution: text, datasets };
}
