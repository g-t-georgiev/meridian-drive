/**
 * The lane graph traffic drives on, built from the road graph.
 *
 * - **Road lanes.** Every driven road gets a lane per lane it has, each way: forward lanes
 *   run from the road's start junction to its end, backward lanes the other way, both on the
 *   right of the road's divider (traffic drives on the right). A lane stops `JUNCTION_SETBACK`
 *   short of each junction, so the turn through it has room.
 * - **Connectors.** Through each junction, every lane coming in is joined to every other road
 *   going out (to the lane at the same position from the divider, or the outermost there is),
 *   by a smooth curve. A dead end gets a U-turn. Each connector belongs to its junction.
 * - **Conflicts.** Two connectors of a junction from different lanes conflict when they cross
 *   or end in the same lane; the junction lets only one of a conflicting pair through at a
 *   time (see traffic.ts).
 * - **Speeds.** Each point of a lane has the most it may be driven at: the road's limit, and
 *   on a bend what keeps the sideways acceleration within `BEND_ACCEL`.
 */
import type { RoadEdgeInfo, RoadNetwork } from '@meridian/world-import/browser';

export type V3 = [number, number, number];

/** Road classes traffic drives on (service roads and tracks stay empty). */
export const DRIVEN_CLASSES: readonly string[] = [
  'motorway',
  'trunk',
  'primary',
  'secondary',
  'tertiary',
  'residential',
];

/** Who goes first at a junction: the higher rank. */
export const CLASS_RANK: Record<string, number> = {
  motorway: 6,
  trunk: 5,
  primary: 4,
  secondary: 3,
  tertiary: 2,
  residential: 1,
};

/** Speed limits by class where the road has none, km/h (the importer's defaults). */
const DEFAULT_SPEED_KMH: Record<string, number> = {
  motorway: 105,
  trunk: 80,
  primary: 56,
  secondary: 56,
  tertiary: 48,
  residential: 40,
};

/** How far a road lane stops short of a junction, metres (at most a third of the road). */
export const JUNCTION_SETBACK = 8;
/** Sideways acceleration traffic takes a bend at, m/s². */
export const BEND_ACCEL = 2.5;
/** Points per connector curve. */
const CONNECTOR_STEPS = 8;
/** Spacing of the spawn samples along road lanes, metres, and the size of their grid cells. */
const SAMPLE_STEP = 30;
const CELL = 64;

export type LaneKind = 'road' | 'connector';

export interface LanePoint {
  x: number;
  y: number;
  z: number;
  /** Unit direction of travel, horizontal (x, z). */
  dx: number;
  dz: number;
  /** Rise per metre along the lane. */
  grade: number;
}

/** One lane: a polyline driven one way, with its stations and speed per point. */
export class Lane {
  readonly index: number;
  readonly id: string;
  readonly kind: LaneKind;
  /** The road it is on (road lanes). */
  readonly edge?: string;
  /** Junction at its start and at its end (a connector's are both its junction). */
  readonly from: string;
  readonly to: string;
  readonly points: V3[];
  readonly stations: number[];
  readonly length: number;
  /** The most it may be driven at, per point, m/s. */
  readonly speeds: number[];
  /** Priority at the junction it ends at (connectors: of the lane they come from). */
  readonly rank: number;
  /** Position from the divider: 0 the innermost lane. */
  readonly slot: number;
  /** Lanes that follow it: connectors after a road lane, the road lane after a connector. */
  readonly next: number[] = [];
  /** Connectors: the lane they come from, and the turn they make (radians, positive left). */
  readonly source: number;
  readonly turn: number;

  constructor(
    index: number,
    id: string,
    kind: LaneKind,
    points: V3[],
    limit: number,
    rank: number,
    ends: { from: string; to: string; edge?: string; slot?: number; source?: number; turn?: number },
  ) {
    this.index = index;
    this.id = id;
    this.kind = kind;
    this.points = points;
    this.from = ends.from;
    this.to = ends.to;
    this.edge = ends.edge;
    this.slot = ends.slot ?? 0;
    this.source = ends.source ?? -1;
    this.turn = ends.turn ?? 0;
    this.rank = rank;
    this.stations = stationsOf(points);
    this.length = this.stations[this.stations.length - 1];
    this.speeds = bendSpeeds(points, this.stations, limit);
  }

  /** The segment that holds station `s` (clamped to the lane). */
  segmentAt(s: number): number {
    const st = this.stations;
    let lo = 0;
    let hi = st.length - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (st[mid] <= s) lo = mid;
      else hi = mid - 1;
    }
    return Math.max(0, lo);
  }

  /** The point at station `s` (clamped), with the direction of travel there. */
  pointAt(s: number, out: LanePoint = { x: 0, y: 0, z: 0, dx: 0, dz: 1, grade: 0 }): LanePoint {
    const k = this.segmentAt(s);
    const [a, b] = [this.points[k], this.points[k + 1]];
    const len = this.stations[k + 1] - this.stations[k];
    const t = len > 0 ? Math.min(1, Math.max(0, (s - this.stations[k]) / len)) : 0;
    out.x = a[0] + (b[0] - a[0]) * t;
    out.y = a[1] + (b[1] - a[1]) * t;
    out.z = a[2] + (b[2] - a[2]) * t;
    const h = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1;
    out.dx = (b[0] - a[0]) / h;
    out.dz = (b[2] - a[2]) / h;
    out.grade = (b[1] - a[1]) / h;
    return out;
  }

  /** The speed limit at station `s` (the lower of the two points around it). */
  speedAt(s: number): number {
    const k = this.segmentAt(s);
    return Math.min(this.speeds[k], this.speeds[k + 1]);
  }

  /**
   * The station of the point of the lane nearest (x, z), searching stations `lo` .. `hi`,
   * and how far (x, z) is from it, metres.
   */
  project(x: number, z: number, lo = 0, hi = this.length): { s: number; distance: number } {
    let best = Infinity;
    let at = 0;
    const k0 = this.segmentAt(lo);
    const k1 = this.segmentAt(hi);
    for (let k = k0; k <= k1; k++) {
      const [a, b] = [this.points[k], this.points[k + 1]];
      const [dx, dz] = [b[0] - a[0], b[2] - a[2]];
      const len2 = dx * dx + dz * dz;
      const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - a[0]) * dx + (z - a[2]) * dz) / len2)) : 0;
      const d = Math.hypot(a[0] + dx * t - x, a[2] + dz * t - z);
      if (d < best) [best, at] = [d, this.stations[k] + Math.sqrt(len2) * t];
    }
    return { s: at, distance: best };
  }
}

export interface JunctionLanes {
  id: string;
  /** Its connectors, by lane index. */
  connectors: number[];
}

/** The lanes of a road network, their connections and the conflicts at each junction. */
export class LaneGraph {
  readonly lanes: Lane[] = [];
  readonly junctions = new Map<string, JunctionLanes>();
  /** Per connector: the connectors of its junction it conflicts with. */
  private readonly conflictSets = new Map<number, Set<number>>();
  private readonly samples = new Map<string, { lane: number; s: number }[]>();

  constructor(network: RoadNetwork | Iterable<Omit<RoadEdgeInfo, 'stations'>>) {
    const edges = [...('all' in network ? network.all() : network)]
      .filter((e) => DRIVEN_CLASSES.includes(e.roadClass) && e.points.length >= 2)
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    // Lanes coming into and going out of each junction.
    const incoming = new Map<string, number[]>();
    const outgoing = new Map<string, number[]>();
    const push = (m: Map<string, number[]>, k: string, v: number) => {
      const list = m.get(k);
      if (list) list.push(v);
      else m.set(k, [v]);
    };
    for (const e of edges) {
      const centre = e.points.map((p): V3 => [p[0], p[1], p[2]]);
      const st = stationsOf(centre);
      const total = st[st.length - 1];
      if (total < 2) continue;
      let nf = Math.max(0, e.lanesForward);
      let nb = Math.max(0, e.lanesBackward);
      if (nf + nb === 0) [nf, nb] = [1, 1];
      const w = e.laneWidth;
      const divider = ((nf + nb) * w) / 2 - nb * w;
      const back = Math.min(JUNCTION_SETBACK, total / 3);
      const trimmed = slice(centre, st, back, total - back);
      const limit = e.speedLimit ?? (DEFAULT_SPEED_KMH[e.roadClass] ?? 40) / 3.6;
      const rank = CLASS_RANK[e.roadClass] ?? 0;
      for (let k = 0; k < nf; k++) {
        const pts = offset(trimmed, divider - (k + 0.5) * w);
        const lane = this.add(
          new Lane(this.lanes.length, `${e.id}:f${k}`, 'road', pts, limit, rank, {
            from: e.from,
            to: e.to,
            edge: e.id,
            slot: k,
          }),
        );
        push(outgoing, e.from, lane);
        push(incoming, e.to, lane);
      }
      for (let k = 0; k < nb; k++) {
        const pts = offset(trimmed, divider + (k + 0.5) * w).reverse();
        const lane = this.add(
          new Lane(this.lanes.length, `${e.id}:b${k}`, 'road', pts, limit, rank, {
            from: e.to,
            to: e.from,
            edge: e.id,
            slot: k,
          }),
        );
        push(outgoing, e.to, lane);
        push(incoming, e.from, lane);
      }
    }
    const junctionIds = [...new Set([...incoming.keys(), ...outgoing.keys()])].sort();
    for (const j of junctionIds) {
      const ins = incoming.get(j) ?? [];
      const outs = outgoing.get(j) ?? [];
      const info: JunctionLanes = { id: j, connectors: [] };
      this.junctions.set(j, info);
      const roads = new Set(outs.map((o) => this.lanes[o].edge));
      for (const a of ins) {
        const la = this.lanes[a];
        // Other roads out of here; back the way it came only at a dead end.
        const targets = new Map<string, number[]>();
        for (const o of outs) {
          const lo = this.lanes[o];
          if (lo.edge === la.edge && roads.size > 1) continue;
          const list = targets.get(lo.edge!) ?? [];
          list.push(o);
          targets.set(lo.edge!, list);
        }
        for (const [, lanes] of [...targets].sort((p, q) => (p[0] < q[0] ? -1 : 1))) {
          lanes.sort((p, q) => this.lanes[p].slot - this.lanes[q].slot);
          const b = lanes[Math.min(la.slot, lanes.length - 1)];
          const c = this.connect(j, a, b);
          info.connectors.push(c);
        }
      }
      this.findConflicts(info);
    }
    for (const lane of this.lanes) {
      if (lane.kind !== 'road') continue;
      for (let s = Math.min(SAMPLE_STEP / 2, lane.length / 2); s < lane.length; s += SAMPLE_STEP) {
        const p = lane.pointAt(s);
        const key = cellKey(p.x, p.z);
        const list = this.samples.get(key);
        if (list) list.push({ lane: lane.index, s });
        else this.samples.set(key, [{ lane: lane.index, s }]);
      }
    }
  }

  private add(lane: Lane): number {
    this.lanes.push(lane);
    return lane.index;
  }

  /** A connector through junction `j` from the end of lane `a` to the start of lane `b`. */
  private connect(j: string, a: number, b: number): number {
    const [la, lb] = [this.lanes[a], this.lanes[b]];
    const p0 = la.points[la.points.length - 1];
    const p3 = lb.points[0];
    const ea = la.pointAt(la.length);
    const eb = lb.pointAt(0);
    const chord = Math.hypot(p3[0] - p0[0], p3[2] - p0[2]);
    const handle = Math.max(chord / 3, 3);
    const p1: V3 = [p0[0] + ea.dx * handle, p0[1], p0[2] + ea.dz * handle];
    const p2: V3 = [p3[0] - eb.dx * handle, p3[1], p3[2] - eb.dz * handle];
    const pts: V3[] = [];
    for (let i = 0; i <= CONNECTOR_STEPS; i++) {
      const t = i / CONNECTOR_STEPS;
      const u = 1 - t;
      const [c0, c1, c2, c3] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
      pts.push([
        c0 * p0[0] + c1 * p1[0] + c2 * p2[0] + c3 * p3[0],
        p0[1] + (p3[1] - p0[1]) * t,
        c0 * p0[2] + c1 * p1[2] + c2 * p2[2] + c3 * p3[2],
      ]);
    }
    const turn = wrap(Math.atan2(eb.dx, eb.dz) - Math.atan2(ea.dx, ea.dz));
    const limit = Math.min(la.speedAt(la.length), lb.speedAt(0));
    const c = this.add(
      new Lane(this.lanes.length, `${j}:${la.id}>${lb.id}`, 'connector', pts, limit, la.rank, {
        from: j,
        to: j,
        source: a,
        turn,
      }),
    );
    la.next.push(c);
    this.lanes[c].next.push(b);
    return c;
  }

  private findConflicts(info: JunctionLanes): void {
    const cs = info.connectors;
    for (const c of cs) this.conflictSets.set(c, new Set());
    for (let i = 0; i < cs.length; i++)
      for (let k = i + 1; k < cs.length; k++) {
        const [a, b] = [this.lanes[cs[i]], this.lanes[cs[k]]];
        if (a.source === b.source) continue;
        if (a.next[0] === b.next[0] || crosses(a.points, b.points)) {
          this.conflictSets.get(cs[i])!.add(cs[k]);
          this.conflictSets.get(cs[k])!.add(cs[i]);
        }
      }
  }

  /** Whether two connectors of a junction may not be driven at the same time. */
  conflicts(a: number, b: number): boolean {
    return this.conflictSets.get(a)?.has(b) ?? false;
  }

  /** Spawn points (road lane, station) in the grid cell around (x, z). */
  samplesAt(x: number, z: number): readonly { lane: number; s: number }[] {
    return this.samples.get(cellKey(x, z)) ?? [];
  }

  get roadLaneCount(): number {
    return this.lanes.filter((l) => l.kind === 'road').length;
  }
}

const cellKey = (x: number, z: number) => `${Math.floor(x / CELL)},${Math.floor(z / CELL)}`;

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

export function stationsOf(points: readonly V3[]): number[] {
  const out = [0];
  for (let i = 1; i < points.length; i++)
    out.push(out[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][2] - points[i - 1][2]));
  return out;
}

/** The part of a polyline between stations s0 and s1. */
function slice(points: readonly V3[], st: readonly number[], s0: number, s1: number): V3[] {
  const at = (s: number): V3 => {
    let k = 0;
    while (k < st.length - 2 && st[k + 1] < s) k++;
    const len = st[k + 1] - st[k];
    const t = len > 0 ? Math.min(1, Math.max(0, (s - st[k]) / len)) : 0;
    const [a, b] = [points[k], points[k + 1]];
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  };
  const out: V3[] = [at(s0)];
  for (let k = 0; k < points.length; k++) if (st[k] > s0 + 0.01 && st[k] < s1 - 0.01) out.push([...points[k]] as V3);
  out.push(at(s1));
  return out;
}

/** A polyline moved `lateral` metres to the left of travel (negative: right). */
function offset(points: readonly V3[], lateral: number): V3[] {
  const n = points.length;
  return points.map((p, k) => {
    const a = points[Math.max(0, k - 1)];
    const b = points[Math.min(n - 1, k + 1)];
    const [dx, dz] = [b[0] - a[0], b[2] - a[2]];
    const len = Math.hypot(dx, dz) || 1;
    // Left of travel along (dx, dz) is (dz, -dx) with x east and z south.
    return [p[0] + (dz / len) * lateral, p[1], p[2] - (dx / len) * lateral];
  });
}

/** The most each point may be driven at: `limit`, and less on a bend. */
function bendSpeeds(points: readonly V3[], st: readonly number[], limit: number): number[] {
  const n = points.length;
  return points.map((p, k) => {
    if (k === 0 || k === n - 1) return limit;
    const [a, b] = [points[k - 1], points[k + 1]];
    const h1 = Math.atan2(p[0] - a[0], p[2] - a[2]);
    const h2 = Math.atan2(b[0] - p[0], b[2] - p[2]);
    const ds = (st[k + 1] - st[k - 1]) / 2;
    const curvature = ds > 0 ? Math.abs(wrap(h2 - h1)) / ds : 0;
    return curvature > 1e-4 ? Math.min(limit, Math.sqrt(BEND_ACCEL / curvature)) : limit;
  });
}

/** Whether two polylines cross (horizontally). */
function crosses(a: readonly V3[], b: readonly V3[]): boolean {
  for (let i = 0; i + 1 < a.length; i++)
    for (let k = 0; k + 1 < b.length; k++) if (segmentsCross(a[i], a[i + 1], b[k], b[k + 1])) return true;
  return false;
}

function segmentsCross(p: V3, q: V3, r: V3, s: V3): boolean {
  const d = (q[0] - p[0]) * (s[2] - r[2]) - (q[2] - p[2]) * (s[0] - r[0]);
  if (Math.abs(d) < 1e-9) return false;
  const t = ((r[0] - p[0]) * (s[2] - r[2]) - (r[2] - p[2]) * (s[0] - r[0])) / d;
  const u = ((r[0] - p[0]) * (q[2] - p[2]) - (r[2] - p[2]) * (q[0] - p[0])) / d;
  return t > 0 && t < 1 && u > 0 && u < 1;
}
