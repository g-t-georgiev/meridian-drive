import type { Vec2 } from './projection.ts';

export const TILE_SIZE = 256;
/** Heightfield samples per tile side (65 = 64 cells of 4 m on a 256 m tile, shared borders). */
export const HEIGHT_RES = 65;

export interface TileKey {
  tx: number;
  tz: number;
}

export const tileKey = (tx: number, tz: number) => `${tx}_${tz}`;

export function tileOf(p: Vec2, size = TILE_SIZE): TileKey {
  return { tx: Math.floor(p.x / size), tz: Math.floor(p.z / size) };
}

export interface Piece<T> {
  tx: number;
  tz: number;
  points: T[];
}

/**
 * Cuts a polyline where it crosses tile borders. Each piece lies inside exactly one tile
 * and shares its end point with the start of the next piece, so roads join seamlessly.
 * `lerp` builds the in-between point (so callers can carry height or other data along).
 */
export function splitByTiles<T extends Vec2>(
  points: T[],
  lerp: (a: T, b: T, t: number) => T,
  size = TILE_SIZE,
): Piece<T>[] {
  const pieces: Piece<T>[] = [];
  let cur: Piece<T> | undefined;
  const push = (p: T, mid: Vec2) => {
    const { tx, tz } = tileOf(mid, size);
    if (!cur || cur.tx !== tx || cur.tz !== tz) {
      const start = cur ? cur.points[cur.points.length - 1] : p;
      cur = { tx, tz, points: cur ? [start] : [] };
      pieces.push(cur);
    }
  };

  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const ts = [0, 1];
    const crossings = (a0: number, b0: number) => {
      const lo = Math.min(a0, b0);
      const hi = Math.max(a0, b0);
      for (let k = Math.ceil(lo / size) * size; k < hi; k += size) {
        if (k > lo) ts.push((k - a0) / (b0 - a0));
      }
    };
    crossings(a.x, b.x);
    crossings(a.z, b.z);
    ts.sort((p, q) => p - q);
    for (let j = 0; j < ts.length - 1; j++) {
      const t0 = ts[j];
      const t1 = ts[j + 1];
      if (t1 - t0 < 1e-9) continue;
      const p0 = t0 === 0 ? a : lerp(a, b, t0);
      const p1 = t1 === 1 ? b : lerp(a, b, t1);
      const mid = { x: (p0.x + p1.x) / 2, z: (p0.z + p1.z) / 2 };
      push(p0, mid);
      if (cur!.points.length === 0) cur!.points.push(p0);
      cur!.points.push(p1);
    }
  }
  return pieces;
}

export function centroid(pts: Vec2[]): Vec2 {
  let x = 0;
  let z = 0;
  for (const p of pts) {
    x += p.x;
    z += p.z;
  }
  return { x: x / pts.length, z: z / pts.length };
}
