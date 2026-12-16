/**
 * Small tileable textures generated in code, as PNG bytes, for the placeholder assets: a
 * tyre tread normal map and asphalt (base colour, occlusion/roughness/metallic, normal).
 * Deterministic: the same seed gives the same bytes.
 */
import { encodePng } from './png.ts';

/** Mulberry32. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Tileable value noise, `octaves` layers starting at `cells` cells across. */
function valueNoise(size: number, cells: number, octaves: number, seed: number): Float32Array {
  const out = new Float32Array(size * size);
  const rand = rng(seed);
  let amp = 1,
    total = 0;
  for (let o = 0; o < octaves; o++, cells *= 2, amp *= 0.5) {
    const grid = Float32Array.from({ length: cells * cells }, rand);
    const at = (x: number, y: number) => grid[((y + cells) % cells) * cells + ((x + cells) % cells)];
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const fx = (x / size) * cells,
          fy = (y / size) * cells;
        const x0 = Math.floor(fx),
          y0 = Math.floor(fy);
        const sx = (fx - x0) ** 2 * (3 - 2 * (fx - x0)),
          sy = (fy - y0) ** 2 * (3 - 2 * (fy - y0));
        const top = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * sx;
        const bottom = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * sx;
        out[y * size + x] += (top + (bottom - top) * sy) * amp;
      }
    }
    total += amp;
  }
  for (let i = 0; i < out.length; i++) out[i] /= total;
  return out;
}

/** Tangent-space normals from a tileable height field (+Y is image up, glTF convention). */
function normalsFromHeight(h: Float32Array, size: number, strength: number): Uint8Array {
  const out = new Uint8Array(size * size * 4);
  const at = (x: number, y: number) => h[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * strength;
      // Image rows run down, tangent-space Y runs up.
      const dy = (at(x, y - 1) - at(x, y + 1)) * strength;
      const l = Math.hypot(dx, dy, 1);
      const i = (y * size + x) * 4;
      out[i] = Math.round((-dx / l) * 127.5 + 127.5);
      out[i + 1] = Math.round((-dy / l) * 127.5 + 127.5);
      out[i + 2] = Math.round((1 / l) * 127.5 + 127.5);
      out[i + 3] = 255;
    }
  }
  return out;
}

/**
 * Tyre tread: blocks separated by a centre groove and slanted lateral grooves, with flat
 * shoulders in the outer rows (V near 0 and 1) for the sidewalls to sample. U runs around
 * the tyre, V across it.
 */
export function treadNormalMapPng(size = 64): Uint8Array {
  const h = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / size;
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      let height = 1;
      if (v < 0.1 || v > 0.9) height = 1;
      else if (Math.abs(v - 0.5) < 0.04) height = 0;
      else {
        const slant = (u * 4 + (v - 0.5) * 1.5) % 1;
        if (slant < 0.12) height = 0;
      }
      h[y * size + x] = height;
    }
  }
  return encodePng(size, size, normalsFromHeight(h, size, 2.5));
}

export interface AsphaltTextures {
  baseColor: Uint8Array;
  /** glTF ORM packing: occlusion R, roughness G, metallic B. */
  orm: Uint8Array;
  normal: Uint8Array;
}

export function asphaltPngs(size = 128, seed = 7): AsphaltTextures {
  const coarse = valueNoise(size, 8, 4, seed);
  const grit = valueNoise(size, 32, 2, seed + 1);
  const speck = rng(seed + 2);
  const color = new Uint8Array(size * size * 4);
  const orm = new Uint8Array(size * size * 4);
  const height = new Float32Array(size * size);
  for (let i = 0; i < size * size; i++) {
    // Dark binder with lighter aggregate stones.
    const stone = grit[i] > 0.62 ? (grit[i] - 0.62) * 2.2 : 0;
    const bright = speck() > 0.985 ? 0.05 : 0;
    const v = 0.055 + coarse[i] * 0.03 + stone * 0.06 + bright;
    // sRGB-encoded base colour.
    const enc = Math.round(Math.min(1, v) ** (1 / 2.2) * 255);
    color.set([enc, enc, Math.min(255, enc + 3), 255], i * 4);
    const ao = 0.8 + 0.2 * Math.min(1, coarse[i] + stone);
    const rough = 0.94 - stone * 0.1;
    orm.set([Math.round(ao * 255), Math.round(Math.max(0.4, rough) * 255), 0, 255], i * 4);
    height[i] = coarse[i] * 0.5 + stone;
  }
  return {
    baseColor: encodePng(size, size, color),
    orm: encodePng(size, size, orm),
    normal: encodePng(size, size, normalsFromHeight(height, size, 0.2)),
  };
}
