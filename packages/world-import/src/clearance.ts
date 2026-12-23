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
 *
 * Before that, a bridge that leaves another elevated road (a ramp off a freeway deck) is brought
 * up to it: the import puts a bridge's ends on the ground, and the road it leaves may have been
 * edited to run higher. A road on the ground that joins a raised road is lifted to it in the same
 * way, for as long as it runs beside it, then comes back down to the ground (`lifted`).
 *
 * A short tunnel under other roads is a street's way under a freeway. Elevation data has no
 * bridges in it: the freeway's bank fills the street, and a ramp over it dips down to it.
 * `openUnderpasses` makes such a tunnel an ordinary road in a cut, with the roads above it on
 * decks: a ramp is raised over the street, and the street is dug down under a graded road.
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
  /** Stretches of a road on the ground brought to the height of a graded or raised road it joins, [start, end] metres. */
  lifted?: [number, number][];
  /** In a cut under other roads (an underpass, or a road dug down to one): never a deck itself. */
  dug?: boolean;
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

/** Ends of elevated roads within this height of each other meet, metres. */
const MEET = 0.5;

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

/** The most of some heights, up or down. */
const most = (heights: readonly number[]): number => Math.max(0, ...heights.map(Math.abs));
/** A road on the ground is brought to a raised one when they are more than this apart, metres. */
const LIFT = 0.8;
/** Roads that join may start beside each other this far from their junction, metres. */
const JOIN_GAP = 12;
/** Points put in along a ramp that runs on the deck it leaves, metres apart. */
const JOIN_STEP = 4;
/** A tunnel under other roads up to this long is opened as an underpass, metres. */
const MAX_UNDERPASS = 150;
/** Headroom a street is dug down to under a graded road, metres (14 ft, the least on LA's streets). */
const DUG_CLEARANCE = 4.3;
/** Steepest way back up out of a dug street, whatever its class (Hollywood's hill streets are as steep). */
const DUG_GRADE = 0.2;
/** How far along the street from an underpass its end may still be up on the freeway's bank, metres. */
const BANK_REACH = 30;
/** Roads this close to a cut's roadway stand on decks there: its ground is lowered that far out, metres. */
const CUT_REACH = 12;

/** The box around a road's centreline: [x0, z0, x1, z1]. */
function boxOf(e: RoadEdgeInfo): [number, number, number, number] {
  const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, , z] of e.points) {
    [box[0], box[1]] = [Math.min(box[0], x), Math.min(box[1], z)];
    [box[2], box[3]] = [Math.max(box[2], x), Math.max(box[3], z)];
  }
  return box;
}

/** A road's height at the end that is at `junction`. */
const endHeight = (e: RoadEdgeInfo, junction: string): number =>
  e.points[e.from === junction ? 0 : e.points.length - 1][1];

function pointAlong(e: RoadEdgeInfo, s: number): V3 {
  const k = Math.max(
    1,
    e.stations.findIndex((st) => st >= s),
  );
  const [a, b] = [e.points[k - 1], e.points[k]];
  const t = (s - e.stations[k - 1]) / (e.stations[k] - e.stations[k - 1] || 1);
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** Puts a point into a road at station `s`, unless there is one within half a metre. */
function insertAt(e: RoadEdgeInfo, s: number): void {
  const k = e.stations.findIndex((st) => st >= s);
  if (k <= 0 || Math.abs(e.stations[k] - s) < 0.5 || Math.abs(e.stations[k - 1] - s) < 0.5) return;
  e.points.splice(k, 0, pointAlong(e, s));
  e.stations.splice(k, 0, s);
}

/** Takes the humps out of a road: no point is higher than the lowest ones on both sides of it. */
function levelHumps(e: RoadEdgeInfo): void {
  const y = e.points.map((p) => p[1]);
  e.points.forEach((p, k) => (p[1] = Math.max(Math.min(...y.slice(0, k + 1)), Math.min(...y.slice(k)))));
}

/** Own-height stretches closer than this are one: the road wouldn't be down on the ground between them, metres. */
const SPAN_GAP = 24;

/** Adds the stretch from `a` to `b` to some, joined with those it touches or nearly does. */
function addSpan(spans: [number, number][], a: number, b: number): void {
  const isApart = ([c, d]: [number, number]) => d < a - SPAN_GAP || c > b + SPAN_GAP;
  const apart = spans.filter(isApart);
  const met = spans.filter((span) => !isApart(span)).flat();
  spans.splice(0, spans.length, ...apart, [Math.min(a, ...met), Math.max(b, ...met)]);
  spans.sort((p, q) => p[0] - q[0]);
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
  private readonly byJunction = new Map<string, RoadEdgeInfo[]>();
  /** Per road, the roads around it (`around`). */
  private readonly near = new Map<string, RoadEdgeInfo[]>();
  /** Per road, the box around it (`box`). */
  private readonly boxes = new Map<RoadEdgeInfo, ReturnType<typeof boxOf>>();
  readonly clashes: ClearanceClash[] = [];

  constructor(edges: Iterable<Omit<RoadEdgeInfo, 'stations'>>) {
    for (const e of edges) {
      const points = e.points.map((p): V3 => [p[0], p[1], p[2]]);
      const info = { ...e, points, stations: stations(points) };
      this.edges.set(e.id, info);
      for (const j of new Set([e.from, e.to])) this.byJunction.set(j, [...(this.byJunction.get(j) ?? []), info]);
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

  /** The other roads that share a junction with `e` (at one of its ends, or at both). */
  joining(e: RoadEdgeInfo, end?: 'from' | 'to'): RoadEdgeInfo[] {
    const ends = end ? [e[end]] : [e.from, e.to];
    const all = ends.flatMap((j) => this.byJunction.get(j) ?? []);
    return [...new Set(all)].filter((o) => o !== e);
  }

  /**
   * Whether an elevated road goes on at its own height past this end, onto another deck or a
   * graded road: its deck runs up to the junction instead of coming down to the ground.
   */
  carriesOn(e: RoadEdgeInfo, end: 'from' | 'to'): boolean {
    const y = endHeight(e, e[end]);
    return this.joining(e, end).some(
      (o) => !o.tunnel && (isElevated(o) || o.graded) && Math.abs(endHeight(o, e[end]) - y) < MEET,
    );
  }

  /** The box around a road's centreline: [x0, z0, x1, z1]. */
  box(e: RoadEdgeInfo): readonly [number, number, number, number] {
    let box = this.boxes.get(e);
    if (!box) this.boxes.set(e, (box = boxOf(e)));
    return box;
  }

  /** The roads around `e`: those whose box comes within their widths of its own. */
  around(e: RoadEdgeInfo): readonly RoadEdgeInfo[] {
    let near = this.near.get(e.id);
    if (!near) {
      const [box, reach] = [this.box(e), roadWidth(e)];
      near = [...this.edges.values()].filter((o) => {
        if (o === e || o.tunnel) return false;
        const [b, r] = [this.box(o), reach + roadWidth(o)];
        return b[0] - r < box[2] && b[2] + r > box[0] && b[1] - r < box[3] && b[3] + r > box[1];
      });
      this.near.set(e.id, near);
    }
    return near;
  }

  /** Whether (x, z) is on road `o`'s roadway, or within `margin` of it: beside it, not past its ends. */
  onRoadway(o: RoadEdgeInfo, x: number, z: number, margin = 0): boolean {
    const reach = roadWidth(o) / 2 + margin;
    const [x0, z0, x1, z1] = this.box(o);
    if (x < x0 - reach || x > x1 + reach || z < z0 - reach || z > z1 + reach) return false;
    return this.isBeside(o, [x, 0, z], reach);
  }

  /** Brings each bridge that starts or ends below the deck it joins up to it (see the module comment). */
  private joinDecks(): void {
    for (const e of this.edges.values()) {
      if (!isElevated(e) || e.graded || e.bank || e.tunnel) continue;
      for (const end of ['from', 'to'] as const) {
        const y = endHeight(e, e[end]);
        const decks = this.joining(e, end).filter((o) => !o.tunnel && (isElevated(o) || o.graded));
        const top = Math.max(...decks.map((o) => endHeight(o, e[end])));
        if (!(top > y + MEET)) continue;
        this.liftEnd(
          e,
          end,
          decks.filter((o) => endHeight(o, e[end]) > top - MEET),
          top,
        );
      }
    }
    // Again for the roads that join a lifted one, until none is left to lift.
    for (let pass = 0; pass < 4; pass++) {
      const before = [...this.edges.values()].filter((e) => e.lifted).length;
      for (const e of this.edges.values()) {
        if (isElevated(e) || e.graded || e.bank || e.tunnel || e.lifted) continue;
        for (const end of ['from', 'to'] as const) this.follow(e, end);
      }
      if ([...this.edges.values()].filter((e) => e.lifted).length === before) break;
    }
  }

  /**
   * Brings a road on the ground to the height of the graded or raised road it joins at `end` (up
   * to it, or down into its cut): level with it while it runs beside it, then back to its own
   * height at its class's grade.
   */
  private follow(e: RoadEdgeInfo, end: 'from' | 'to'): void {
    const total = e.stations[e.stations.length - 1];
    const from = (d: number) => (end === 'from' ? d : total - d);
    const raised = this.joining(e, end).filter((o) => !o.tunnel && (isElevated(o) || o.graded || o.lifted));
    const grade = (MAX_GRADE[e.roadClass] ?? DEFAULT_GRADE) * 0.9;
    /** How far each point (every `JOIN_STEP` metres from the end) is lifted. */
    let lifts: number[] = [];
    for (const o of raised) {
      const reach = (roadWidth(o) + roadWidth(e)) / 2 + 1;
      const own = [endHeight(o, e[end]) - endHeight(e, e[end])];
      // Never further than it can still come down from.
      for (let d = JOIN_STEP; d + Math.abs(own[own.length - 1]) / grade < total; d += JOIN_STEP) {
        const p = pointAlong(e, from(d));
        if (!this.isBeside(o, p, reach)) {
          // Just past the junction it may still be off the other road's end.
          if (d > JOIN_GAP) break;
          own.push(own[own.length - 1]);
          continue;
        }
        own.push(this.heightAt(o.id, p[0], p[2], p[1]) - p[1]);
      }
      if (most(own) > Math.max(LIFT, most(lifts))) lifts = own;
    }
    if (!lifts.length) return;
    const left = lifts[lifts.length - 1];
    const beside = (lifts.length - 1) * JOIN_STEP;
    const reach = beside + Math.abs(left) / grade;
    // No room to come down: it stays on the ground.
    if (reach > total) return;
    const liftAt = (d: number): number => {
      if (d >= reach) return 0;
      if (d >= beside) return left * (1 - (d - beside) / (reach - beside));
      const k = Math.floor(d / JOIN_STEP);
      return lifts[k] + (lifts[k + 1] - lifts[k]) * (d / JOIN_STEP - k);
    };
    for (let d = JOIN_STEP; d < reach; d += JOIN_STEP) insertAt(e, from(d));
    insertAt(e, from(reach));
    e.points.forEach((p, k) => (p[1] += liftAt(Math.abs(from(0) - e.stations[k]))));
    const [a, b] = [from(0), from(reach)];
    (e.lifted ??= []).push([Math.min(a, b), Math.max(a, b)]);
  }

  /** Makes each short tunnel under other roads an open underpass (see the module comment). */
  private openUnderpasses(): void {
    const opened: { e: RoadEdgeInfo; over: RoadEdgeInfo[] }[] = [];
    for (const e of this.edges.values()) {
      if (!e.tunnel || e.graded || e.stations[e.stations.length - 1] > MAX_UNDERPASS) continue;
      const over = this.around(e).filter((o) => o.layer > e.layer && this.overlap(e, o).length > 0);
      if (over.length) opened.push({ e, over });
    }
    if (!opened.length) return;
    for (const { e } of opened) {
      e.tunnel = false;
      e.lifted = [[0, e.stations[e.stations.length - 1]]];
      e.dug = true;
    }
    this.near.clear();
    const cuts = new Set(opened.map(({ e }) => e));
    // An end up on the side of the freeway's bank comes down towards the street it meets.
    for (const { e } of opened)
      for (const end of ['from', 'to'] as const)
        for (const o of this.joining(e, end)) {
          if (isElevated(o) || o.graded || o.bank || o.tunnel || cuts.has(o)) continue;
          const [y, total] = [endHeight(o, e[end]), o.stations[o.stations.length - 1]];
          const start = o.from === e[end] ? 0 : total;
          const grade = MAX_GRADE[o.roadClass] ?? DEFAULT_GRADE;
          const below = o.points
            .map((p, k) => ({ s: o.stations[k], top: p[1], d: Math.abs(o.stations[k] - start) }))
            .filter(({ top, d }) => d > 0 && d <= BANK_REACH && y - top > grade * d);
          for (const { s, top } of below) for (const dug of this.dig(o, s, top, grade)) cuts.add(dug);
        }
    // A graded road stays where it was put: the street goes down under it.
    for (const { e, over } of opened)
      for (const o of over.filter((r) => r.graded))
        for (const { s, above } of this.overlap(e, o))
          for (const dug of this.dig(e, s, above - DECK_THICKNESS - DUG_CLEARANCE)) cuts.add(dug);
    for (const { e } of opened) levelHumps(e);
    // Any other road on the ground goes up over the street.
    for (const { e, over } of opened)
      for (const o of over.filter((r) => !r.graded && !isElevated(r))) {
        const total = o.stations[o.stations.length - 1];
        for (let d = JOIN_STEP; d < total; d += JOIN_STEP) insertAt(o, d);
        const before = o.points.map((p) => p[1]);
        const crossings = this.overlap(e, o).map(({ s, onOther }) => {
          const p = pointAlong(e, s);
          return { s: onOther, need: p[1] + CLEARANCE + DECK_THICKNESS, lower: e.id, at: p };
        });
        const known = new Map(o.stations.map((s, k) => [s, before[k]]));
        this.raise(o, crossings);
        const raised = o.stations.filter((s, k) => Math.abs(o.points[k][1] - (known.get(s) ?? -Infinity)) > 0.01);
        if (raised.length) addSpan((o.lifted ??= []), raised[0], raised[raised.length - 1]);
      }
    // Every road next to a cut keeps its own height there, on a deck.
    for (const e of cuts)
      for (const o of this.around(e)) {
        if (cuts.has(o) || isElevated(o)) continue;
        const span = this.besideCut(o, e);
        if (!span) continue;
        if (o.graded) addSpan((o.decks = (o.decks ?? []).map(([a, b]) => [a, b])), ...span);
        // One that is on the ground and not over the cut stays on the ground.
        else if (o.lifted && this.overlap(e, o).length) addSpan(o.lifted, ...span);
      }
  }

  /** Every couple of metres of `e` that are on `o`'s roadway: the stations on both, and `o`'s height there. */
  private overlap(e: RoadEdgeInfo, o: RoadEdgeInfo): { s: number; onOther: number; above: number }[] {
    const out: { s: number; onOther: number; above: number }[] = [];
    const total = e.stations[e.stations.length - 1];
    if ([o.from, o.to].some((j) => j === e.from || j === e.to)) return out;
    for (let s = 0; s <= total; s += 2) {
      const p = pointAlong(e, s);
      if (!this.onRoadway(o, p[0], p[2])) continue;
      out.push({ s, onOther: this.stationAt(o.id, p[0], p[2]), above: this.heightAt(o.id, p[0], p[2], p[1]) });
    }
    return out;
  }

  /** The stretch of `o` whose roadway comes within `CUT_REACH` of the own-height stretches of `e`. */
  private besideCut(o: RoadEdgeInfo, e: RoadEdgeInfo): [number, number] | undefined {
    const reach = (roadWidth(o) + roadWidth(e)) / 2 + CUT_REACH;
    const total = o.stations[o.stations.length - 1];
    let span: [number, number] | undefined;
    for (let s = 0; s <= total; s += 2) {
      const p = pointAlong(o, s);
      const hit = this.nearest(e, p[0], p[2]);
      if (!hit) continue;
      const at = e.stations[hit.k] + (e.stations[hit.k + 1] - e.stations[hit.k]) * hit.t;
      if (!e.lifted?.some(([a, b]) => at >= a && at <= b)) continue;
      const q = pointAlong(e, at);
      if (Math.hypot(q[0] - p[0], q[2] - p[2]) < reach) span = [span?.[0] ?? s, Math.min(total, s + 2)];
    }
    return span;
  }

  /** How far a dug road is level at an end: across the junction's other roads, 0 where it just goes on. */
  private levelAt(e: RoadEdgeInfo, end: 'from' | 'to'): number {
    const roads = this.joining(e, end).filter((o) => !isElevated(o));
    return roads.length < 2 ? 0 : Math.max(...roads.map(roadWidth)) / 2 + 1;
  }

  /**
   * Brings a road on the ground down to `top` at station `s`, with the roads it joins, each as far
   * as it takes to come back up at `grade`. Returns the roads that were dug.
   */
  private dig(road: RoadEdgeInfo, station: number, limit: number, grade = DUG_GRADE): Set<RoadEdgeInfo> {
    const dug = new Set<RoadEdgeInfo>();
    const queue = [{ e: road, s: station, top: limit }];
    for (let next = queue.shift(); next; next = queue.shift()) {
      const { e, s, top } = next;
      if (this.heightAlong(e, s) < top - 0.01) continue;
      const total = e.stations[e.stations.length - 1];
      for (let d = JOIN_STEP; d < total; d += JOIN_STEP) insertAt(e, d);
      insertAt(e, s);
      // Level across a crossroads: a side street would meet a slope there with a ledge.
      const [a, b] = [this.levelAt(e, 'from'), total - this.levelAt(e, 'to')];
      const run = (at: number) => (a < b ? Math.min(b, Math.max(a, at)) : at);
      for (const at of [a, b]) insertAt(e, at);
      let span: [number, number] | undefined;
      e.points.forEach((p, k) => {
        const y = top + grade * Math.abs(run(e.stations[k]) - run(s));
        if (p[1] <= y + 1e-6) return;
        p[1] = y;
        span = [span?.[0] ?? e.stations[k], e.stations[k]];
      });
      if (!span) continue;
      dug.add(e);
      e.dug = true;
      addSpan((e.lifted ??= []), ...span);
      for (const end of ['from', 'to'] as const) {
        if (span[end === 'from' ? 0 : 1] !== (end === 'from' ? 0 : total)) continue;
        const y = endHeight(e, e[end]);
        for (const o of this.joining(e, end))
          if (!isElevated(o) && !o.graded && !o.bank && !o.tunnel)
            queue.push({ e: o, s: o.from === e[end] ? 0 : o.stations[o.stations.length - 1], top: y });
      }
    }
    return dug;
  }

  /**
   * Lifts one end of a bridge to `top`: level with the deck it leaves for as long as it runs
   * on it, then an even grade to its other end. Left alone when that would be too steep.
   */
  private liftEnd(e: RoadEdgeInfo, end: 'from' | 'to', decks: RoadEdgeInfo[], top: number): void {
    const total = e.stations[e.stations.length - 1];
    /** Station of the point `d` metres from the lifted end. */
    const from = (d: number) => (end === 'from' ? d : total - d);
    const other = e.points[end === 'from' ? e.points.length - 1 : 0][1];
    // How far it runs on one of the decks, and that deck's height there.
    let split = 0;
    let deck: RoadEdgeInfo | undefined;
    for (const o of decks) {
      const reach = (roadWidth(o) + roadWidth(e)) / 2;
      let d = 0;
      while (d + JOIN_STEP < total && this.isBeside(o, pointAlong(e, from(d + JOIN_STEP)), reach)) d += JOIN_STEP;
      if (d > split) [split, deck] = [d, o];
    }
    const heightOn = (d: number): number => {
      if (!deck || d === 0) return top;
      const p = pointAlong(e, from(d));
      return this.heightAt(deck.id, p[0], p[2], top);
    };
    const leave = heightOn(split);
    if (Math.abs(leave - other) / (total - split) > (MAX_GRADE[e.roadClass] ?? DEFAULT_GRADE)) return;
    for (let d = JOIN_STEP; d <= split; d += JOIN_STEP) insertAt(e, from(d));
    e.points.forEach((p, k) => {
      const d = end === 'from' ? e.stations[k] : total - e.stations[k];
      p[1] = d <= split ? heightOn(d) : leave + ((other - leave) * (d - split)) / (total - split);
    });
  }

  /** Whether a point is beside road `o` (not past its ends), within `reach` of its centreline. */
  private isBeside(o: RoadEdgeInfo, p: V3, reach: number): boolean {
    const hit = this.nearest(o, p[0], p[2]);
    if (!hit || (hit.k === 0 && hit.t === 0) || (hit.k === o.points.length - 2 && hit.t === 1)) return false;
    const [a, b] = [o.points[hit.k], o.points[hit.k + 1]];
    return Math.hypot(a[0] + (b[0] - a[0]) * hit.t - p[0], a[2] + (b[2] - a[2]) * hit.t - p[2]) < reach;
  }

  /**
   * Raises elevated decks over the roads they cross (see the module comment). Each
   * crossing is solved against the lower road's height there; repeated calls change
   * nothing more.
   */
  solveClearance(): void {
    this.clashes.length = 0;
    this.joinDecks();
    this.openUnderpasses();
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
    for (const c of crossings) insertAt(e, c.s);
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

  /** A road's solved height at station `s` (its ends' beyond them). */
  heightAlong(e: RoadEdgeInfo, s: number): number {
    const found = e.stations.findIndex((st) => st >= s);
    const k = found < 0 ? e.stations.length - 1 : Math.max(1, found);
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
