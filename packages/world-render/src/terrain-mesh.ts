/** A tile's ground as a mesh, at full or coarse resolution. */
import { writeGlb, type Material, type WriterPrimitive } from '@meridian/render';
import { HEIGHT_RES, TILE_SIZE } from '@meridian/world-import/browser';
import type { MeshBuilder, V3 } from './mesh-builder.ts';

/** Coarse tiles keep every 4th sample (17 x 17), matching physics-core's `COARSE_STEP`. */
export const COARSE_STEP = 4;
const COARSE_RES = (HEIGHT_RES - 1) / COARSE_STEP + 1;

/** The ground: its colour comes from the tile's colour map (terrain-texture.ts). */
export const GROUND_MATERIAL: Material = {
  name: 'ground',
  baseColor: [1, 1, 1, 1],
  metallic: 0,
  roughness: 0.95,
  emissive: [0, 0, 0],
  clearcoat: 0,
  clearcoatRoughness: 0,
  baseColorTexture: { index: 0 },
};
/** GL enums: linear filtering, clamped at the tile's edges so neighbours don't bleed in. */
export const CLAMPED_LINEAR = { magFilter: 9729, minFilter: 9987, wrapS: 33071, wrapT: 33071 };

/** The samples of a tile at a level of detail (row-major, `res` x `res`). */
export function lodHeights(heights: ArrayLike<number>, coarse: boolean): { heights: Float32Array; res: number } {
  if (!coarse) return { heights: Float32Array.from(heights), res: HEIGHT_RES };
  const out = new Float32Array(COARSE_RES * COARSE_RES);
  for (let r = 0; r < COARSE_RES; r++)
    for (let c = 0; c < COARSE_RES; c++)
      out[r * COARSE_RES + c] = heights[r * COARSE_STEP * HEIGHT_RES + c * COARSE_STEP];
  return { heights: out, res: COARSE_RES };
}

/**
 * A tile's ground as a triangle mesh in tile-local metres (origin at the tile's -x, -z
 * corner), with smooth normals. Triangles split each cell the way the physics heightfield
 * does, so the mesh lies on the collision surface.
 */
export function terrainPrimitive(heights: Float32Array, res: number, material = 0): WriterPrimitive {
  const step = TILE_SIZE / (res - 1);
  const n = res * res;
  const positions = new Float32Array(n * 3);
  const normals = new Float32Array(n * 3);
  const uvs = new Float32Array(n * 2);
  const h = (i: number, j: number) =>
    heights[Math.min(res - 1, Math.max(0, j)) * res + Math.min(res - 1, Math.max(0, i))];
  for (let j = 0; j < res; j++) {
    for (let i = 0; i < res; i++) {
      const v = j * res + i;
      positions.set([i * step, h(i, j), j * step], v * 3);
      // Central differences (one-sided at the border).
      const dx = (h(i + 1, j) - h(i - 1, j)) / ((Math.min(res - 1, i + 1) - Math.max(0, i - 1)) * step);
      const dz = (h(i, j + 1) - h(i, j - 1)) / ((Math.min(res - 1, j + 1) - Math.max(0, j - 1)) * step);
      const len = Math.hypot(dx, 1, dz);
      normals.set([-dx / len, 1 / len, -dz / len], v * 3);
      // The tile's colour map spans it once.
      uvs.set([i / (res - 1), j / (res - 1)], v * 2);
    }
  }
  const indices = new Uint32Array((res - 1) * (res - 1) * 6);
  let k = 0;
  for (let j = 0; j < res - 1; j++) {
    for (let i = 0; i < res - 1; i++) {
      const a = j * res + i;
      const [b, c, d] = [a + 1, a + res, a + res + 1];
      // Counter-clockwise seen from above (+Y), split along b-c (x+1 to z+1) like Parry's
      // heightfield cells, so the mesh and the collision surface are the same triangles.
      indices.set([a, c, b, b, c, d], k);
      k += 6;
    }
  }
  return { positions, normals, uvs, indices, material };
}

/** The ground's primitive with the roads' verges added: one mesh, coloured by the same colour map. */
function withVerges(ground: WriterPrimitive, verges: MeshBuilder, origin: V3): WriterPrimitive {
  if (verges.empty) return ground;
  const v = verges.primitive(0, origin);
  const uvs = Float32Array.from({ length: verges.vertexCount * 2 }, (_, i) => {
    return v.positions[(i >> 1) * 3 + (i % 2) * 2] / TILE_SIZE;
  });
  const join = (a: ArrayLike<number>, b: ArrayLike<number>): Float32Array => {
    const out = new Float32Array(a.length + b.length);
    out.set(a);
    out.set(b, a.length);
    return out;
  };
  const base = ground.positions.length / 3;
  const indices = new Uint32Array(ground.indices.length + v.indices.length);
  indices.set(ground.indices);
  indices.set(
    v.indices.map((i) => i + base),
    ground.indices.length,
  );
  return {
    positions: join(ground.positions, v.positions),
    normals: join(ground.normals, v.normals),
    uvs: join(ground.uvs!, uvs),
    indices,
    material: ground.material,
  };
}

/**
 * A tile's ground as a glTF: the mesh at world placement, coloured by its colour map (PNG), with
 * its roads' verges.
 */
export function terrainGlb(
  tx: number,
  tz: number,
  heights: Float32Array,
  res: number,
  png: Uint8Array,
  verges: MeshBuilder,
): Uint8Array {
  const origin: V3 = [tx * TILE_SIZE, 0, tz * TILE_SIZE];
  return writeGlb(
    {
      name: `terrain_${tx}_${tz}`,
      translation: origin,
      mesh: { name: 'terrain', primitives: [withVerges(terrainPrimitive(heights, res), verges, origin)] },
    },
    [GROUND_MATERIAL],
    [{ image: png, mimeType: 'image/png', sampler: CLAMPED_LINEAR }],
  );
}
