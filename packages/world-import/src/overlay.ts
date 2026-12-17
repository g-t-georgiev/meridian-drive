/**
 * Hybrid maps: edits on top of the OSM import, kept in their own file
 * (`content/worlds/<name>/edits.json`) and applied by the world build after the OSM data is
 * read and before it is tiled. The OSM import itself is never changed, so a fresh download
 * keeps every edit.
 *
 * Edits are applied in order. Each has its own `id`; edits that change something from OSM
 * name it by its stable id (`w<way>:<k>` roads, `n<node>` junctions, `w<way>` / `r<rel>`
 * buildings and areas). Things an edit adds take the id `x:<edit id>`, so later edits can
 * refer to them (a road from an added junction, say). Splitting a road makes a junction
 * `x:<edit id>` and two roads in its place: `x:<edit id>:a` from the old road's start and
 * `x:<edit id>:b` to its end (`x:<edit id>:<k>:a` / `:b` for the k-th road an added
 * junction is put on). The report lists what each edit created.
 *
 * An edit whose target is no longer in the data (OSM changed, or an earlier edit removed
 * it) is skipped and listed as orphaned in the report, with the reason: it is never lost
 * from the edits file, and the editor shows it for fixing. Edits that make no sense on their
 * own (a polygon with fewer than 3 points, a road from a junction that doesn't exist) are
 * listed as invalid.
 */
import type { Area, Building, Footpath } from './features.ts';
import type { Junction, RoadEdge } from './graph.ts';
import type { Vec2 } from './projection.ts';
import { EARTHWORKS_MODES, type EarthworksMode } from './earthworks.ts';
import { runProfileFor } from './runs.ts';
import type { AreaKind, RoadAttributes, RoadClass, Surface } from './tags.ts';

export const OVERLAY_SCHEMA_VERSION = 1;

type P2 = [number, number];

/**
 * An edited road's shape, kept as control points rather than a dense polyline (the s/t road
 * model OpenDRIVE uses: a plan curve, and height and banking as functions of the distance s
 * along it). The world build samples it.
 *
 * - `plan`: x, z shape handles from the start junction to the end junction. The first and
 *   last snap to the junctions; the ones between are handles, not graph nodes (splitting a
 *   road or adding a junction is its own edit). The centreline is a centripetal Catmull-Rom
 *   curve through them: smooth (C1), passes through every handle, no loops or cusps.
 * - `profile`: (s, height) points, s in metres along the curve. Heights between them follow
 *   a monotone cubic (no overshoot); the ends meet their junctions' ground height unless the
 *   profile sets them. Omitted: the road follows the ground (or a bridge's straight grade).
 * - `banking`: (s, radians, positive raises the left edge) points, linear between them.
 * - `mode`: earthworks for a road with a profile (earthworks.ts): `auto` (default; fill or
 *   cut, a deck where it is more than 4 m over the ground), `embankment` or `bridge`.
 */
export interface RoadCurve {
  plan: P2[];
  profile?: P2[];
  banking?: P2[];
  mode?: EarthworksMode;
}

/** What a land-cover polygon paints. */
export type LandCover =
  | 'grass'
  | 'meadow'
  | 'cropfield'
  | 'cornfield'
  | 'desert'
  | 'forest'
  | 'mixed'
  | 'urban'
  | 'park'
  | 'water'
  | 'parking'
  | 'plaza';

export const LAND_COVERS: readonly LandCover[] = [
  'grass',
  'meadow',
  'cropfield',
  'cornfield',
  'desert',
  'forest',
  'mixed',
  'urban',
  'park',
  'water',
  'parking',
  'plaza',
];

/** Road attributes an edit may set (see `RoadAttributes`). */
export type RoadAttributeEdit = Partial<Omit<RoadAttributes, 'reversed'>>;

export type OverlayEdit =
  | {
      op: 'landcover';
      id: string;
      kind: LandCover;
      /** x, z polygon in world metres. */
      outline: P2[];
      /**
       * What it replaces inside the polygon (by centroid; roads when every point is
       * inside). Default: buildings and areas, no roads.
       */
      clear?: { buildings?: boolean; areas?: boolean; footpaths?: boolean; roads?: RoadClass[] };
    }
  | { op: 'removeBuilding'; id: string; target: string }
  | { op: 'addBuilding'; id: string; kind: string; height: number; outline: P2[] }
  | { op: 'removeArea'; id: string; target: string }
  | { op: 'removeRoad'; id: string; target: string }
  | {
      op: 'editRoad';
      id: string;
      target: string;
      /** New shape (see `RoadCurve`); omitted, the road keeps its OSM geometry. */
      curve?: RoadCurve;
      attributes?: RoadAttributeEdit;
    }
  /**
   * A junction at `pos`. With `on`, the roads listed are split there and meet at it (a
   * crossing made a junction, say); each must pass within `SNAP` metres of `pos`.
   */
  | { op: 'addJunction'; id: string; pos: P2; on?: string[] }
  /**
   * Splits road `target` in two at the point of it nearest `at`, with a junction there, so
   * each half can be edited (or another road joined) on its own. The halves keep the road's
   * attributes, height profile and banking. Orphaned if the road no longer passes within
   * `SNAP` metres of `at` (OSM moved it).
   */
  | { op: 'splitRoad'; id: string; target: string; at: P2 }
  /**
   * One height profile across a run of connected roads (runs.ts): `roads` in order along
   * the run, each meeting the next at a junction; `profile` is (s, height) points with s in
   * metres along the whole run. Each road gets its slice as its own profile (replacing any
   * profile an earlier edit gave it), and `mode` as its earthworks.
   */
  | { op: 'editRun'; id: string; roads: string[]; profile: P2[]; mode?: EarthworksMode }
  /** Moves a junction; every road that meets there moves its end with it. */
  | { op: 'moveJunction'; id: string; target: string; pos: P2 }
  | {
      op: 'addRoad';
      id: string;
      from: string;
      to: string;
      curve: RoadCurve;
      attributes?: RoadAttributeEdit;
    }
  | {
      op: 'terrain';
      id: string;
      outline: P2[];
      /** flatten: to `height` (metres above sea level); raise / lower: by `height`. */
      mode: 'flatten' | 'raise' | 'lower';
      height: number;
      /** Metres outside the polygon over which the change fades out (default 20). */
      falloff?: number;
    };

export interface WorldOverlay {
  schemaVersion: number;
  edits: OverlayEdit[];
}

export interface OverlayReport {
  edits: number;
  applied: string[];
  /** Edits whose target isn't in the data any more. */
  orphaned: { edit: string; target: string; reason: string }[];
  /** Edits that can't be applied as written. */
  invalid: { edit: string; reason: string }[];
  /** Applied, but worth a look: a road steeper than its class allows, say. */
  warnings: { edit: string; reason: string }[];
  /** The ids of what each edit added (junctions and roads), for the editor to select them. */
  created: { edit: string; ids: string[] }[];
}

/** The importer's world before tiling, as the overlay edits it. */
export interface WorldModel {
  junctions: Junction[];
  edges: RoadEdge[];
  buildings: Building[];
  areas: (Omit<Area, 'kind'> & { kind: AreaKind | LandCover })[];
  footpaths: Footpath[];
  /** Height profile and banking of edited and added roads, by edge id, with the edit that set them. */
  curves: Map<string, { edit: string; profile?: P2[]; banking?: P2[]; mode?: EarthworksMode }>;
  /** Ground height, with the terrain edits applied. */
  ground: (p: Vec2) => number;
}

const DEFAULT_ROAD: Omit<RoadAttributes, 'reversed'> = {
  roadClass: 'residential',
  lanesForward: 1,
  lanesBackward: 1,
  laneWidth: 3.25,
  speedLimit: 40 / 3.6,
  surface: 'asphalt' as Surface,
  bridge: false,
  tunnel: false,
  layer: 0,
};

export const addedId = (editId: string): string => `x:${editId}`;

/**
 * The roads the edits cut in two, each with its two pieces in its own direction (from its
 * `from` end to its `to` end): a `splitRoad` cuts its target, an `addJunction` each road it is
 * put on. A piece can be cut again by a later edit; `routePieces` follows those down.
 */
export function splitPieces(edits: readonly OverlayEdit[]): Map<string, [string, string]> {
  const pieces = new Map<string, [string, string]>();
  for (const e of edits) {
    if (e.op === 'splitRoad') pieces.set(e.target, [`${addedId(e.id)}:a`, `${addedId(e.id)}:b`]);
    else if (e.op === 'addJunction')
      (e.on ?? []).forEach((t, k) => pieces.set(t, [`${addedId(e.id)}:${k}:a`, `${addedId(e.id)}:${k}:b`]));
  }
  return pieces;
}

/** How far a split or an added junction may be from the road it is put on, metres. */
export const SNAP = 25;

/** Closest point of a polyline to p: segment index, fraction along it, distance. */
function nearestOnLine(points: Vec2[], p: Vec2): { i: number; t: number; d: number } {
  let best = { i: 0, t: 0, d: Infinity };
  for (let i = 0; i + 1 < points.length; i++) {
    const [a, b] = [points[i], points[i + 1]];
    const [dx, dz] = [b.x - a.x, b.z - a.z];
    const len2 = dx * dx + dz * dz;
    const t = len2 > 0 ? Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.z - a.z) * dz) / len2)) : 0;
    const d = Math.hypot(a.x + dx * t - p.x, a.z + dz * t - p.z);
    if (d < best.d) best = { i, t, d };
  }
  return best;
}

export function pointInPolygon(p: Vec2, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [a, b] = [poly[i], poly[j]];
    if (a.z > p.z !== b.z > p.z && p.x < ((b.x - a.x) * (p.z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

function distanceToPolygon(p: Vec2, poly: Vec2[]): number {
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [a, b] = [poly[j], poly[i]];
    const [dx, dz] = [b.x - a.x, b.z - a.z];
    const len2 = dx * dx + dz * dz;
    const t = len2 > 0 ? Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.z - a.z) * dz) / len2)) : 0;
    best = Math.min(best, Math.hypot(a.x + dx * t - p.x, a.z + dz * t - p.z));
  }
  return best;
}

/** The vertex average of an outline: what land cover tests to clear a building or area. */
export const centroidOf = (pts: Vec2[]): Vec2 => ({
  x: pts.reduce((s, p) => s + p.x, 0) / pts.length,
  z: pts.reduce((s, p) => s + p.z, 0) / pts.length,
});

const v2 = (p: readonly number[]): Vec2 => ({ x: p[0], z: p[1] });

function polylineLength(points: Vec2[]): number {
  let s = 0;
  for (let i = 1; i < points.length; i++) s += Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z);
  return s;
}

/** Counter-clockwise from above (the importer's winding for outlines). */
function ccw(pts: Vec2[]): Vec2[] {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [p, q] = [pts[i], pts[(i + 1) % pts.length]];
    a += p.x * q.z - q.x * p.z;
  }
  return -a / 2 < 0 ? [...pts].reverse() : pts;
}

/** Checks an overlay file's shape and version; throws with a readable message. */
export function parseOverlay(json: unknown): WorldOverlay {
  const doc = json as Partial<WorldOverlay>;
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.edits))
    throw new Error('overlay: expected { schemaVersion, edits: [] }');
  if (doc.schemaVersion !== OVERLAY_SCHEMA_VERSION)
    throw new Error(
      `overlay: schemaVersion ${doc.schemaVersion} is not supported (expected ${OVERLAY_SCHEMA_VERSION})`,
    );
  const seen = new Set<string>();
  for (const e of doc.edits) {
    if (!e || typeof e.id !== 'string' || !e.id) throw new Error('overlay: every edit needs an id');
    if (seen.has(e.id)) throw new Error(`overlay: duplicate edit id ${e.id}`);
    seen.add(e.id);
  }
  return doc as WorldOverlay;
}

/**
 * The overlay as the edits file is written: one edit per block, points kept on one line
 * each, so a diff of the file shows which edits changed.
 */
export function stringifyOverlay(overlay: WorldOverlay): string {
  const json = JSON.stringify(overlay, null, 2);
  // Collapse arrays of plain numbers ([x, z] points) onto one line.
  return `${json.replace(/\[\s*(-?[\d.e+-]+(?:,\s*-?[\d.e+-]+)*)\s*\]/g, (_, nums: string) => `[${nums.split(/,\s*/).join(', ')}]`)}\n`;
}

/** Applies the overlay's edits to `model` in place and reports what happened. */
export function applyOverlay(model: WorldModel, overlay: WorldOverlay): OverlayReport {
  const report: OverlayReport = {
    edits: overlay.edits.length,
    applied: [],
    orphaned: [],
    invalid: [],
    warnings: [],
    created: [],
  };
  const junctions = new Map(model.junctions.map((j) => [j.id, j]));
  const edgeIndex = () => new Map(model.edges.map((e, i) => [e.id, i]));

  const detach = (edge: RoadEdge) => {
    for (const id of [edge.from, edge.to]) {
      const j = junctions.get(id);
      if (j) j.edges = j.edges.filter((x) => x !== edge.id);
    }
  };
  const attach = (edge: RoadEdge) => {
    for (const id of [edge.from, edge.to]) {
      const j = junctions.get(id)!;
      if (!j.edges.includes(edge.id)) j.edges.push(edge.id);
    }
  };
  /** The sampled centreline of a curve whose ends snap to `from` and `to`. */
  const roadGeometry = (from: Junction, to: Junction, curve: RoadCurve) => {
    const handles = curve.plan.map(v2);
    if (handles.length < 2) handles.splice(0, handles.length, from.pos, to.pos);
    handles[0] = { ...from.pos };
    handles[handles.length - 1] = { ...to.pos };
    return sampleCurve(handles);
  };
  /** Why a road id is gone: split or removed by an earlier edit (for the orphan report). */
  const gone = new Map<string, string>();
  const noRoad = (target: string) => gone.get(target) ?? 'no such road';
  /**
   * Splits edge `i` at its point nearest `junction`'s position into `ids` [a, b], meeting at
   * the junction; its curve (profile, banking) is cut at the same distance. False when the
   * point is within a metre of an end (use that junction instead).
   */
  const splitEdge = (i: number, junction: Junction, ids: [string, string], edit: string): boolean => {
    const edge = model.edges[i];
    const hit = nearestOnLine(edge.points, junction.pos);
    const st = [0];
    for (let k = 1; k < edge.points.length; k++)
      st.push(st[k - 1] + Math.hypot(edge.points[k].x - edge.points[k - 1].x, edge.points[k].z - edge.points[k - 1].z));
    const cut = st[hit.i] + (st[hit.i + 1] - st[hit.i]) * hit.t;
    const total = st[st.length - 1];
    if (cut < 1 || cut > total - 1) return false;
    const head = [...edge.points.slice(0, hit.i + 1).filter((_, k) => st[k] < cut - 0.05), { ...junction.pos }];
    const tail = [
      { ...junction.pos },
      ...edge.points.slice(hit.i + 1).filter((_, k) => st[hit.i + 1 + k] > cut + 0.05),
    ];
    if (tail.length < 2) tail.push({ ...edge.points[edge.points.length - 1] });
    const a: RoadEdge = { ...edge, id: ids[0], to: junction.id, points: head, length: polylineLength(head) };
    const b: RoadEdge = { ...edge, id: ids[1], from: junction.id, points: tail, length: polylineLength(tail) };
    detach(edge);
    model.edges.splice(i, 1, a, b);
    attach(a);
    attach(b);
    const curve = model.curves.get(edge.id);
    if (curve) {
      model.curves.delete(edge.id);
      // Cut at the same fraction of the length (the curve's s is along the sampled line).
      const f = cut / (total || 1);
      const piece = (pts: P2[] | undefined, at: (s: number) => number, first: boolean) => {
        if (!pts?.length) return undefined;
        const len = (first ? a : b).length;
        const shift = first ? 0 : f * edge.length;
        const scale = len / ((first ? f : 1 - f) * edge.length || 1);
        const inside = pts.filter(([s]) => (first ? s < f * edge.length : s > f * edge.length));
        const r = (v: number) => Math.round(v * 100) / 100;
        const edgeS = (s: number): P2 => [r((s - shift) * scale), r(at(s))];
        const cutPoint = edgeS(f * edge.length);
        return first ? [...inside.map(([s]) => edgeS(s)), cutPoint] : [cutPoint, ...inside.map(([s]) => edgeS(s))];
      };
      const half = (first: boolean) => ({
        edit: curve.edit,
        profile: piece(curve.profile, monotoneCubic(curve.profile ?? []), first),
        banking: piece(curve.banking, linearProfile(curve.banking ?? []), first),
        mode: curve.mode,
      });
      model.curves.set(a.id, half(true));
      model.curves.set(b.id, half(false));
    }
    gone.set(edge.id, `split by ${edit} into ${ids[0]} and ${ids[1]}`);
    return true;
  };
  const curveOk = (id: string, curve: RoadCurve | undefined) => {
    const finite = (pts: P2[] | undefined) => (pts ?? []).every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
    if (!curve || !finite(curve.plan) || !finite(curve.profile) || !finite(curve.banking)) {
      report.invalid.push({ edit: id, reason: 'the road curve needs finite plan, profile and banking points' });
      return false;
    }
    if (curve.mode !== undefined && !EARTHWORKS_MODES.includes(curve.mode)) {
      report.invalid.push({
        edit: id,
        reason: `unknown earthworks mode ${String(curve.mode)} (auto, embankment, bridge)`,
      });
      return false;
    }
    return true;
  };
  const polygonOk = (e: OverlayEdit & { outline: P2[] }) => {
    if (e.outline.length >= 3 && e.outline.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]))) return true;
    report.invalid.push({ edit: e.id, reason: 'the outline needs at least 3 points' });
    return false;
  };

  for (const e of overlay.edits) {
    switch (e.op) {
      case 'landcover': {
        if (!polygonOk(e)) continue;
        const poly = e.outline.map(v2);
        const clear = { buildings: true, areas: true, footpaths: false, roads: [] as RoadClass[], ...e.clear };
        if (clear.buildings)
          model.buildings = model.buildings.filter((b) => !pointInPolygon(centroidOf(b.outline), poly));
        if (clear.areas) model.areas = model.areas.filter((a) => !pointInPolygon(centroidOf(a.outline), poly));
        if (clear.footpaths)
          model.footpaths = model.footpaths.filter((f) => !f.points.every((p) => pointInPolygon(p, poly)));
        if (clear.roads.length) {
          const gone = model.edges.filter(
            (r) => clear.roads.includes(r.roadClass) && r.points.every((p) => pointInPolygon(p, poly)),
          );
          for (const r of gone) detach(r);
          const ids = new Set(gone.map((r) => r.id));
          model.edges = model.edges.filter((r) => !ids.has(r.id));
        }
        model.areas.push({ id: addedId(e.id), kind: e.kind, outline: ccw(poly) });
        break;
      }
      case 'removeBuilding': {
        const n = model.buildings.length;
        model.buildings = model.buildings.filter((b) => b.id !== e.target);
        if (model.buildings.length === n) {
          report.orphaned.push({ edit: e.id, target: e.target, reason: 'no such building' });
          continue;
        }
        break;
      }
      case 'addBuilding': {
        if (!polygonOk(e)) continue;
        if (!(e.height > 0)) {
          report.invalid.push({ edit: e.id, reason: 'height must be positive' });
          continue;
        }
        model.buildings.push({ id: addedId(e.id), kind: e.kind, height: e.height, outline: ccw(e.outline.map(v2)) });
        break;
      }
      case 'removeArea': {
        const n = model.areas.length;
        model.areas = model.areas.filter((a) => a.id !== e.target);
        if (model.areas.length === n) {
          report.orphaned.push({ edit: e.id, target: e.target, reason: 'no such area' });
          continue;
        }
        break;
      }
      case 'removeRoad': {
        const i = edgeIndex().get(e.target);
        if (i === undefined) {
          report.orphaned.push({ edit: e.id, target: e.target, reason: noRoad(e.target) });
          continue;
        }
        detach(model.edges[i]);
        model.curves.delete(e.target);
        model.edges.splice(i, 1);
        gone.set(e.target, `removed by ${e.id}`);
        break;
      }
      case 'editRoad': {
        const i = edgeIndex().get(e.target);
        if (i === undefined) {
          report.orphaned.push({ edit: e.id, target: e.target, reason: noRoad(e.target) });
          continue;
        }
        if (e.curve && !curveOk(e.id, e.curve)) continue;
        const edge = { ...model.edges[i], ...e.attributes };
        if (e.curve) {
          edge.points = roadGeometry(junctions.get(edge.from)!, junctions.get(edge.to)!, e.curve);
          edge.length = polylineLength(edge.points);
          model.curves.set(edge.id, {
            edit: e.id,
            profile: e.curve.profile,
            banking: e.curve.banking,
            mode: e.curve.mode,
          });
        }
        model.edges[i] = edge;
        break;
      }
      case 'addJunction': {
        const id = addedId(e.id);
        const junction: Junction = { id, osmNode: 0, pos: v2(e.pos), edges: [] };
        const on = e.on ?? [];
        // Every road first, so a missing one leaves the world as it was.
        const targets = on.map((t) => ({ t, i: edgeIndex().get(t) }));
        const missing = targets.find((x) => x.i === undefined);
        if (missing) {
          report.orphaned.push({ edit: e.id, target: missing.t, reason: noRoad(missing.t) });
          continue;
        }
        const far = targets.find((x) => nearestOnLine(model.edges[x.i!].points, junction.pos).d > SNAP);
        if (far) {
          report.orphaned.push({
            edit: e.id,
            target: far.t,
            reason: `the road no longer passes within ${SNAP} m of the junction`,
          });
          continue;
        }
        junctions.set(id, junction);
        model.junctions.push(junction);
        const ids = [id];
        let ok = true;
        on.forEach((t, k) => {
          const i = edgeIndex().get(t)!;
          const pair: [string, string] = [`${id}:${k}:a`, `${id}:${k}:b`];
          if (splitEdge(i, junction, pair, e.id)) ids.push(...pair);
          else ok = false;
        });
        if (!ok)
          report.warnings.push({ edit: e.id, reason: 'a road ends within 1 m of the junction: not split there' });
        report.created.push({ edit: e.id, ids });
        break;
      }
      case 'splitRoad': {
        const i = edgeIndex().get(e.target);
        if (i === undefined) {
          report.orphaned.push({ edit: e.id, target: e.target, reason: noRoad(e.target) });
          continue;
        }
        const hit = nearestOnLine(model.edges[i].points, v2(e.at));
        if (hit.d > SNAP) {
          report.orphaned.push({
            edit: e.id,
            target: e.target,
            reason: `the road no longer passes within ${SNAP} m of the split point`,
          });
          continue;
        }
        const [a, b] = [model.edges[i].points[hit.i], model.edges[i].points[hit.i + 1]];
        const id = addedId(e.id);
        const junction: Junction = {
          id,
          osmNode: 0,
          pos: { x: a.x + (b.x - a.x) * hit.t, z: a.z + (b.z - a.z) * hit.t },
          edges: [],
        };
        junctions.set(id, junction);
        model.junctions.push(junction);
        if (!splitEdge(i, junction, [`${id}:a`, `${id}:b`], e.id)) {
          junctions.delete(id);
          model.junctions.pop();
          report.invalid.push({ edit: e.id, reason: 'the split point is within 1 m of the road end' });
          continue;
        }
        report.created.push({ edit: e.id, ids: [id, `${id}:a`, `${id}:b`] });
        break;
      }
      case 'editRun': {
        const index = edgeIndex();
        const missing = e.roads.find((t) => index.get(t) === undefined);
        if (missing) {
          report.orphaned.push({ edit: e.id, target: missing, reason: noRoad(missing) });
          continue;
        }
        const edges = e.roads.map((t) => model.edges[index.get(t)!]);
        if (!curveOk(e.id, { plan: [], profile: e.profile, mode: e.mode })) continue;
        if (!e.roads.length || !e.profile.length) {
          report.invalid.push({ edit: e.id, reason: 'a run needs roads and a profile' });
          continue;
        }
        // The direction of each road along the run, from the junction it shares with the next.
        const reversed: boolean[] = [];
        let broken: string | undefined;
        edges.forEach((edge, k) => {
          const after = edges[k + 1];
          const before = edges[k - 1];
          const shared = (x: RoadEdge, y: RoadEdge) => [x.from, x.to].filter((j) => j === y.from || j === y.to);
          if (after) {
            const j = shared(edge, after);
            if (!j.length) broken ??= `${edge.id} and ${after.id} don't meet`;
            reversed.push(j[0] === edge.from && j.length === 1);
          } else if (before) {
            const j = shared(edge, before);
            reversed.push(j[0] === edge.to && j.length === 1);
          } else reversed.push(false);
        });
        if (broken) {
          report.invalid.push({ edit: e.id, reason: `the run is not connected: ${broken}` });
          continue;
        }
        let offset = 0;
        edges.forEach((edge, k) => {
          const profile = runProfileFor(e.profile, offset, edge.length, reversed[k]);
          const prev = model.curves.get(edge.id);
          model.curves.set(edge.id, { edit: e.id, profile, banking: prev?.banking, mode: e.mode ?? prev?.mode });
          offset += edge.length;
        });
        break;
      }
      case 'moveJunction': {
        const j = junctions.get(e.target);
        if (!j) {
          report.orphaned.push({ edit: e.id, target: e.target, reason: 'no such junction' });
          continue;
        }
        j.pos = v2(e.pos);
        for (const edge of model.edges) {
          if (edge.from === j.id) edge.points = [{ ...j.pos }, ...edge.points.slice(1)];
          if (edge.to === j.id) edge.points = [...edge.points.slice(0, -1), { ...j.pos }];
          if (edge.from === j.id || edge.to === j.id) edge.length = polylineLength(edge.points);
        }
        break;
      }
      case 'addRoad': {
        const [from, to] = [junctions.get(e.from), junctions.get(e.to)];
        if (!from || !to) {
          const missing = !from ? e.from : e.to;
          // A missing OSM junction is an orphan; a missing added one is a mistake in the file.
          if (missing.startsWith('x:')) report.invalid.push({ edit: e.id, reason: `no junction ${missing}` });
          else report.orphaned.push({ edit: e.id, target: missing, reason: 'no such junction' });
          continue;
        }
        if (!curveOk(e.id, e.curve)) continue;
        const id = addedId(e.id);
        const points = roadGeometry(from, to, e.curve);
        const edge: RoadEdge = {
          ...DEFAULT_ROAD,
          ...e.attributes,
          id,
          wayId: 0,
          from: from.id,
          to: to.id,
          points,
          length: polylineLength(points),
        };
        model.edges.push(edge);
        model.curves.set(id, { edit: e.id, profile: e.curve.profile, banking: e.curve.banking, mode: e.curve.mode });
        attach(edge);
        break;
      }
      case 'terrain': {
        if (!polygonOk(e)) continue;
        const poly = e.outline.map(v2);
        const falloff = Math.max(0, e.falloff ?? 20);
        const xs = poly.map((p) => p.x);
        const zs = poly.map((p) => p.z);
        const box = [
          Math.min(...xs) - falloff,
          Math.min(...zs) - falloff,
          Math.max(...xs) + falloff,
          Math.max(...zs) + falloff,
        ];
        const below = model.ground;
        model.ground = (p) => {
          const h = below(p);
          if (p.x < box[0] || p.z < box[1] || p.x > box[2] || p.z > box[3]) return h;
          let w = 1;
          if (!pointInPolygon(p, poly)) {
            const d = distanceToPolygon(p, poly);
            if (falloff === 0 || d >= falloff) return h;
            const t = 1 - d / falloff;
            w = t * t * (3 - 2 * t);
          }
          const target = e.mode === 'flatten' ? e.height : h + (e.mode === 'raise' ? e.height : -e.height);
          return h + (target - h) * w;
        };
        break;
      }
      default: {
        report.invalid.push({ edit: (e as { id: string }).id, reason: `unknown op ${(e as { op: string }).op}` });
        continue;
      }
    }
    report.applied.push(e.id);
  }
  // Junctions no road uses any more drop out with them.
  model.junctions = model.junctions.filter((j) => j.edges.length > 0);
  return report;
}

/** Longest chord between curve samples, metres. */
const SAMPLE_STEP = 2;

/**
 * Samples a centripetal Catmull-Rom curve through `handles` (the end tangents mirror the
 * neighbouring handle) at most `SAMPLE_STEP` metres apart. Every handle is a sample.
 */
export function sampleCurve(handles: Vec2[]): Vec2[] {
  const pts = handles.filter((p, i) => i === 0 || Math.hypot(p.x - handles[i - 1].x, p.z - handles[i - 1].z) > 1e-6);
  if (pts.length < 2) return pts.map((p) => ({ ...p }));
  if (pts.length === 2) {
    const [a, b] = pts;
    const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / SAMPLE_STEP));
    return Array.from({ length: steps + 1 }, (_, k) =>
      k === steps ? { ...b } : { x: a.x + ((b.x - a.x) * k) / steps, z: a.z + ((b.z - a.z) * k) / steps },
    );
  }
  const out: Vec2[] = [{ ...pts[0] }];
  const n = pts.length;
  const mirror = (a: Vec2, b: Vec2): Vec2 => ({ x: 2 * a.x - b.x, z: 2 * a.z - b.z });
  for (let i = 0; i + 1 < n; i++) {
    const p0 = i === 0 ? mirror(pts[0], pts[1]) : pts[i - 1];
    const [p1, p2] = [pts[i], pts[i + 1]];
    const p3 = i + 2 < n ? pts[i + 2] : mirror(pts[n - 1], pts[n - 2]);
    const knot = (a: Vec2, b: Vec2) => Math.max(1e-6, Math.sqrt(Math.hypot(b.x - a.x, b.z - a.z)));
    const t1 = knot(p0, p1);
    const t2 = t1 + knot(p1, p2);
    const t3 = t2 + knot(p2, p3);
    const at = (t: number): Vec2 => {
      const lerp = (a: Vec2, b: Vec2, ta: number, tb: number): Vec2 => {
        const w = (t - ta) / (tb - ta);
        return { x: a.x + (b.x - a.x) * w, z: a.z + (b.z - a.z) * w };
      };
      const a1 = lerp(p0, p1, 0, t1);
      const a2 = lerp(p1, p2, t1, t2);
      const a3 = lerp(p2, p3, t2, t3);
      return lerp(lerp(a1, a2, 0, t2), lerp(a2, a3, t1, t3), t1, t2);
    };
    // Dense samples, then even spacing by arc length (the curve's parameter isn't).
    const dense = Math.max(8, Math.ceil(Math.hypot(p2.x - p1.x, p2.z - p1.z) / 0.25));
    const d: Vec2[] = [p1];
    const acc = [0];
    for (let k = 1; k <= dense; k++) {
      const q = k === dense ? p2 : at(t1 + ((t2 - t1) * k) / dense);
      acc.push(acc[k - 1] + Math.hypot(q.x - d[k - 1].x, q.z - d[k - 1].z));
      d.push(q);
    }
    const total = acc[dense];
    const steps = Math.max(1, Math.ceil(total / SAMPLE_STEP));
    let j = 1;
    for (let k = 1; k < steps; k++) {
      const target = (total * k) / steps;
      while (acc[j] < target) j++;
      const w = (target - acc[j - 1]) / (acc[j] - acc[j - 1] || 1);
      out.push({ x: d[j - 1].x + (d[j].x - d[j - 1].x) * w, z: d[j - 1].z + (d[j].z - d[j - 1].z) * w });
    }
    out.push({ ...p2 });
  }
  return out;
}

/**
 * Monotone cubic interpolation (Fritsch-Carlson) through (s, y) points sorted by s: smooth,
 * and never overshoots between points, so a profile never dips below a crest it was given.
 * Outside the points it holds the end values.
 */
export function monotoneCubic(points: P2[]): (s: number) => number {
  const p = [...points].sort((a, b) => a[0] - b[0]).filter((q, i, arr) => i === 0 || q[0] > arr[i - 1][0]);
  const n = p.length;
  if (n === 0) return () => 0;
  if (n === 1) return () => p[0][1];
  const d = p.slice(1).map((q, i) => (q[1] - p[i][1]) / (q[0] - p[i][0]));
  const m = p.map((_, i) =>
    i === 0 ? d[0] : i === n - 1 ? d[n - 2] : d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2,
  );
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) {
      m[i] = m[i + 1] = 0;
      continue;
    }
    const [a, b] = [m[i] / d[i], m[i + 1] / d[i]];
    const h = Math.hypot(a, b);
    if (h > 3) {
      m[i] = (3 / h) * a * d[i];
      m[i + 1] = (3 / h) * b * d[i];
    }
  }
  return (s) => {
    if (s <= p[0][0]) return p[0][1];
    if (s >= p[n - 1][0]) return p[n - 1][1];
    let i = 0;
    while (s > p[i + 1][0]) i++;
    const h = p[i + 1][0] - p[i][0];
    const t = (s - p[i][0]) / h;
    const [t2, t3] = [t * t, t * t * t];
    return (
      (2 * t3 - 3 * t2 + 1) * p[i][1] +
      (t3 - 2 * t2 + t) * h * m[i] +
      (-2 * t3 + 3 * t2) * p[i + 1][1] +
      (t3 - t2) * h * m[i + 1]
    );
  };
}

/** Linear interpolation through (s, value) points, holding the end values outside them. */
export function linearProfile(points: P2[]): (s: number) => number {
  const p = [...points].sort((a, b) => a[0] - b[0]);
  return (s) => {
    if (!p.length) return 0;
    if (s <= p[0][0]) return p[0][1];
    for (let i = 0; i + 1 < p.length; i++)
      if (s <= p[i + 1][0]) return p[i][1] + ((p[i + 1][1] - p[i][1]) * (s - p[i][0])) / (p[i + 1][0] - p[i][0] || 1);
    return p[p.length - 1][1];
  };
}

/**
 * Control points for a polyline (Douglas-Peucker within `tolerance` metres): what the editor
 * starts from when a road is first edited. Keeps both ends.
 */
export function simplifyPolyline(points: Vec2[], tolerance = 1): Vec2[] {
  if (points.length < 3) return points.map((p) => ({ ...p }));
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const [pa, pb] = [points[a], points[b]];
    const [dx, dz] = [pb.x - pa.x, pb.z - pa.z];
    const len = Math.hypot(dx, dz);
    let [worst, at] = [-1, -1];
    for (let i = a + 1; i < b; i++) {
      const p = points[i];
      const dist = len > 0 ? Math.abs((p.x - pa.x) * dz - (p.z - pa.z) * dx) / len : Math.hypot(p.x - pa.x, p.z - pa.z);
      if (dist > worst) [worst, at] = [dist, i];
    }
    if (worst > tolerance) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  return points.filter((_, i) => keep[i]).map((p) => ({ ...p }));
}

/** Steepest grade a road class should have (the clearance solver uses the same numbers). */
export const MAX_GRADE: Record<RoadClass, number> = {
  motorway: 0.06,
  trunk: 0.06,
  primary: 0.08,
  secondary: 0.08,
  tertiary: 0.12,
  residential: 0.12,
  service: 0.15,
  track: 0.2,
};
