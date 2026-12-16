/**
 * Picking in 3D on the CPU: where a ray from the eye meets the ground (marched over the
 * finest loaded height data, then refined), which road it passes closest to (in 3D, so
 * bridge decks pick over what runs under them), and which building it enters.
 */
import { roadWidth, type RoadNetwork, type TileData } from '@meridian/world-import/browser';
import type { Ray } from './camera.ts';

type P3 = [number, number, number];

export const at = (r: Ray, t: number): P3 => [
  r.origin[0] + r.dir[0] * t,
  r.origin[1] + r.dir[1] * t,
  r.origin[2] + r.dir[2] * t,
];

/** Where the ray first meets the ground (`heightAt`), or undefined within `maxT`. */
export function rayGround(r: Ray, heightAt: (x: number, z: number) => number, maxT = 80_000): P3 | undefined {
  const above = (t: number) => {
    const p = at(r, t);
    return p[1] - heightAt(p[0], p[2]);
  };
  let t0 = 0;
  let h0 = above(0);
  if (h0 < 0) return at(r, 0);
  // Steps grow with distance (and with the height above ground) so long rays stay cheap.
  while (t0 < maxT) {
    const step = Math.max(0.5, Math.min(h0 * 0.5, 200), t0 * 0.004);
    const t1 = t0 + step;
    const h1 = above(t1);
    if (h1 <= 0) {
      let [lo, hi] = [t0, t1];
      for (let i = 0; i < 30; i++) {
        const mid = (lo + hi) / 2;
        if (above(mid) > 0) lo = mid;
        else hi = mid;
      }
      return at(r, hi);
    }
    [t0, h0] = [t1, h1];
  }
  return undefined;
}

/** Closest distance between the ray and segment a-b, and the ray parameter there. */
export function raySegment(r: Ray, a: P3, b: P3): { d: number; t: number } {
  const u = r.dir;
  const v: P3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const w: P3 = [r.origin[0] - a[0], r.origin[1] - a[1], r.origin[2] - a[2]];
  const dot = (p: P3, q: P3) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
  const [A, B, C, D, E] = [dot(u, u), dot(u, v), dot(v, v), dot(u, w), dot(v, w)];
  const den = A * C - B * B;
  let s = den > 1e-12 ? Math.min(1, Math.max(0, (A * E - B * D) / den)) : 0;
  let t = (B * s - D) / A;
  if (t < 0) {
    t = 0;
    s = C > 0 ? Math.min(1, Math.max(0, E / C)) : 0;
  }
  const p = at(r, t);
  const q: P3 = [a[0] + v[0] * s, a[1] + v[1] * s, a[2] + v[2] * s];
  return { d: Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]), t };
}

/** A grid of road segments by 64 m cell, for picking among thousands of edges. */
export class RoadIndex {
  private readonly cells = new Map<string, { id: string; a: P3; b: P3; half: number }[]>();
  static readonly CELL = 64;

  constructor(network: RoadNetwork, ids: Iterable<string>) {
    for (const id of ids) {
      const e = network.edge(id);
      if (!e || e.tunnel) continue;
      const half = roadWidth(e) / 2;
      for (let i = 0; i + 1 < e.points.length; i++) {
        const [a, b] = [e.points[i], e.points[i + 1]];
        const seg = { id, a: a as P3, b: b as P3, half };
        const [cx0, cx1] = [
          Math.floor(Math.min(a[0], b[0]) / RoadIndex.CELL),
          Math.floor(Math.max(a[0], b[0]) / RoadIndex.CELL),
        ];
        const [cz0, cz1] = [
          Math.floor(Math.min(a[2], b[2]) / RoadIndex.CELL),
          Math.floor(Math.max(a[2], b[2]) / RoadIndex.CELL),
        ];
        for (let cz = cz0; cz <= cz1; cz++)
          for (let cx = cx0; cx <= cx1; cx++) {
            const k = `${cx}_${cz}`;
            const list = this.cells.get(k) ?? [];
            list.push(seg);
            this.cells.set(k, list);
          }
      }
    }
  }

  /**
   * The road the ray passes within its half-width (plus `slack` metres) of, nearest the eye,
   * searching around `near` (the ray's ground point) within `radius` metres.
   */
  pick(r: Ray, near: P3, slack: number, radius = 150): string | undefined {
    let best: { id: string; t: number } | undefined;
    const c = RoadIndex.CELL;
    const seen = new Set<object>();
    for (let cz = Math.floor((near[2] - radius) / c); cz <= Math.floor((near[2] + radius) / c); cz++)
      for (let cx = Math.floor((near[0] - radius) / c); cx <= Math.floor((near[0] + radius) / c); cx++)
        for (const s of this.cells.get(`${cx}_${cz}`) ?? []) {
          if (seen.has(s)) continue;
          seen.add(s);
          const hit = raySegment(r, s.a, s.b);
          if (hit.d <= s.half + slack && (!best || hit.t < best.t)) best = { id: s.id, t: hit.t };
        }
    return best?.id;
  }
}

/** Ray parameter where it enters a building's block (walls or roof), or undefined. */
export function rayBuilding(
  r: Ray,
  b: { base: number; height: number; outline: [number, number][] },
): number | undefined {
  const top = b.base + b.height;
  let best: number | undefined;
  // Roof.
  if (Math.abs(r.dir[1]) > 1e-9) {
    const t = (top - r.origin[1]) / r.dir[1];
    if (t > 0) {
      const p = at(r, t);
      if (inside([p[0], p[2]], b.outline)) best = t;
    }
  }
  // Walls: vertical planes through each edge.
  for (let i = 0; i < b.outline.length; i++) {
    const [p, q] = [b.outline[i], b.outline[(i + 1) % b.outline.length]];
    const [ex, ez] = [q[0] - p[0], q[1] - p[1]];
    const den = r.dir[0] * ez - r.dir[2] * ex;
    if (Math.abs(den) < 1e-12) continue;
    const [wx, wz] = [p[0] - r.origin[0], p[1] - r.origin[2]];
    const t = (wx * ez - wz * ex) / den;
    const s = (wx * r.dir[2] - wz * r.dir[0]) / den;
    if (t <= 0 || s < 0 || s > 1) continue;
    const y = r.origin[1] + r.dir[1] * t;
    if (y >= b.base - 2 && y <= top && (best === undefined || t < best)) best = t;
  }
  return best;
}

export function inside(p: [number, number], poly: readonly (readonly number[])[]): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [a, b] = [poly[i], poly[j]];
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}

/** The nearest building the ray enters, among the tiles' buildings (skipping hidden ones). */
export function pickBuilding(
  r: Ray,
  tiles: TileData[],
  hidden: (id: string, outline: [number, number][]) => boolean,
): string | undefined {
  let best: { id: string; t: number } | undefined;
  for (const tile of tiles)
    for (const b of tile.buildings) {
      if (b.outline.length < 3 || hidden(b.id, b.outline)) continue;
      const t = rayBuilding(r, b);
      if (t !== undefined && (!best || t < best.t)) best = { id: b.id, t };
    }
  return best?.id;
}
