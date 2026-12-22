/**
 * Race routes on the road graph: a course's road chain as one path in driving order (for the
 * off-route reset and the wrong-way warning), the shortest chain between two roads (the
 * editor's route tool), and gates laid out along a route (the editor's auto-gates).
 */
import { roadWidth, type RoadEdgeInfo } from './clearance.ts';
import type { Gate } from './course.ts';

type P2 = [number, number];

/** What the route code needs of the road network. */
export interface RouteRoads {
  edge(id: string): RoadEdgeInfo | undefined;
  all(): Iterable<RoadEdgeInfo>;
}

/** Where a point is against a route: how far along and off it, and the way to drive there. */
export interface RouteProjection {
  /** Distance along the route, metres. */
  s: number;
  /** Distance from the route's centreline, metres. */
  distance: number;
  /** Half the road's width there, metres. */
  halfWidth: number;
  /** Direction of travel there (unit x, z). */
  dir: P2;
}

/**
 * Which way each road of a chain is driven: forwards (from its `from` node to its `to`) or
 * backwards, from how it joins the next (the first) or the one before (the rest).
 */
export function chainDirections(roads: RouteRoads, route: readonly string[]): boolean[] {
  const edges = route.map((id) => roads.edge(id));
  const out: boolean[] = [];
  let exit: string | undefined;
  edges.forEach((e, i) => {
    if (!e) {
      out.push(true);
      exit = undefined;
      return;
    }
    let forward: boolean;
    if (exit !== undefined && (e.from === exit || e.to === exit)) forward = e.from === exit;
    else {
      const next = edges[i + 1];
      forward = !next || next.from === e.to || next.to === e.to;
    }
    out.push(forward);
    exit = forward ? e.to : e.from;
  });
  return out;
}

/** The node a chain ends at (where its last road is left), if its roads are known. */
export function chainEnd(roads: RouteRoads, route: readonly string[]): string | undefined {
  if (!route.length) return undefined;
  const e = roads.edge(route[route.length - 1]);
  if (!e) return undefined;
  return chainDirections(roads, route)[route.length - 1] ? e.to : e.from;
}

/** The node a chain starts from. */
export function chainStart(roads: RouteRoads, route: readonly string[]): string | undefined {
  const e = route.length ? roads.edge(route[0]) : undefined;
  if (!e) return undefined;
  return chainDirections(roads, route)[0] ? e.from : e.to;
}

/** A course's road chain as one path in driving order. */
export class RoutePath {
  readonly points: P2[] = [];
  readonly stations: number[] = [];
  /** Half the road's width at each point. */
  readonly halfWidths: number[] = [];
  /** The road's own height at each point. */
  readonly heights: number[] = [];
  /** Distance along the route where each road begins. */
  readonly joins: number[] = [];
  /** Road ids of the chain that the network doesn't have (edited away). */
  readonly missing: string[] = [];
  readonly length: number;
  /** Whether the chain ends where it starts (a circuit). */
  readonly closed: boolean;

  constructor(roads: RouteRoads, route: readonly string[]) {
    const dirs = chainDirections(roads, route);
    route.forEach((id, i) => {
      const e = roads.edge(id);
      if (!e) {
        this.missing.push(id);
        return;
      }
      const half = roadWidth(e) / 2;
      const pts = e.points.map((p) => [...p]);
      if (!dirs[i]) pts.reverse();
      this.joins.push(this.stations.length ? this.stations[this.stations.length - 1] : 0);
      for (const p of pts) {
        const last = this.points[this.points.length - 1];
        const d = last ? Math.hypot(p[0] - last[0], p[2] - last[1]) : 0;
        if (last && d < 0.01) continue;
        this.points.push([p[0], p[2]]);
        this.heights.push(p[1]);
        this.stations.push(last ? this.stations[this.stations.length - 1] + d : 0);
        this.halfWidths.push(half);
      }
    });
    this.length = this.stations.length ? this.stations[this.stations.length - 1] : 0;
    const start = chainStart(roads, route);
    this.closed = route.length > 1 && start !== undefined && start === chainEnd(roads, route);
  }

  get empty(): boolean {
    return this.points.length < 2;
  }

  /**
   * The nearest point of the route to (x, z). With `around`, only within `reach` metres along the
   * route of station `s`: where two stretches run side by side or cross, the one being driven.
   */
  project(x: number, z: number, around?: { s: number; reach: number }): RouteProjection {
    let best: RouteProjection = { s: 0, distance: Infinity, halfWidth: 0, dir: [0, 1] };
    for (let k = 0; k + 1 < this.points.length; k++) {
      if (around && !this.within(k, around.s, around.reach)) continue;
      const [a, b] = [this.points[k], this.points[k + 1]];
      const [dx, dz] = [b[0] - a[0], b[1] - a[1]];
      const len2 = dx * dx + dz * dz;
      const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / len2)) : 0;
      const d = Math.hypot(a[0] + dx * t - x, a[1] + dz * t - z);
      if (d < best.distance) {
        const len = Math.sqrt(len2) || 1;
        best = {
          s: this.stations[k] + (this.stations[k + 1] - this.stations[k]) * t,
          distance: d,
          halfWidth: this.halfWidths[k] + (this.halfWidths[k + 1] - this.halfWidths[k]) * t,
          dir: [dx / len, dz / len],
        };
      }
    }
    return best;
  }

  /** Whether the stretch from point `k` to the next is within `reach` of station `s` (round the join of a circuit). */
  private within(k: number, s: number, reach: number): boolean {
    const [a, b] = [this.stations[k], this.stations[k + 1]];
    return (this.closed ? [-this.length, 0, this.length] : [0]).some(
      (turn) => b + turn >= s - reach && a + turn <= s + reach,
    );
  }

  /** The point `s` metres along the route, its direction of travel and the road's half width. */
  at(s: number): { at: P2; dir: P2; halfWidth: number } {
    const n = this.points.length;
    if (n < 2) return { at: this.points[0] ?? [0, 0], dir: [0, 1], halfWidth: this.halfWidths[0] ?? 4 };
    s = Math.max(0, Math.min(this.length, s));
    let k = 0;
    while (k < n - 2 && this.stations[k + 1] < s) k++;
    const [a, b] = [this.points[k], this.points[k + 1]];
    const span = this.stations[k + 1] - this.stations[k] || 1;
    const t = (s - this.stations[k]) / span;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return {
      at: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t],
      dir: [(b[0] - a[0]) / len, (b[1] - a[1]) / len],
      halfWidth: this.halfWidths[k] + (this.halfWidths[k + 1] - this.halfWidths[k]) * t,
    };
  }

  /** How much the route turns over `span` metres either side of `s`, radians (0 = straight). */
  turnAt(s: number, span = 20): number {
    const [a, b] = [this.at(s - span).dir, this.at(s + span).dir];
    return Math.abs(Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]));
  }
}

/** The roads meeting at each node. */
function nodeRoads(roads: RouteRoads): Map<string, RoadEdgeInfo[]> {
  const out = new Map<string, RoadEdgeInfo[]>();
  for (const e of roads.all())
    for (const n of [e.from, e.to]) {
      const list = out.get(n);
      if (list) list.push(e);
      else out.set(n, [e]);
    }
  return out;
}

/**
 * The shortest chain of roads from node `from` that ends with road `to` (driven in whichever
 * direction reaches it first). Undefined when `to` can't be reached.
 */
export function shortestRoute(roads: RouteRoads, from: string, to: string): string[] | undefined {
  const target = roads.edge(to);
  if (!target) return undefined;
  if (target.from === from || target.to === from) return [to];
  const at = nodeRoads(roads);
  const dist = new Map<string, number>([[from, 0]]);
  const prev = new Map<string, { node: string; edge: string }>();
  const done = new Set<string>();
  // A plain Dijkstra; road graphs are small enough (thousands of nodes) for a linear pick.
  const open = new Set<string>([from]);
  while (open.size) {
    let node = '';
    let best = Infinity;
    for (const n of open) {
      const d = dist.get(n)!;
      if (d < best || (d === best && n < node)) [node, best] = [n, d];
    }
    open.delete(node);
    if (done.has(node)) continue;
    done.add(node);
    if (node === target.from || node === target.to) {
      const chain = [to];
      for (let n = node; n !== from;) {
        const p = prev.get(n)!;
        chain.unshift(p.edge);
        n = p.node;
      }
      return chain;
    }
    for (const e of at.get(node) ?? []) {
      if (e.id === to) continue;
      const other = e.from === node ? e.to : e.from;
      const d = best + (e.stations[e.stations.length - 1] ?? 0);
      if (d < (dist.get(other) ?? Infinity)) {
        dist.set(other, d);
        prev.set(other, { node, edge: e.id });
        open.add(other);
      }
    }
  }
  return undefined;
}

/**
 * Adds road `id` to a chain: directly when it joins the chain's end, otherwise by the
 * shortest way there. Unchanged when it can't be reached.
 */
export function extendRoute(roads: RouteRoads, route: readonly string[], id: string): string[] {
  if (!roads.edge(id)) return [...route];
  if (!route.length) return [id];
  if (route[route.length - 1] === id) return [...route];
  const end = chainEnd(roads, route);
  const way = end === undefined ? undefined : shortestRoute(roads, end, id);
  return way ? [...route, ...way] : [...route];
}

/**
 * A route whose roads were cut in two (a split, or a junction added on them), on the roads
 * as they are now: each cut road becomes its pieces, in driving order, and the pieces of a
 * piece cut again in turn. `pieces` maps a cut road to its two pieces in its own direction
 * (`splitPieces` makes it from the world's edits). Which way a cut road was driven is read
 * from the roads around it on the route; for a route of one road, from `start`, the point the
 * route starts nearest to. Roads that are neither here nor cut stay as they were.
 */
export function remapRoute(
  roads: RouteRoads,
  route: readonly string[],
  pieces: ReadonlyMap<string, readonly [string, string]>,
  start?: P2,
): string[] {
  // Each road as the chain of roads it is now, in its own direction.
  const expand = (id: string, depth = 0): string[] => {
    const p = roads.edge(id) ? undefined : pieces.get(id);
    if (!p || depth > 64) return [id];
    return [...expand(p[0], depth + 1), ...expand(p[1], depth + 1)];
  };
  const chains = route.map((id) => expand(id));
  if (chains.every((c) => c.length === 1)) return [...route];
  // The two ends of a chain (its first road's start and its last road's end, as built).
  const ends = (chain: string[]): [string, string] | undefined => {
    const [a, b] = [roads.edge(chain[0]), roads.edge(chain[chain.length - 1])];
    return a && b ? [a.from, b.to] : undefined;
  };
  const nodes = (id: string): string[] => {
    const e = roads.edge(id);
    return e ? [e.from, e.to] : [];
  };
  const touches = (chain: string[], node: string | undefined): boolean =>
    node !== undefined && chain.some((id) => nodes(id).includes(node));
  const out: string[][] = [];
  chains.forEach((chain, i) => {
    if (chain.length === 1) {
      out.push(chain);
      return;
    }
    const e = ends(chain);
    let forward = true;
    if (e) {
      const before = out[i - 1];
      const after = chains[i + 1];
      if (before) {
        // The end it shares with the road before is where it is entered.
        const shared = before.flatMap(nodes);
        forward = shared.includes(e[0]) || !shared.includes(e[1]);
      } else if (after) forward = touches(after, e[1]) || !touches(after, e[0]);
      else if (start) {
        const [a, b] = [roads.edge(chain[0])!, roads.edge(chain[chain.length - 1])!];
        const d = (p: number[]) => Math.hypot(p[0] - start[0], p[2] - start[1]);
        forward = d(a.points[0]) <= d(b.points[b.points.length - 1]);
      }
    }
    out.push(forward ? chain : [...chain].reverse());
  });
  return out.flat();
}

export interface AutoGateOptions {
  /** Most distance between gates, metres (default 400). */
  every?: number;
  /** Least distance between gates, metres (default 60). */
  minGap?: number;
}

/** A course laid out along a route: the start pose, the gates and whether it's a circuit. */
export interface AutoCourse {
  kind: 'sprint' | 'circuit';
  start: { at: P2; yaw: number };
  gates: Gate[];
}

/** Turn at a junction that gets a gate after it, radians. */
const JUNCTION_TURN = (25 * Math.PI) / 180;
/** Gentlest bend where a spacing gate is a checkpoint rather than a sector, radians. */
const STRAIGHT = (10 * Math.PI) / 180;
const MARGIN = 3;

const round = (v: number, k = 10) => Math.round(v * k) / k;

/**
 * Gates along a route:
 *
 * - a checkpoint just past every junction where the route turns off (where another road
 *   carries on, so a driver could go the wrong way);
 * - a checkpoint in the middle of every stretch that could be cut: two points of the route
 *   close together across open ground but far apart along it;
 * - then a gate wherever more than `every` metres would be left between gates: a sector on
 *   straights, a checkpoint on bends;
 * - the finish at the end (a circuit: its first gate on the start line).
 */
export function autoGates(roads: RouteRoads, route: readonly string[], options: AutoGateOptions = {}): AutoCourse {
  const every = options.every ?? 400;
  const minGap = options.minGap ?? 60;
  const path = new RoutePath(roads, route);
  if (path.empty) throw new Error('the route has no roads');
  const len = path.length;
  const circuit = path.closed;
  const first = Math.min(15, len / 4);
  const finish = circuit ? first : Math.max(first + 1, len - 5);
  type Pick = { s: number; kind: 'checkpoint' | 'sector'; fixed: boolean };
  const picks: Pick[] = [{ s: finish, kind: 'checkpoint', fixed: true }];
  const add = (s: number, kind: Pick['kind'], fixed = false) => {
    if (s <= first + 1 || s >= len - 1) return;
    if (picks.some((p) => Math.abs(p.s - s) < minGap)) return;
    picks.push({ s, kind, fixed });
  };

  // Turn-offs: junctions on the route where it turns and other roads carry on.
  const degree = nodeRoads(roads);
  const dirs = chainDirections(roads, route);
  route.forEach((id, i) => {
    if (i === 0) return;
    const e = roads.edge(id);
    if (!e) return;
    const node = dirs[i] ? e.from : e.to;
    const s = path.joins[i];
    if ((degree.get(node)?.length ?? 0) >= 3 && path.turnAt(s, 15) > JUNCTION_TURN) add(s + 15, 'checkpoint', true);
  });

  // Shortcuts: points close in space but far apart along the route.
  const step = 20;
  const samples: { s: number; p: P2 }[] = [];
  for (let s = 0; s <= len; s += step) samples.push({ s, p: path.at(s).at });
  const cuts: [number, number][] = [];
  for (let i = 0; i < samples.length; i++)
    for (let j = i + 1; j < samples.length; j++) {
      const along = samples[j].s - samples[i].s;
      if (along < 150) continue;
      const [a, b] = [samples[i].p, samples[j].p];
      const across = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (across < 200 && across < 0.35 * along) cuts.push([samples[i].s, samples[j].s]);
    }
  cuts.sort((x, y) => x[1] - x[0] - (y[1] - y[0]));
  for (const [a, b] of cuts)
    if (!picks.some((p) => p.s > a + 10 && p.s < b - 10 && p.kind === 'checkpoint'))
      add((a + b) / 2, 'checkpoint', true);

  // Spacing: no more than `every` metres without a gate.
  picks.sort((a, b) => a.s - b.s);
  const stops = [first, ...picks.map((p) => p.s).filter((s) => s > first)];
  if (!circuit) stops.push(len);
  else stops.push(len + first);
  for (let k = 0; k + 1 < stops.length; k++) {
    const gap = stops[k + 1] - stops[k];
    const n = Math.ceil(gap / every);
    for (let m = 1; m < n; m++) {
      const s = (stops[k] + (gap * m) / n) % (circuit ? len : Infinity);
      add(s, path.turnAt(s) < STRAIGHT ? 'sector' : 'checkpoint');
    }
  }
  // In driving order (a circuit's start/finish line, the nearest the start, comes first).
  picks.sort((a, b) => a.s - b.s);

  const gates = picks.map((p): Gate => {
    const at = path.at(p.s);
    const width = 2 * at.halfWidth + 2 * MARGIN + (p.kind === 'sector' ? 8 : 0);
    const gate: Gate = {
      at: [round(at.at[0]), round(at.at[1])],
      heading: round(Math.atan2(at.dir[0], at.dir[1]), 1e4),
      width: Math.ceil(width),
    };
    if (p.kind === 'sector') gate.kind = 'sector';
    return gate;
  });
  const start = path.at(circuit ? Math.max(0, first - 10) : Math.min(5, len / 4));
  return {
    kind: circuit ? 'circuit' : 'sprint',
    start: { at: [round(start.at[0]), round(start.at[1])], yaw: round(Math.atan2(start.dir[0], start.dir[1]), 1e4) },
    gates,
  };
}
