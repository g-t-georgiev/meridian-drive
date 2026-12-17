/**
 * Road runs: a chain of connected road edges that reads as one road (a freeway carriageway
 * split by OSM into a bridge and its approaches, say), so one height profile can be edited
 * across all of them. A freeway clash is rarely fixable on the short bridge edge alone: its
 * ends stay on the approaches' ground, so the deck can't rise enough over a short span. A
 * run profile lifts the approaches too, on embankments (earthworks.ts), and the deck clears.
 *
 * - `findRun` follows a road through its junctions while the way on is clear: the same road
 *   class, travel in the same direction for one-way roads, and the straightest continuation,
 *   turning less than `MAX_TURN`.
 * - `runProfileFor` cuts a run's profile (s along the run) into each edge's own profile (s
 *   along that edge, from its `from` junction), sampled densely enough that every edge
 *   follows the run's curve and the edges meet without a kink.
 * - `clearanceProfile` proposes a run profile that clears given crossings at the road class's
 *   grade, keeping the run's ends where they are, and stays under the decks that cross over
 *   the run (lifting a road must not take the headroom from the bridge above it).
 */
import { MAX_GRADE, monotoneCubic, simplifyPolyline } from './overlay.ts';
import type { RoadClass } from './tags.ts';

type P2 = [number, number];

/** Sharpest turn between consecutive edges of a run, radians (about 35 degrees). */
export const MAX_TURN = 0.6;
/** Longest run `findRun` builds, metres. */
export const MAX_RUN_LENGTH = 4000;
/** Spacing of the samples an edge's slice of a run profile gets, metres. */
const SLICE_STEP = 10;
/** Length of the vertical curves a clearance profile's corners are rounded into, metres. */
const ROUNDING = 30;

/** One edge of a run and whether the run goes along it backwards (from its `to` end). */
export interface RunStep {
  id: string;
  reversed: boolean;
}

/** What `findRun` needs of an edge: its ends, its class, one-way or not, its x, z line. */
export interface RunEdge {
  id: string;
  from: string;
  to: string;
  roadClass: string;
  lanesBackward: number;
  /** x, z points from `from` to `to` (x, y, z points work too: y is skipped). */
  points: readonly (readonly number[])[];
}

const xz = (p: readonly number[]): P2 => (p.length >= 3 ? [p[0], p[2]] : [p[0], p[1]]);

function lineLength(points: readonly (readonly number[])[]): number {
  let s = 0;
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [xz(points[i - 1]), xz(points[i])];
    s += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return s;
}

/** Unit direction of travel leaving (`out`) or arriving at (`!out`) the run step's junction. */
function heading(e: RunEdge, reversed: boolean, out: boolean): P2 {
  const pts = reversed ? [...e.points].reverse() : e.points;
  // A few metres in, past any tiny end segment.
  const [a, b] = out
    ? [xz(pts[0]), xz(pts[Math.min(pts.length - 1, 2)])]
    : [xz(pts[Math.max(0, pts.length - 3)]), xz(pts[pts.length - 1])];
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  return [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
}

/**
 * The run through edge `start`, in order from one end to the other, `start` included. One
 * way roads run in their direction of travel.
 */
export function findRun(edges: Iterable<RunEdge>, start: string): RunStep[] {
  const byId = new Map<string, RunEdge>();
  const at = new Map<string, RunEdge[]>();
  for (const e of edges) {
    byId.set(e.id, e);
    for (const j of [e.from, e.to]) at.set(j, [...(at.get(j) ?? []), e]);
  }
  const first = byId.get(start);
  if (!first) return [];
  const used = new Set([start]);
  let length = lineLength(first.points);
  const oneWay = (e: RunEdge) => e.lanesBackward === 0;

  /** The next step on from the end of `step` (forwards), or before its start (backwards). */
  const next = (step: RunStep, forwards: boolean): RunStep | undefined => {
    const e = byId.get(step.id)!;
    const junction = forwards !== step.reversed ? e.to : e.from;
    const dir = heading(e, step.reversed, !forwards);
    let best: RunStep | undefined;
    let bestTurn = MAX_TURN;
    for (const c of at.get(junction) ?? []) {
      if (used.has(c.id) || c.roadClass !== e.roadClass || c.from === c.to) continue;
      // Going forwards the next edge leaves the junction; backwards the previous one arrives.
      const reversed = forwards ? c.to === junction : c.from === junction;
      if (oneWay(c) && reversed) continue;
      const d = heading(c, reversed, forwards);
      const turn = Math.acos(Math.max(-1, Math.min(1, dir[0] * d[0] + dir[1] * d[1])));
      if (turn < bestTurn) [best, bestTurn] = [{ id: c.id, reversed }, turn];
    }
    return best;
  };

  const run: RunStep[] = [{ id: start, reversed: false }];
  for (const forwards of [true, false]) {
    for (;;) {
      const step = next(forwards ? run[run.length - 1] : run[0], forwards);
      if (!step) break;
      const len = lineLength(byId.get(step.id)!.points);
      if (length + len > MAX_RUN_LENGTH) break;
      length += len;
      used.add(step.id);
      if (forwards) run.push(step);
      else run.unshift(step);
    }
  }
  // A two-way road picked up in the middle runs whichever way it was drawn; keep the start
  // edge's own direction for one-way roads (it always is: one-way steps are never reversed).
  return run;
}

/** Where each step of a run starts along it, and the run's total length. */
export function runStations(lengths: readonly number[]): { offsets: number[]; total: number } {
  const offsets: number[] = [];
  let total = 0;
  for (const len of lengths) {
    offsets.push(total);
    total += len;
  }
  return { offsets, total };
}

/**
 * The part of a run profile (s along the run) on one edge of it, as that edge's own profile
 * (s along the edge from its `from` junction): the run's curve sampled every `SLICE_STEP`
 * metres and at both ends, with the run's control points that fall on the edge kept exactly.
 */
export function runProfileFor(profile: readonly P2[], offset: number, length: number, reversed: boolean): P2[] {
  if (!profile.length || !(length > 0)) return [];
  const y = monotoneCubic(profile.map((p): P2 => [p[0], p[1]]));
  const at = new Set<number>();
  const steps = Math.max(1, Math.ceil(length / SLICE_STEP));
  for (let k = 0; k <= steps; k++) at.add((length * k) / steps);
  for (const [s] of profile) if (s > offset && s < offset + length) at.add(s - offset);
  const r = (v: number, d: number) => Math.round(v * d) / d;
  return [...at]
    .sort((a, b) => a - b)
    .map((local): P2 => [r(reversed ? length - local : local, 100), r(y(offset + local), 100)])
    .sort((a, b) => a[0] - b[0]);
}

/** A crossing a run must clear: s along the run, and the road-surface height it needs there. */
export interface RunCrossing {
  s: number;
  need: number;
}

/** A deck over the run: s along the run, and the highest its road surface may be there. */
export interface RunCeiling {
  s: number;
  max: number;
}

/**
 * Where two x, z polylines cross: the distance along each (their own stations) at every
 * crossing. Points may be x, y, z (y is skipped).
 */
export function crossings(a: readonly (readonly number[])[], b: readonly (readonly number[])[]): [number, number][] {
  const out: [number, number][] = [];
  const box = (pts: readonly (readonly number[])[]) => {
    const p = pts.map(xz);
    return [
      Math.min(...p.map((q) => q[0])),
      Math.min(...p.map((q) => q[1])),
      Math.max(...p.map((q) => q[0])),
      Math.max(...p.map((q) => q[1])),
    ];
  };
  const [ba, bb] = [box(a), box(b)];
  if (ba[0] > bb[2] || bb[0] > ba[2] || ba[1] > bb[3] || bb[1] > ba[3]) return out;
  let sa = 0;
  for (let i = 0; i + 1 < a.length; i++) {
    const [p0, p1] = [xz(a[i]), xz(a[i + 1])];
    const la = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    let sb = 0;
    for (let j = 0; j + 1 < b.length; j++) {
      const [q0, q1] = [xz(b[j]), xz(b[j + 1])];
      const lb = Math.hypot(q1[0] - q0[0], q1[1] - q0[1]);
      const [rx, rz, sx, sz] = [p1[0] - p0[0], p1[1] - p0[1], q1[0] - q0[0], q1[1] - q0[1]];
      const den = rx * sz - rz * sx;
      if (Math.abs(den) > 1e-9) {
        const [dx, dz] = [q0[0] - p0[0], q0[1] - p0[1]];
        const t = (dx * sz - dz * sx) / den;
        const u = (dx * rz - dz * rx) / den;
        if (t >= 0 && t < 1 && u >= 0 && u < 1) out.push([sa + t * la, sb + u * lb]);
      }
      sb += lb;
    }
    sa += la;
  }
  return out;
}

/**
 * A run profile that clears `crossings`: the run's current heights (`heights`, (s, y) along
 * it), raised to each crossing's need over `flat` metres either side, easing back at
 * `grade` (a little under the class's limit, so the smooth curve through the points stays
 * within it) and meeting the run's ends where they are. Simplified to a handful of points.
 */
export function clearanceProfile(
  heights: readonly P2[],
  needs: readonly RunCrossing[],
  roadClass: string,
  ceilings: readonly RunCeiling[] = [],
  flat = 8 + ROUNDING / 2,
): P2[] {
  if (heights.length < 2) return [];
  const grade = 0.95 * (MAX_GRADE[roadClass as RoadClass] ?? 0.12);
  const [s0, y0] = heights[0];
  const [s1, y1] = heights[heights.length - 1];
  const lift = (s: number) => {
    let need = -Infinity;
    for (const c of needs) need = Math.max(need, c.need - grade * Math.max(0, Math.abs(s - c.s) - flat));
    for (const c of ceilings) need = Math.min(need, c.max + grade * Math.max(0, Math.abs(s - c.s) - flat));
    return Math.min(need, y0 + grade * (s - s0), y1 + grade * (s1 - s));
  };
  // Dense samples (every 2 m and at every input point), then fewest points within 5 cm.
  const at = new Set<number>(heights.map((p) => p[0]));
  for (let s = s0; s < s1; s += 2) at.add(s);
  for (const c of [...needs, ...ceilings])
    for (const d of [-flat, 0, flat]) if (c.s + d > s0 && c.s + d < s1) at.add(c.s + d);
  const base = monotoneCubic(heights.map((p): P2 => [p[0], p[1]]));
  const dense = [...at].sort((a, b) => a - b).map((s) => ({ x: s, z: Math.max(base(s), lift(s)) }));
  // Smooth to the grade: the least profile at or above that never climbs or falls faster
  // than it (bumps in the ground data fill in), then back under the ends and the decks over
  // it (a steep spot there becomes a cut).
  for (let i = 1; i < dense.length; i++)
    dense[i].z = Math.max(dense[i].z, dense[i - 1].z - grade * (dense[i].x - dense[i - 1].x));
  for (let i = dense.length - 2; i >= 0; i--)
    dense[i].z = Math.max(dense[i].z, dense[i + 1].z - grade * (dense[i + 1].x - dense[i].x));
  const cap = (s: number) => {
    let c = Math.min(y0 + grade * (s - s0), y1 + grade * (s1 - s));
    for (const d of ceilings) c = Math.min(c, d.max + grade * Math.max(0, Math.abs(s - d.s) - flat));
    return c;
  };
  for (const p of dense) p.z = Math.max(Math.min(p.z, cap(p.x)), lift(p.x));
  // Round the corners into vertical curves (a moving average over `ROUNDING` metres), so the
  // smooth curve the world build draws through the points stays within the grade; the
  // plateau over each crossing is wider than the window, so its height is kept.
  const half = ROUNDING / 2;
  const sum = [0];
  for (let i = 1; i < dense.length; i++)
    sum.push(sum[i - 1] + ((dense[i].z + dense[i - 1].z) / 2) * (dense[i].x - dense[i - 1].x));
  const integral = (s: number) => {
    let i = 1;
    while (i < dense.length - 1 && dense[i].x < s) i++;
    const [a, b] = [dense[i - 1], dense[i]];
    const t = Math.max(0, Math.min(1, (s - a.x) / (b.x - a.x || 1)));
    const z = a.z + (b.z - a.z) * t;
    return sum[i - 1] + ((a.z + z) / 2) * (s - a.x);
  };
  const smooth = dense.map((p, i) => {
    if (i === 0 || i === dense.length - 1) return { ...p };
    const [lo, hi] = [Math.max(s0, p.x - half), Math.min(s1, p.x + half)];
    return { x: p.x, z: hi > lo ? (integral(hi) - integral(lo)) / (hi - lo) : p.z };
  });
  const r = (v: number, d: number) => Math.round(v * d) / d;
  return simplifyPolyline(smooth, 0.02).map((p): P2 => [r(p.x, 10), r(p.z, 100)]);
}
