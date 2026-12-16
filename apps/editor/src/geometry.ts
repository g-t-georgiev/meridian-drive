/** Hit-testing and small geometry helpers for the map's tools (world metres, x and z). */
type P2 = [number, number];

/** Distance from p to segment a-b, and where along it (0..1). */
export function segmentDistance(p: P2, a: P2, b: P2): { d: number; t: number } {
  const [dx, dz] = [b[0] - a[0], b[1] - a[1]];
  const len2 = dx * dx + dz * dz;
  const t = len2 > 0 ? Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / len2)) : 0;
  return { d: Math.hypot(a[0] + dx * t - p[0], a[1] + dz * t - p[1]), t };
}

/** The nearest point of a polyline to p: distance, segment index and position on it. */
export function nearestOnPolyline(p: P2, line: readonly P2[]): { d: number; i: number; t: number } {
  let best = { d: Infinity, i: 0, t: 0 };
  for (let i = 0; i + 1 < line.length; i++) {
    const hit = segmentDistance(p, line[i], line[i + 1]);
    if (hit.d < best.d) best = { d: hit.d, i, t: hit.t };
  }
  return best;
}

export function pointInPolygon(p: P2, poly: readonly P2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [a, b] = [poly[i], poly[j]];
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

/** Distance along a polyline to each of its points. */
export function stations(line: readonly (readonly number[])[], zIndex = 1): number[] {
  const out = [0];
  for (let i = 1; i < line.length; i++)
    out.push(out[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][zIndex] - line[i - 1][zIndex]));
  return out;
}

/**
 * Where to insert a new handle for a click at p on a curve through `handles` sampled as
 * `curve`: the index in `handles` it goes before, keeping the handles in order along the road.
 */
export function insertIndex(p: P2, handles: readonly P2[], curve: readonly P2[]): number {
  const hit = nearestOnPolyline(p, curve);
  const s =
    stations(curve)[hit.i] +
    hit.t * Math.hypot(curve[hit.i + 1][0] - curve[hit.i][0], curve[hit.i + 1][1] - curve[hit.i][1]);
  // Each handle's station on the curve (the curve passes through every handle).
  const st = stations(curve);
  let k = 1;
  for (; k < handles.length - 1; k++) {
    const h = nearestOnPolyline(handles[k], curve);
    const hs = st[h.i] + h.t * Math.hypot(curve[h.i + 1][0] - curve[h.i][0], curve[h.i + 1][1] - curve[h.i][1]);
    if (hs > s) break;
  }
  return k;
}

/** Steepest grade between consecutive (s, y) samples. */
export function steepestGrade(profile: readonly P2[]): number {
  let g = 0;
  for (let i = 1; i < profile.length; i++) {
    const ds = profile[i][0] - profile[i - 1][0];
    if (ds > 0) g = Math.max(g, Math.abs(profile[i][1] - profile[i - 1][1]) / ds);
  }
  return g;
}
