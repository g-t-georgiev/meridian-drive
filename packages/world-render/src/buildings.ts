/**
 * Buildings as extruded footprints: walls from just below the ground to the roof, and a
 * flat roof triangulated by ear clipping. A handful of plain materials by building kind,
 * picked per building from its stable id, so the same building always looks the same.
 * Walls and roofs also become the tile's building colliders: on a hillside the ground can reach a
 * roof, and a car that drives onto it must not drop in.
 */
import type { TileData } from '@meridian/world-import/browser';
import { MeshBuilder, type V3 } from './mesh-builder.ts';

/** Walls start this far below the footprint's base, so they meet sloping ground. */
const SINK = 1.5;

/** Material slots for buildings (see `BUILDING_MATERIALS` in the tile model). */
export const BUILDING_PALETTES = {
  residential: [0, 1, 2],
  commercial: [3, 4],
  other: [5, 1, 3],
} as const;
export const BUILDING_MATERIAL_COUNT = 6;

const RESIDENTIAL = new Set([
  'house',
  'residential',
  'apartments',
  'detached',
  'semidetached_house',
  'terrace',
  'garage',
]);
const COMMERCIAL = new Set(['commercial', 'retail', 'office', 'hotel', 'industrial', 'warehouse', 'civic', 'public']);

/** FNV-1a of a string: a stable per-building pick. */
export function hashId(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function materialFor(id: string, kind: string): number {
  const palette = RESIDENTIAL.has(kind)
    ? BUILDING_PALETTES.residential
    : COMMERCIAL.has(kind)
      ? BUILDING_PALETTES.commercial
      : BUILDING_PALETTES.other;
  return palette[hashId(id) % palette.length];
}

/** Twice the signed area in XZ; negative means the outline runs the way roofs face up. */
export function signedArea2(outline: [number, number][]): number {
  let a = 0;
  for (let i = 0; i < outline.length; i++) {
    const [p, q] = [outline[i], outline[(i + 1) % outline.length]];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a;
}

/** Ear clipping for a simple polygon with up-facing winding; returns vertex index triples. */
export function triangulate(outline: [number, number][]): number[] {
  const idx = outline.map((_, i) => i);
  const out: number[] = [];
  const cross = (a: number, b: number, c: number) => {
    const [p, q, r] = [outline[a], outline[b], outline[c]];
    return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  };
  const inside = (p: [number, number], a: number, b: number, c: number) => {
    const s = (u: number, v: number) => {
      const [x, y] = [outline[u], outline[v]];
      return (y[0] - x[0]) * (p[1] - x[1]) - (y[1] - x[1]) * (p[0] - x[0]);
    };
    const [d1, d2, d3] = [s(a, b), s(b, c), s(c, a)];
    return d1 <= 0 && d2 <= 0 && d3 <= 0;
  };
  let guard = 0;
  while (idx.length > 3 && guard++ < 10_000) {
    let clipped = false;
    for (let i = 0; i < idx.length; i++) {
      const [a, b, c] = [idx[(i + idx.length - 1) % idx.length], idx[i], idx[(i + 1) % idx.length]];
      // Up-facing winding turns with negative cross products at convex corners.
      if (cross(a, b, c) >= 0) continue;
      if (idx.some((k) => k !== a && k !== b && k !== c && inside(outline[k], a, b, c))) continue;
      out.push(a, b, c);
      idx.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) break; // Degenerate outline: give up on the rest rather than loop.
  }
  if (idx.length === 3) out.push(idx[0], idx[1], idx[2]);
  return out;
}

export interface BuildingMeshes {
  /** One mesh per building material. */
  byMaterial: MeshBuilder[];
  /** Every wall and roof, for the collider. */
  solid: MeshBuilder;
}

export function buildBuildings(tile: TileData): BuildingMeshes {
  const byMaterial = Array.from({ length: BUILDING_MATERIAL_COUNT }, () => new MeshBuilder());
  const solid = new MeshBuilder();
  for (const b of tile.buildings) {
    if (b.outline.length < 3 || !(b.height > 0)) continue;
    let outline = b.outline.map((p): [number, number] => [p[0], p[1]]);
    // Closed rings repeat their first point.
    const [f, l] = [outline[0], outline[outline.length - 1]];
    if (f[0] === l[0] && f[1] === l[1]) outline = outline.slice(0, -1);
    if (outline.length < 3) continue;
    if (signedArea2(outline) > 0) outline.reverse();
    const mesh = byMaterial[materialFor(b.id, b.kind)];
    const [y0, y1] = [b.base - SINK, b.base + b.height];
    for (let i = 0; i < outline.length; i++) {
      const [p, q] = [outline[i], outline[(i + 1) % outline.length]];
      const quad: [V3, V3, V3, V3] = [
        [p[0], y0, p[1]],
        [q[0], y0, q[1]],
        [q[0], y1, q[1]],
        [p[0], y1, p[1]],
      ];
      const width = Math.hypot(q[0] - p[0], q[1] - p[1]);
      mesh.quad(...quad, [0, 0, width / 3, (y1 - y0) / 3]);
      solid.quad(...quad);
    }
    const tris = triangulate(outline);
    for (const m of [mesh, solid]) {
      const base = m.vertexCount;
      for (const p of outline) m.vertex([p[0], y1, p[1]], [0, 1, 0], p[0] / 3, p[1] / 3);
      for (let t = 0; t < tris.length; t += 3) m.triangle(base + tris[t], base + tris[t + 1], base + tris[t + 2]);
    }
  }
  return { byMaterial, solid };
}
