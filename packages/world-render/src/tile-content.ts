/**
 * Everything on a tile besides its ground: roads (with markings and elevated structure)
 * and buildings, as one glTF for the renderer and as static colliders for the physics,
 * plus the ground's colour map. Built once per tile when it first loads.
 */
import { asphaltPngs, encodePng, writeGlb, type Material, type WriterPrimitive } from '@meridian/render';
import type { TileData } from '@meridian/world-import/browser';
import { buildBuildings, BUILDING_MATERIAL_COUNT } from './buildings.ts';
import type { RoadNetwork } from '@meridian/world-import/browser';
import { clearAsphalt } from './fit-tile.ts';
import { buildRoads } from './roads.ts';
import { buildVerges } from './verges.ts';
import { terrainColours, terrainSurfaces, TEXTURE_SIZE } from './terrain-texture.ts';
import { TILE_SIZE } from '@meridian/world-import/browser';
import type { MeshBuilder, V3 } from './mesh-builder.ts';

/** Surface ids (vehicle::Surface). */
export const SURFACE = { asphalt: 0, concrete: 1, dirt: 4, grass: 5 } as const;

/** A plain, untextured material. */
export const plainMaterial = (name: string, rgb: V3, roughness: number, emissive: V3 = [0, 0, 0]): Material => ({
  name,
  baseColor: [rgb[0], rgb[1], rgb[2], 1],
  metallic: 0,
  roughness,
  emissive,
  clearcoat: 0,
  clearcoatRoughness: 0,
});

/** Material order in a tile's content glTF. */
const M = { asphalt: 0, white: 1, yellow: 2, concrete: 3, buildings: 4 } as const;

export const BUILDING_MATERIALS: Material[] = [
  plainMaterial('stucco_cream', [0.72, 0.66, 0.55], 0.85),
  plainMaterial('stucco_white', [0.78, 0.77, 0.73], 0.85),
  plainMaterial('stucco_terracotta', [0.66, 0.45, 0.33], 0.85),
  plainMaterial('concrete_grey', [0.52, 0.52, 0.5], 0.8),
  plainMaterial('glass_blue', [0.22, 0.3, 0.36], 0.25),
  plainMaterial('brick', [0.5, 0.31, 0.24], 0.9),
];

let asphaltCache: ReturnType<typeof asphaltPngs> | undefined;

export interface TileContent {
  /** The ground to draw and drive on: the tile's, kept under its roads' asphalt (`clearAsphalt`). */
  heights: number[];
  /** The slopes from the roads' edges down to that ground, drawn with it (`terrainGlb`). */
  verges: MeshBuilder;
  /** The roads and buildings glTF, or undefined when the tile has neither. */
  glb?: Uint8Array;
  /** Static colliders (world-space vertices, triangle indices, surface id). */
  colliders: { vertices: Float32Array; indices: Uint32Array; surface: number }[];
  /** The ground's colour map, PNG, UVs 0..1 across the tile. */
  groundPng: Uint8Array;
  /** The ground's surface per cell (`SURFACE_RES` square, row-major from -x, -z): land cover for the tyres. */
  surfaces: Uint8Array;
}

export function buildTileContent(tile: TileData, network: RoadNetwork): TileContent {
  const heights = tile.heights;
  const roads = buildRoads(tile, network, heights);
  const buildings = buildBuildings(tile);
  const under = clearAsphalt(tile, roads.asphalt);
  const verges = buildVerges(tile, network, roads.sides, under);
  const origin: V3 = [tile.tx * TILE_SIZE, 0, tile.tz * TILE_SIZE];

  const prims: WriterPrimitive[] = [];
  if (!roads.asphalt.empty) prims.push(roads.asphalt.primitive(M.asphalt, origin));
  if (!roads.white.empty) prims.push(roads.white.primitive(M.white, origin));
  if (!roads.yellow.empty) prims.push(roads.yellow.primitive(M.yellow, origin));
  if (!roads.concrete.empty) prims.push(roads.concrete.primitive(M.concrete, origin));
  buildings.byMaterial.forEach((b, k) => {
    if (!b.empty) prims.push(b.primitive(M.buildings + k, origin));
  });

  const colliders: TileContent['colliders'] = [];
  if (!roads.asphalt.empty) colliders.push({ ...roads.asphalt.collider(), surface: SURFACE.asphalt });
  if (!verges.empty) colliders.push({ ...verges.collider(), surface: SURFACE.dirt });
  if (!roads.concrete.empty) colliders.push({ ...roads.concrete.collider(), surface: SURFACE.concrete });
  if (!buildings.solid.empty) colliders.push({ ...buildings.solid.collider(), surface: SURFACE.concrete });

  let glb: Uint8Array | undefined;
  if (prims.length) {
    asphaltCache ??= asphaltPngs();
    const materials: Material[] = [
      {
        ...plainMaterial('asphalt', [1, 1, 1], 1),
        metallic: 1,
        baseColorTexture: { index: 0 },
        metallicRoughnessTexture: { index: 1 },
        occlusionTexture: { index: 1 },
        normalTexture: { index: 2 },
      },
      plainMaterial('marking_white', [0.8, 0.8, 0.78], 0.6),
      plainMaterial('marking_yellow', [0.8, 0.6, 0.12], 0.6),
      plainMaterial('concrete', [0.6, 0.59, 0.56], 0.85),
      ...BUILDING_MATERIALS,
    ];
    if (materials.length !== M.buildings + BUILDING_MATERIAL_COUNT) throw new Error('building materials out of step');
    glb = writeGlb(
      { name: `tile_${tile.tx}_${tile.tz}`, translation: origin, mesh: { name: 'content', primitives: prims } },
      materials,
      [
        { image: asphaltCache.baseColor, mimeType: 'image/png' },
        { image: asphaltCache.orm, mimeType: 'image/png' },
        { image: asphaltCache.normal, mimeType: 'image/png' },
      ],
    );
  }
  return {
    heights: under,
    verges,
    glb,
    colliders,
    groundPng: encodePng(TEXTURE_SIZE, TEXTURE_SIZE, terrainColours(tile, heights)),
    surfaces: terrainSurfaces(tile, heights),
  };
}
