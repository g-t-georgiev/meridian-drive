/**
 * The road graph as the client uses it: each edge's attributes (lanes, width, class,
 * bridge/tunnel, layer) and its height profile, with the clearance rules applied.
 *
 * The importer gives bridges a straight grade between their ends. Where an elevated road
 * (a bridge or layer > 0) crosses a road on a lower layer, the deck must clear it:
 * `solveClearance` raises the deck to at least `CLEARANCE` metres of headroom plus the deck
 * thickness at each crossing, and eases back down at no more than the road class's
 * maximum grade. Its ends stay where they are so it still meets its approaches; a crossing
 * that can't be cleared that way is reported as a clash for the editor to fix.
 */
import type { GraphFile } from './importer.ts';
import { MAX_GRADE as CLASS_GRADE } from './overlay.ts';
import type { RoadClass } from './tags.ts';

type V3 = [number, number, number];

/** Headroom under an elevated deck, metres (about 5 m for trucks, as on US highways). */
export const CLEARANCE = 5.0;
/** Deck structure thickness below the road surface, metres. */
export const DECK_THICKNESS = 0.9;

/** Steepest grade an edge may be given while easing a deck up, by road class. */
const MAX_GRADE: Record<string, number> = CLASS_GRADE satisfies Record<RoadClass, number>;
const DEFAULT_GRADE = 0.12;

export interface RoadEdgeInfo {
  id: string;
  roadClass: string;
  lanesForward: number;
  lanesBackward: number;
  laneWidth: number;
  bridge: boolean;
  tunnel: boolean;
  layer: number;
  from: string;
  to: string;
  /** Solved centreline, world metres. */
  points: V3[];
  /** Distance along `points` of each point. */
  stations: number[];
  /** Has its own height profile, with the ground shaped to it (earthworks.ts). */
  graded?: boolean;
  /** Deck stretches of a graded road, [start, end] metres along it. */
  decks?: [number, number][];
  /** Banking per point, radians, positive raises the left edge (edited roads that set it). */
  bank?: number[];
  /** Speed limit, m/s (from the graph; traffic defaults it by class when missing). */
  speedLimit?: number;
}

export interface ClearanceClash {
  upper: string;
  lower: string;
  at: V3;
  /** Headroom the deck has after solving, metres (less than `CLEARANCE`). */
  headroom: number;
}

export const isElevated = (e: Pick<RoadEdgeInfo, 'bridge' | 'layer'>): boolean => e.bridge || e.layer > 0;

/** Total carriageway width, metres (a shoulder on motorways). */
export function roadWidth(e: Pick<RoadEdgeInfo, 'lanesForward' | 'lanesBackward' | 'laneWidth' | 'roadClass'>): number {
  const lanes = Math.max(1, e.lanesForward + e.lanesBackward);
  return lanes * e.laneWidth + (e.roadClass === 'motorway' ? 2 : 0);
}

function stations(points: V3[]): number[] {
  const out = [0];
  for (let k = 1; k < points.length; k++)
    out.push(out[k - 1] + Math.hypot(points[k][0] - points[k - 1][0], points[k][2] - points[k - 1][2]));
  return out;
}

/** Where segments p0-p1 and q0-q1 cross in XZ: the parameters along each, or null. */
function crossXZ(p0: V3, p1: V3, q0: V3, q1: V3): [number, number] | null {
  const [rx, rz] = [p1[0] - p0[0], p1[2] - p0[2]];
  const [sx, sz] = [q1[0] - q0[0], q1[2] - q0[2]];
  const den = rx * sz - rz * sx;
  if (Math.abs(den) < 1e-9) return null;
  const [dx, dz] = [q0[0] - p0[0], q0[2] - p0[2]];
  const t = (dx * sz - dz * sx) / den;
  const u = (dx * rz - dz * rx) / den;
  return t > 0 && t < 1 && u >= 0 && u <= 1 ? [t, u] : null;
}

/**
 * Whether `lower` runs under `upper` where they cross: a lower OSM layer, or a ground-level
 * road under a bridge tagged on the same (default) layer.
 */
function passesUnder(lower: RoadEdgeInfo, upper: RoadEdgeInfo): boolean {
  if (lower.layer < upper.layer) return true;
  return lower.layer === upper.layer && upper.bridge && !lower.bridge && lower.layer <= 0;
}

export class RoadNetwork {
  private readonly edges = new Map<string, RoadEdgeInfo>();
  readonly clashes: ClearanceClash[] = [];

  constructor(edges: Iterable<Omit<RoadEdgeInfo, 'stations'>>) {
    for (const e of edges) {
      const points = e.points.map((p): V3 => [p[0], p[1], p[2]]);
      this.edges.set(e.id, { ...e, points, stations: stations(points) });
    }
  }

  static fromGraph(graph: GraphFile): RoadNetwork {
    const net = new RoadNetwork(
      graph.edges.map((e) => ({
        id: e.id,
        roadClass: e.roadClass,
        lanesForward: e.lanesForward,
        lanesBackward: e.lanesBackward,
        laneWidth: e.laneWidth,
        bridge: e.bridge,
        tunnel: e.tunnel,
        layer: e.layer,
        from: e.from,
        to: e.to,
        points: e.points,
        ...(e.graded ? { graded: true, decks: e.decks } : {}),
        ...(e.bank ? { bank: e.bank } : {}),
        ...(e.speedLimit ? { speedLimit: e.speedLimit } : {}),
      })),
    );
    net.solveClearance();
    return net;
  }

  edge(id: string): RoadEdgeInfo | undefined {
    return this.edges.get(id);
  }

  /** Every edge, solved. */
  all(): IterableIterator<RoadEdgeInfo> {
    return this.edges.values();
  }

  get size(): number {
    return this.edges.size;
  }

  /**
   * Raises elevated decks over the roads they cross (see the module comment). Each
   * crossing is solved against the lower road's height there; repeated calls change
   * nothing more.
   */
  solveClearance(): void {
    this.clashes.length = 0;
    const all = [...this.edges.values()];
    const lowerCandidates = all.filter((e) => !e.tunnel);
    for (const upper of all.filter(isElevated)) {
      const crossings: { s: number; need: number; lower: string; at: V3 }[] = [];
      for (const lower of lowerCandidates) {
        if (lower === upper || !passesUnder(lower, upper)) continue;
        if (lower.from === upper.from || lower.from === upper.to || lower.to === upper.from || lower.to === upper.to)
          continue;
        for (let i = 0; i + 1 < upper.points.length; i++) {
          for (let j = 0; j + 1 < lower.points.length; j++) {
            const hit = crossXZ(upper.points[i], upper.points[i + 1], lower.points[j], lower.points[j + 1]);
            if (!hit) continue;
            const [t, u] = hit;
            const ly = lower.points[j][1] + (lower.points[j + 1][1] - lower.points[j][1]) * u;
            const s = upper.stations[i] + (upper.stations[i + 1] - upper.stations[i]) * t;
            const at: V3 = [
              upper.points[i][0] + (upper.points[i + 1][0] - upper.points[i][0]) * t,
              0,
              upper.points[i][2] + (upper.points[i + 1][2] - upper.points[i][2]) * t,
            ];
            crossings.push({ s, need: ly + CLEARANCE + DECK_THICKNESS, lower: lower.id, at });
          }
        }
      }
      if (crossings.length) this.raise(upper, crossings);
    }
  }

  private raise(e: RoadEdgeInfo, crossings: { s: number; need: number; lower: string; at: V3 }[]): void {
    // Put a point at each crossing so the deck is exactly right there.
    for (const c of crossings) {
      const k = e.stations.findIndex((st) => st >= c.s);
      if (k <= 0 || Math.abs(e.stations[k] - c.s) < 0.5 || Math.abs(e.stations[k - 1] - c.s) < 0.5) continue;
      const t = (c.s - e.stations[k - 1]) / (e.stations[k] - e.stations[k - 1]);
      const [a, b] = [e.points[k - 1], e.points[k]];
      e.points.splice(k, 0, [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
      e.stations.splice(k, 0, c.s);
    }
    const grade = MAX_GRADE[e.roadClass] ?? DEFAULT_GRADE;
    const last = e.points.length - 1;
    for (let k = 1; k < last; k++) {
      const s = e.stations[k];
      let need = -Infinity;
      for (const c of crossings) need = Math.max(need, c.need - grade * Math.abs(s - c.s));
      // Ease back to the fixed ends at the same grade.
      const fromStart = e.points[0][1] + grade * s;
      const fromEnd = e.points[last][1] + grade * (e.stations[last] - s);
      e.points[k][1] = Math.max(e.points[k][1], Math.min(need, fromStart, fromEnd));
    }
    for (const c of crossings) {
      const y = this.heightAlong(e, c.s);
      const headroom = y - DECK_THICKNESS - (c.need - CLEARANCE - DECK_THICKNESS);
      if (headroom < CLEARANCE - 0.05)
        this.clashes.push({ upper: e.id, lower: c.lower, at: [c.at[0], y, c.at[2]], headroom });
    }
  }

  private heightAlong(e: RoadEdgeInfo, s: number): number {
    const k = Math.max(
      1,
      e.stations.findIndex((st) => st >= s),
    );
    const [s0, s1] = [e.stations[k - 1], e.stations[k]];
    const t = s1 > s0 ? Math.min(1, Math.max(0, (s - s0) / (s1 - s0))) : 0;
    return e.points[k - 1][1] + (e.points[k][1] - e.points[k - 1][1]) * t;
  }

  /** The solved height of edge `id` at the point of it nearest (x, z). */
  heightAt(id: string, x: number, z: number, fallback: number): number {
    const e = this.edges.get(id);
    const hit = e && this.nearest(e, x, z);
    if (!e || !hit) return fallback;
    const [a, b] = [e.points[hit.k], e.points[hit.k + 1]];
    return a[1] + (b[1] - a[1]) * hit.t;
  }

  /** The banking of edge `id` at the point of it nearest (x, z), radians (positive raises the left edge); 0 if none. */
  bankAt(id: string, x: number, z: number): number {
    const e = this.edges.get(id);
    const bank = e?.bank;
    const hit = e && bank && this.nearest(e, x, z);
    if (!bank || !hit) return 0;
    return bank[hit.k] + ((bank[hit.k + 1] ?? bank[hit.k]) - bank[hit.k]) * hit.t;
  }

  /** Distance along edge `id` to the point of it nearest (x, z); 0 for an unknown edge. */
  stationAt(id: string, x: number, z: number): number {
    const e = this.edges.get(id);
    const hit = e && this.nearest(e, x, z);
    if (!e || !hit) return 0;
    return e.stations[hit.k] + (e.stations[hit.k + 1] - e.stations[hit.k]) * hit.t;
  }

  private nearest(e: RoadEdgeInfo, x: number, z: number): { k: number; t: number } | undefined {
    let best = Infinity;
    let out: { k: number; t: number } | undefined;
    for (let k = 0; k + 1 < e.points.length; k++) {
      const [a, b] = [e.points[k], e.points[k + 1]];
      const [dx, dz] = [b[0] - a[0], b[2] - a[2]];
      const len2 = dx * dx + dz * dz;
      const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - a[0]) * dx + (z - a[2]) * dz) / len2)) : 0;
      const d = Math.hypot(a[0] + dx * t - x, a[2] + dz * t - z);
      if (d < best) [best, out] = [d, { k, t }];
    }
    return out;
  }
}
