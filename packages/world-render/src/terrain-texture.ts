/**
 * A colour map for one terrain tile, one texel per 4 m heightfield cell: dry grass on
 * flat ground, chaparral scrub on slopes, bare dirt and rock where it's steep (the
 * Hollywood Hills' palette), small variation from value noise, and the tile's land-use
 * areas painted over it (parks and lawns green, parking grey, water blue).
 *
 * `terrainSurfaces` is the same picture for the tyres: the ground surface per 8 m cell
 * (grass, bare dirt where it's steep, and the land cover's own: sand in the desert, dirt in
 * fields, forest floor under trees, paving on parking and plazas).
 */
import type { TileData } from '@meridian/world-import/browser';
import { HEIGHT_RES, TILE_SIZE } from '@meridian/world-import/browser';

export const TEXTURE_SIZE = 64;

export type Rgb = [number, number, number];
export const DRY_GRASS: Rgb = [0.5, 0.45, 0.3];
const SCRUB: Rgb = [0.33, 0.34, 0.22];
const DIRT: Rgb = [0.48, 0.4, 0.31];

export const AREA_COLOURS: Record<string, Rgb> = {
  park: [0.27, 0.38, 0.19],
  grass: [0.33, 0.42, 0.22],
  sports: [0.3, 0.45, 0.24],
  forest: [0.19, 0.27, 0.15],
  // Worn asphalt, a little lighter than the lanes that run through it.
  parking: [0.095, 0.095, 0.1],
  plaza: [0.55, 0.53, 0.5],
  water: [0.16, 0.26, 0.33],
  // Land covers painted with the hybrid-map overlay (packages/world-import/src/overlay.ts).
  meadow: [0.4, 0.46, 0.25],
  cropfield: [0.55, 0.5, 0.3],
  cornfield: [0.42, 0.45, 0.18],
  desert: [0.7, 0.6, 0.43],
  mixed: [0.36, 0.38, 0.24],
  urban: [0.42, 0.41, 0.39],
};

const mix = (a: Rgb, b: Rgb, t: number): Rgb => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];
const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** Deterministic value noise in 0..1 at world (x, z), on a `scale` m grid. */
export function valueNoise(x: number, z: number, scale: number): number {
  const hash = (i: number, j: number) => {
    let h = Math.imul(i, 374761393) + Math.imul(j, 668265263);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
  };
  const [fx, fz] = [x / scale, z / scale];
  const [i, j] = [Math.floor(fx), Math.floor(fz)];
  const [u, v] = [fx - i, fz - j];
  const [su, sv] = [u * u * (3 - 2 * u), v * v * (3 - 2 * v)];
  const a = hash(i, j) + (hash(i + 1, j) - hash(i, j)) * su;
  const b = hash(i, j + 1) + (hash(i + 1, j + 1) - hash(i, j + 1)) * su;
  return a + (b - a) * sv;
}

function pointInPolygon(x: number, z: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [a, b] = [poly[i], poly[j]];
    if (a[1] > z !== b[1] > z && x < ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

/** The tile's colour map as RGBA bytes, row 0 at the tile's -z edge (V = 0). */
export function terrainColours(tile: TileData, heights: ArrayLike<number>): Uint8Array {
  const n = TEXTURE_SIZE;
  const out = new Uint8Array(n * n * 4);
  const step = TILE_SIZE / (HEIGHT_RES - 1);
  const h = (i: number, j: number) =>
    heights[Math.min(HEIGHT_RES - 1, Math.max(0, j)) * HEIGHT_RES + Math.min(HEIGHT_RES - 1, Math.max(0, i))];
  const areas = tile.areas
    .filter((a) => AREA_COLOURS[a.kind] && a.outline.length >= 3)
    .map((a) => {
      const xs = a.outline.map((p) => p[0]);
      const zs = a.outline.map((p) => p[1]);
      return {
        colour: AREA_COLOURS[a.kind],
        poly: a.outline.map((p): [number, number] => [p[0], p[1]]),
        box: [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)],
      };
    });
  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      // Texel centre in heightfield cells and world metres.
      const fi = ((col + 0.5) / n) * (HEIGHT_RES - 1);
      const fj = ((row + 0.5) / n) * (HEIGHT_RES - 1);
      const [i, j] = [Math.floor(fi), Math.floor(fj)];
      const dx = (h(i + 1, j) - h(i, j) + h(i + 1, j + 1) - h(i, j + 1)) / (2 * step);
      const dz = (h(i, j + 1) - h(i, j) + h(i + 1, j + 1) - h(i + 1, j)) / (2 * step);
      const slope = Math.hypot(dx, dz);
      const x = tile.tx * TILE_SIZE + fi * step;
      const z = tile.tz * TILE_SIZE + fj * step;
      let c = mix(DRY_GRASS, SCRUB, smooth(0.12, 0.35, slope + 0.15 * (valueNoise(x, z, 40) - 0.5)));
      c = mix(c, DIRT, smooth(0.6, 0.95, slope));
      const k = 0.88 + 0.24 * valueNoise(x, z, 9);
      c = [c[0] * k, c[1] * k, c[2] * k];
      for (const a of areas) {
        if (x < a.box[0] || x > a.box[2] || z < a.box[1] || z > a.box[3]) continue;
        if (pointInPolygon(x, z, a.poly)) c = [a.colour[0] * k, a.colour[1] * k, a.colour[2] * k];
      }
      const o = (row * n + col) * 4;
      // Linear to sRGB bytes (the texture is a base colour, sampled as sRGB).
      for (let ch = 0; ch < 3; ch++) out[o + ch] = Math.round(255 * Math.min(1, Math.max(0, c[ch])) ** (1 / 2.2));
      out[o + 3] = 255;
    }
  }
  return out;
}

/** Surface ids (the vehicle model's `Surface`; see packages/physics). */
const S = { concrete: 1, dirt: 4, grass: 5, sand: 6, forestFloor: 10 } as const;

/** The ground surface of each land cover (what the tyres feel). */
export const AREA_SURFACES: Record<string, number> = {
  park: S.grass,
  grass: S.grass,
  sports: S.grass,
  meadow: S.grass,
  mixed: S.grass,
  water: S.grass,
  forest: S.forestFloor,
  cropfield: S.dirt,
  cornfield: S.dirt,
  desert: S.sand,
  parking: S.concrete,
  plaza: S.concrete,
  urban: S.concrete,
};

/** Cells per side of a tile's surface grid (8 m cells). */
export const SURFACE_RES = 32;
/** Slope (rise over run) from which open ground is bare dirt, as the colour map draws it. */
const DIRT_SLOPE = 0.8;

/**
 * The ground surface per cell of a tile, `SURFACE_RES` x `SURFACE_RES` surface ids, row-major
 * from the tile's -x, -z corner (the physics' `set_terrain_surfaces`): grass, dirt where it is
 * steep, and each land-cover area's own surface over it (later areas win, as in the colour map).
 */
export function terrainSurfaces(tile: TileData, heights: ArrayLike<number>): Uint8Array {
  const n = SURFACE_RES;
  const out = new Uint8Array(n * n);
  const step = TILE_SIZE / (HEIGHT_RES - 1);
  const h = (i: number, j: number) =>
    heights[Math.min(HEIGHT_RES - 1, Math.max(0, j)) * HEIGHT_RES + Math.min(HEIGHT_RES - 1, Math.max(0, i))];
  const areas = tile.areas
    .filter((a) => AREA_SURFACES[a.kind] !== undefined && a.outline.length >= 3)
    .map((a) => {
      const xs = a.outline.map((p) => p[0]);
      const zs = a.outline.map((p) => p[1]);
      return {
        surface: AREA_SURFACES[a.kind],
        poly: a.outline.map((p): [number, number] => [p[0], p[1]]),
        box: [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)],
      };
    });
  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      const fi = ((col + 0.5) / n) * (HEIGHT_RES - 1);
      const fj = ((row + 0.5) / n) * (HEIGHT_RES - 1);
      const [i, j] = [Math.floor(fi), Math.floor(fj)];
      const dx = (h(i + 1, j) - h(i, j) + h(i + 1, j + 1) - h(i, j + 1)) / (2 * step);
      const dz = (h(i, j + 1) - h(i, j) + h(i + 1, j + 1) - h(i + 1, j)) / (2 * step);
      let surface: number = Math.hypot(dx, dz) > DIRT_SLOPE ? S.dirt : S.grass;
      const x = tile.tx * TILE_SIZE + fi * step;
      const z = tile.tz * TILE_SIZE + fj * step;
      for (const a of areas) {
        if (x < a.box[0] || x > a.box[2] || z < a.box[1] || z > a.box[3]) continue;
        if (pointInPolygon(x, z, a.poly)) surface = a.surface;
      }
      out[row * n + col] = surface;
    }
  }
  return out;
}
