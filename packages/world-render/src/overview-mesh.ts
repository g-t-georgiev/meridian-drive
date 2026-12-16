/**
 * Far level of detail: an overview node (packages/world-import/src/overview.ts) as one
 * glTF: its 33 x 33 ground grid coloured by its land-cover raster, its roads as flat
 * ribbons just above the ground, and its buildings as blocks, in the tile meshes' palette
 * and materials, so the far world reads as the same world as the near tiles.
 */
import { encodePng, writeGlb, type Material, type WriterPrimitive } from '@meridian/render';
import {
  COVER_CLASSES,
  COVER_RES,
  decodeCover,
  GRID_RES,
  type OverviewNode,
  type TileData,
} from '@meridian/world-import/browser';
import { buildBuildings, BUILDING_MATERIAL_COUNT } from './buildings.ts';
import { MeshBuilder, type V3 } from './mesh-builder.ts';
import { CLAMPED_LINEAR, GROUND_MATERIAL } from './terrain-mesh.ts';
import { AREA_COLOURS, DRY_GRASS, type Rgb } from './terrain-texture.ts';
import { BUILDING_MATERIALS, plainMaterial } from './tile-content.ts';

/** Ribbon widths by road class at far range, metres (wider than life so they stay visible). */
const ROAD_WIDTH: Record<string, number> = {
  motorway: 22,
  trunk: 18,
  primary: 14,
  secondary: 12,
  tertiary: 10,
  residential: 8,
  service: 6,
  track: 5,
};
/** How far ribbons float above the coarse ground, as a share of the cell (hides z-fighting). */
const RIBBON_LIFT = 0.04;

const COVER_COLOURS: Record<string, Rgb> = {
  ...AREA_COLOURS,
  ground: DRY_GRASS,
  built: [0.42, 0.41, 0.39],
};

/** The cover raster as an sRGB PNG (COVER_RES x COVER_RES). */
export function coverPng(node: Pick<OverviewNode, 'cover'>): Uint8Array {
  const cover = decodeCover(node);
  const rgba = new Uint8Array(COVER_RES * COVER_RES * 4);
  for (let i = 0; i < cover.length; i++) {
    const c = COVER_COLOURS[COVER_CLASSES[cover[i]]] ?? DRY_GRASS;
    for (let ch = 0; ch < 3; ch++) rgba[i * 4 + ch] = Math.round(255 * Math.min(1, Math.max(0, c[ch])) ** (1 / 2.2));
    rgba[i * 4 + 3] = 255;
  }
  return encodePng(COVER_RES, COVER_RES, rgba);
}

const filledCache = new WeakMap<OverviewNode, Float32Array>();

/** A node's heights with the missing ones (no tile there) filled from the nearest known one. */
export function filledHeights(node: OverviewNode): Float32Array {
  let out = filledCache.get(node);
  if (out) return out;
  const n = GRID_RES;
  out = new Float32Array(n * n);
  const known = new Uint8Array(n * n);
  let frontier: number[] = [];
  node.heights.forEach((h, i) => {
    if (h !== null) {
      out![i] = h;
      known[i] = 1;
      frontier.push(i);
    }
  });
  // Breadth-first: each missing sample takes a neighbour's value, ring by ring.
  while (frontier.length) {
    const next: number[] = [];
    for (const i of frontier) {
      const [x, z] = [i % n, Math.floor(i / n)];
      for (const [dx, dz] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        const [nx, nz] = [x + dx, z + dz];
        if (nx < 0 || nz < 0 || nx >= n || nz >= n) continue;
        const k = nz * n + nx;
        if (known[k]) continue;
        known[k] = 1;
        out[k] = out[i];
        next.push(k);
      }
    }
    frontier = next;
  }
  filledCache.set(node, out);
  return out;
}

/** Height of a node's grid at world (x, z), bilinear over the filled heights. */
export function nodeHeightAt(node: OverviewNode, x: number, z: number): number {
  const h = filledHeights(node);
  const cell = node.size / (GRID_RES - 1);
  const fi = Math.min(GRID_RES - 1 - 1e-6, Math.max(0, (x - node.origin[0]) / cell));
  const fj = Math.min(GRID_RES - 1 - 1e-6, Math.max(0, (z - node.origin[1]) / cell));
  const [i, j] = [Math.floor(fi), Math.floor(fj)];
  const [u, v] = [fi - i, fj - j];
  const at = (a: number, b: number) => h[b * GRID_RES + a];
  return (
    at(i, j) * (1 - u) * (1 - v) + at(i + 1, j) * u * (1 - v) + at(i, j + 1) * (1 - u) * v + at(i + 1, j + 1) * u * v
  );
}

function groundPrimitive(node: OverviewNode): WriterPrimitive | undefined {
  const n = GRID_RES;
  const cell = node.size / (n - 1);
  const positions = new Float32Array(n * n * 3);
  const normals = new Float32Array(n * n * 3);
  const uvs = new Float32Array(n * n * 2);
  const h = (i: number, j: number) =>
    node.heights[Math.min(n - 1, Math.max(0, j)) * n + Math.min(n - 1, Math.max(0, i))];
  const at = (i: number, j: number) =>
    h(i, j) ?? nodeHeightAt(node, node.origin[0] + i * cell, node.origin[1] + j * cell);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const v = j * n + i;
      positions.set([i * cell, at(i, j), j * cell], v * 3);
      const dx = (at(i + 1, j) - at(i - 1, j)) / ((Math.min(n - 1, i + 1) - Math.max(0, i - 1)) * cell);
      const dz = (at(i, j + 1) - at(i, j - 1)) / ((Math.min(n - 1, j + 1) - Math.max(0, j - 1)) * cell);
      const len = Math.hypot(dx, 1, dz);
      normals.set([-dx / len, 1 / len, -dz / len], v * 3);
      uvs.set([i / (n - 1), j / (n - 1)], v * 2);
    }
  const indices: number[] = [];
  for (let j = 0; j < n - 1; j++)
    for (let i = 0; i < n - 1; i++) {
      // Leave out cells with no tile under any corner (outside the world).
      if ([h(i, j), h(i + 1, j), h(i, j + 1), h(i + 1, j + 1)].every((x) => x === null)) continue;
      const a = j * n + i;
      indices.push(a, a + n, a + 1, a + 1, a + n, a + n + 1);
    }
  if (!indices.length) return undefined;
  return { positions, normals, uvs, indices: new Uint32Array(indices), material: 0 };
}

/** An overview node as a glTF placed at its world position (undefined when it holds nothing). */
export function overviewGlb(node: OverviewNode): Uint8Array | undefined {
  const origin: V3 = [node.origin[0], 0, node.origin[1]];
  const ground = groundPrimitive(node);
  if (!ground) return undefined;
  const prims: WriterPrimitive[] = [ground];
  const cell = node.size / (GRID_RES - 1);

  // Roads: flat ribbons following the ground.
  const roads = new MeshBuilder();
  for (const r of node.roads) {
    if (r.points.length < 2) continue;
    const half = (ROAD_WIDTH[r.roadClass] ?? 8) / 2;
    const left: V3[] = [];
    const right: V3[] = [];
    for (let k = 0; k < r.points.length; k++) {
      const a = r.points[Math.max(0, k - 1)];
      const b = r.points[Math.min(r.points.length - 1, k + 1)];
      const [dx, dz] = [b[0] - a[0], b[1] - a[1]];
      const len = Math.hypot(dx, dz) || 1;
      const [lx, lz] = [dz / len, -dx / len];
      const [x, z] = r.points[k];
      const y = nodeHeightAt(node, x, z) + cell * RIBBON_LIFT;
      left.push([x + lx * half, y, z + lz * half]);
      right.push([x - lx * half, y, z - lz * half]);
    }
    roads.strip(left, right, 1, 10);
  }
  if (!roads.empty) prims.push(roads.primitive(1, origin));

  // Buildings: the tile builder's blocks, standing on the coarse ground.
  const tile = {
    buildings: node.buildings.map((b) => {
      const [cx, cz] = b.outline.reduce(
        ([sx, sz], p) => [sx + p[0] / b.outline.length, sz + p[1] / b.outline.length],
        [0, 0],
      );
      return { id: b.id, kind: 'yes', base: nodeHeightAt(node, cx, cz), height: b.height, outline: b.outline };
    }),
  } as unknown as TileData;
  buildBuildings(tile).byMaterial.forEach((m, k) => {
    if (!m.empty) prims.push(m.primitive(2 + k, origin));
  });

  const materials: Material[] = [
    GROUND_MATERIAL,
    plainMaterial('road_far', [0.16, 0.16, 0.17], 0.9),
    ...BUILDING_MATERIALS,
  ];
  if (materials.length !== 2 + BUILDING_MATERIAL_COUNT) throw new Error('building materials out of step');
  // Cover texels are big: nearest filtering keeps their edges crisp at the far range.
  const nearest = { ...CLAMPED_LINEAR, magFilter: 9728 };
  return writeGlb(
    {
      name: `overview_${node.level}_${node.nx}_${node.nz}`,
      translation: origin,
      mesh: { name: 'overview', primitives: prims },
    },
    materials,
    [{ image: coverPng(node), mimeType: 'image/png', sampler: nearest }],
  );
}
