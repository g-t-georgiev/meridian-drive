/**
 * The sidewalk graph pedestrians walk on, built from the road graph.
 *
 * - **Walks.** A street with sidewalks (not a motorway, trunk road, service road or track,
 *   and not in a tunnel) gets one on each side, `SIDEWALK` metres out from its kerb. They are
 *   cut back from each junction so the corners can meet.
 * - **Corners.** Around each junction, the roads are taken in order of their direction; the
 *   sidewalk on one road's side that faces the next road is joined to that road's sidewalk
 *   facing back (a corner, walked straight across).
 * - **Crossings.** Where three or more roads meet, and at a dead end, each road gets a
 *   crossing between its two sidewalks just short of the junction. At a junction of four or more
 *   roads with a main road among them, crossings have walk signals (`signal`).
 *
 * A sidewalk that would run on another road's carriageway (one side of a divided road, a
 * slip road beside a main one) is left out, with the corners and crossings that lead to it.
 *
 * Every link is a polyline walked either way; nodes are where links end.
 */
import type { RoadEdgeInfo, RoadNetwork } from '@meridian/world-import/browser';
import type { V3 } from './traffic.ts';

/** Distance along a polyline (horizontal) of each of its points. */
export function stationsOf(points: readonly V3[]): number[] {
  const out = [0];
  for (let i = 1; i < points.length; i++)
    out.push(out[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][2] - points[i - 1][2]));
  return out;
}

/** Classes that have sidewalks. */
const WALKED_CLASSES = ['primary', 'secondary', 'tertiary', 'residential'];
/** Classes that make a junction's crossings signalled. */
const MAIN_CLASSES = ['primary', 'secondary', 'tertiary', 'trunk'];
/** The sidewalk's middle beyond the kerb, metres. */
export const SIDEWALK = 2;
/** Crossings stand this far back from the junction's centre, past the corner, metres. */
const CROSSING_BACK = 3;

export type LinkKind = 'walk' | 'corner' | 'crossing';

export interface WalkPoint {
  x: number;
  y: number;
  z: number;
  /** Unit direction along the link (as walked from its start), horizontal. */
  dx: number;
  dz: number;
}

/** One link of the graph: a polyline between two nodes. */
export class WalkLink {
  readonly index: number;
  readonly kind: LinkKind;
  readonly from: number;
  readonly to: number;
  readonly points: V3[];
  readonly stations: number[];
  readonly length: number;
  /** A crossing: the road it crosses, the junction it is at, and whether it has signals. */
  readonly road?: string;
  readonly junction?: string;
  readonly signal: boolean;
  /** A signalled crossing: which of the junction's two signal phases lets it walk (0 or 1). */
  readonly phase: number;
  /** A sidewalk: the side away from its road, +1 for (-dz, dx) of its direction, -1 the other. */
  readonly outward: number;

  constructor(
    index: number,
    kind: LinkKind,
    from: number,
    to: number,
    points: V3[],
    extra: { road?: string; junction?: string; signal?: boolean; phase?: number; outward?: number } = {},
  ) {
    this.index = index;
    this.kind = kind;
    this.from = from;
    this.to = to;
    this.points = points;
    this.stations = stationsOf(points);
    this.length = this.stations[this.stations.length - 1];
    this.road = extra.road;
    this.junction = extra.junction;
    this.signal = extra.signal ?? false;
    this.phase = extra.phase ?? 0;
    this.outward = extra.outward ?? 0;
  }

  /** The point at station `s` (clamped), facing along the link. */
  pointAt(s: number, out: WalkPoint = { x: 0, y: 0, z: 0, dx: 0, dz: 1 }): WalkPoint {
    const st = this.stations;
    let k = 0;
    while (k < st.length - 2 && st[k + 1] < s) k++;
    const [a, b] = [this.points[k], this.points[k + 1]];
    const len = st[k + 1] - st[k];
    const t = len > 0 ? Math.min(1, Math.max(0, (s - st[k]) / len)) : 0;
    out.x = a[0] + (b[0] - a[0]) * t;
    out.y = a[1] + (b[1] - a[1]) * t;
    out.z = a[2] + (b[2] - a[2]) * t;
    const h = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1;
    out.dx = (b[0] - a[0]) / h;
    out.dz = (b[2] - a[2]) / h;
    return out;
  }
}

/** One road's end at a junction: its sidewalks' end nodes and the direction it leaves in. */
interface RoadEnd {
  road: RoadEdgeInfo;
  /** Direction the road leaves the junction in, and its angle. */
  dx: number;
  dz: number;
  angle: number;
  /** Node of the sidewalk on the (-dz, dx) side, and on the other. */
  pos: number;
  neg: number;
}

const CELL = 32;
const cellKey = (x: number, z: number) => `${Math.floor(x / CELL)},${Math.floor(z / CELL)}`;

export class SidewalkGraph {
  readonly links: WalkLink[] = [];
  /** Per node: where it is, and the links that end there. */
  readonly nodes: { x: number; y: number; z: number; links: number[] }[] = [];
  /** Walk links per grid cell (for spawning near a point). */
  private readonly cells = new Map<string, number[]>();

  constructor(network: RoadNetwork | Iterable<Omit<RoadEdgeInfo, 'stations'> & { stations?: number[] }>) {
    const roads = [...('all' in network ? network.all() : network)]
      .filter((e) => WALKED_CLASSES.includes(e.roadClass) && !e.tunnel && e.points.length >= 2)
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) as RoadEdgeInfo[];
    // Every road's degree at each junction (all classes count: a motorway still makes a junction).
    const degree = new Map<string, number>();
    const classes = new Map<string, string[]>();
    for (const e of 'all' in network ? network.all() : roads) {
      for (const n of [e.from, e.to]) {
        degree.set(n, (degree.get(n) ?? 0) + 1);
        classes.set(n, [...(classes.get(n) ?? []), e.roadClass]);
      }
    }
    const paved = new Paved('all' in network ? network.all() : roads);
    const ends = new Map<string, RoadEnd[]>();
    /** Nodes of sidewalks left out (on another road): nothing leads to them. */
    const dead = new Set<number>();
    for (const road of roads) {
      const pts = road.points.map((p): V3 => [p[0], p[1], p[2]]);
      const st = stationsOf(pts);
      const total = st[st.length - 1];
      if (total < 4) continue;
      const half = (Math.max(1, road.lanesForward + road.lanesBackward) * road.laneWidth) / 2 + SIDEWALK;
      const trim = Math.min(half + 1.5, total * 0.4);
      const centre = slice(pts, st, trim, total - trim);
      // The (-dz, dx) side, then the other, as the road runs from `from` to `to`.
      const sides = [offset(centre, half), offset(centre, -half)];
      const nodes = sides.map((line) => [this.node(line[0]), this.node(line[line.length - 1])]);
      sides.forEach((line, k) => {
        if (paved.covers(line, road.id)) {
          dead.add(nodes[k][0]).add(nodes[k][1]);
          return;
        }
        this.link('walk', nodes[k][0], nodes[k][1], line, { road: road.id, outward: k === 0 ? 1 : -1 });
      });
      const [d0, d1] = [direction(pts, 0), direction(pts, pts.length - 1)];
      const push = (junction: string, end: RoadEnd) => ends.set(junction, [...(ends.get(junction) ?? []), end]);
      // Leaving `from` along the road: its sides are as built. Leaving `to`: reversed.
      push(road.from, {
        road,
        dx: d0[0],
        dz: d0[1],
        angle: Math.atan2(d0[1], d0[0]),
        pos: nodes[0][0],
        neg: nodes[1][0],
      });
      push(road.to, {
        road,
        dx: -d1[0],
        dz: -d1[1],
        angle: Math.atan2(-d1[1], -d1[0]),
        pos: nodes[1][1],
        neg: nodes[0][1],
      });
    }
    for (const [junction, list] of [...ends].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
      list.sort((a, b) => a.angle - b.angle || (a.road.id < b.road.id ? -1 : 1));
      const n = degree.get(junction) ?? list.length;
      // Corners: each road's side facing the next road (counter to the angle order) to that road's side facing back.
      if (list.length >= 2)
        for (let i = 0; i < list.length; i++) {
          const [a, b] = [list[i], list[(i + 1) % list.length]];
          if (dead.has(a.pos) || dead.has(b.neg)) continue;
          this.link('corner', a.pos, b.neg, [this.at(a.pos), this.at(b.neg)]);
        }
      // Crossings at junctions of three or more roads, and at dead ends.
      if (n >= 3 || n === 1) {
        const signal = n >= 4 && (classes.get(junction) ?? []).some((c) => MAIN_CLASSES.includes(c));
        list.forEach((end, i) => {
          if (dead.has(end.neg) || dead.has(end.pos)) return;
          const [p, q] = [this.at(end.neg), this.at(end.pos)];
          // Pull the crossing back towards the junction from the sidewalk ends, a little.
          const back = (v: V3): V3 => [v[0] - end.dx * CROSSING_BACK * 0.3, v[1], v[2] - end.dz * CROSSING_BACK * 0.3];
          this.link('crossing', end.neg, end.pos, [p, back(p), back(q), q], {
            road: end.road.id,
            junction,
            signal,
            phase: i % 2,
          });
        });
      }
    }
  }

  /** Walk links with a point in the grid cell around (x, z). */
  walksAt(x: number, z: number): readonly number[] {
    return this.cells.get(cellKey(x, z)) ?? [];
  }

  /**
   * The walk links of every grid cell whose centre is between `min` and `max` metres from
   * (x, z), one list per cell, in a fixed order.
   */
  walksAround(x: number, z: number, min: number, max: number): (readonly number[])[] {
    const out: (readonly number[])[] = [];
    const r = Math.ceil(max / CELL);
    const [cx, cz] = [Math.floor(x / CELL), Math.floor(z / CELL)];
    for (let i = cx - r; i <= cx + r; i++)
      for (let k = cz - r; k <= cz + r; k++) {
        const d = Math.hypot((i + 0.5) * CELL - x, (k + 0.5) * CELL - z);
        const list = d >= min && d <= max ? this.cells.get(`${i},${k}`) : undefined;
        if (list) out.push(list);
      }
    return out;
  }

  /** The node's position. */
  at(node: number): V3 {
    const n = this.nodes[node];
    return [n.x, n.y, n.z];
  }

  private node(p: V3): number {
    this.nodes.push({ x: p[0], y: p[1], z: p[2], links: [] });
    return this.nodes.length - 1;
  }

  private link(
    kind: LinkKind,
    from: number,
    to: number,
    points: V3[],
    extra?: { road?: string; junction?: string; signal?: boolean; phase?: number; outward?: number },
  ): void {
    const link = new WalkLink(this.links.length, kind, from, to, points, extra);
    if (link.length < 0.05) return;
    this.links.push(link);
    this.nodes[from].links.push(link.index);
    this.nodes[to].links.push(link.index);
    if (kind === 'walk')
      for (let s = 0; s <= link.length; s += CELL / 2) {
        const p = link.pointAt(s);
        const key = cellKey(p.x, p.z);
        const list = this.cells.get(key) ?? [];
        if (list[list.length - 1] !== link.index) list.push(link.index);
        this.cells.set(key, list);
      }
  }
}

/** Horizontal unit direction of the polyline at point `i` (along it). */
function direction(points: readonly V3[], i: number): [number, number] {
  const [a, b] = i === 0 ? [points[0], points[1]] : [points[i - 1], points[i]];
  const h = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1;
  return [(b[0] - a[0]) / h, (b[2] - a[2]) / h];
}

/** The polyline moved `d` metres to its (-dz, dx) side (negative: the other). */
function offset(points: readonly V3[], d: number): V3[] {
  return points.map((p, i) => {
    const a = points[Math.max(0, i - 1)];
    const b = points[Math.min(points.length - 1, i + 1)];
    const h = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1;
    const [dx, dz] = [(b[0] - a[0]) / h, (b[2] - a[2]) / h];
    return [p[0] - dz * d, p[1], p[2] + dx * d];
  });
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

/**
 * The roads' carriageways, to find a sidewalk that would run on one: road segments in a grid,
 * each with its half-width.
 */
class Paved {
  private readonly cells = new Map<string, { a: V3; b: V3; half: number; road: string }[]>();

  constructor(roads: Iterable<Omit<RoadEdgeInfo, 'stations'>>) {
    for (const e of roads) {
      if (e.tunnel) continue;
      const half = (Math.max(1, e.lanesForward + e.lanesBackward) * e.laneWidth) / 2;
      for (let i = 1; i < e.points.length; i++) {
        const seg = { a: e.points[i - 1] as V3, b: e.points[i] as V3, half, road: e.id };
        const [x0, x1] = [Math.min(seg.a[0], seg.b[0]) - half, Math.max(seg.a[0], seg.b[0]) + half];
        const [z0, z1] = [Math.min(seg.a[2], seg.b[2]) - half, Math.max(seg.a[2], seg.b[2]) + half];
        for (let cx = Math.floor(x0 / CELL); cx <= Math.floor(x1 / CELL); cx++)
          for (let cz = Math.floor(z0 / CELL); cz <= Math.floor(z1 / CELL); cz++) {
            const key = `${cx},${cz}`;
            const list = this.cells.get(key) ?? [];
            list.push(seg);
            this.cells.set(key, list);
          }
      }
    }
  }

  /** Whether a point is on a carriageway (other than `road`'s), at about its height. */
  on(p: V3, road: string): boolean {
    for (const s of this.cells.get(cellKey(p[0], p[2])) ?? []) {
      if (s.road === road) continue;
      const [dx, dz] = [s.b[0] - s.a[0], s.b[2] - s.a[2]];
      const l2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((p[0] - s.a[0]) * dx + (p[2] - s.a[2]) * dz) / l2));
      const y = s.a[1] + (s.b[1] - s.a[1]) * t;
      if (Math.abs(y - p[1]) > 3) continue;
      if (Math.hypot(p[0] - s.a[0] - t * dx, p[2] - s.a[2] - t * dz) < s.half + 0.5) return true;
    }
    return false;
  }

  /** Whether a quarter or more of a sidewalk (sampled every 4 m) is on another road. */
  covers(line: readonly V3[], road: string): boolean {
    let on = 0;
    let all = 0;
    for (let i = 1; i < line.length; i++) {
      const [a, b] = [line[i - 1], line[i]];
      const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[2] - a[2]) / 4));
      for (let k = 0; k < n; k++) {
        const t = k / n;
        all++;
        if (this.on([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t], road)) on++;
      }
    }
    return on * 4 >= all;
  }
}
