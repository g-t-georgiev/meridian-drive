import { PNG } from 'pngjs';
import type { ElevationSource } from './elevation.ts';
import type { ImportResult } from './importer.ts';
import { LocalProjection } from './projection.ts';
import type { DatasetCredit } from './provenance.ts';
import { SCHEMA_VERSION } from './schema.ts';
import { positionToUe } from './ue-coords.ts';

/**
 * Unreal Engine export, in the project-wide convention of `crates/coords` (see ue-coords.ts):
 * a point maps as (x, y, z) -> 100 * (z, -x, y), so Unreal +X is south, +Y west, +Z up, in
 * centimetres. Cars and the world share it, so a car facing +Z here faces +X there. The map
 * mirrors, so footprint outlines change winding.
 */

/** Landscape sizes Unreal accepts without resampling (component layouts of 63/127/252 quads). */
export const UE_LANDSCAPE_SIZES = [505, 1009, 2017, 4033] as const;

export interface UeRoad {
  /** Stable edge id (`w<way>:<split>`), the same as in graph.json. */
  edge: string;
  roadClass: string;
  lanesForward: number;
  lanesBackward: number;
  /** Full paved width in cm. */
  width: number;
  speedLimit: number;
  surface: string;
  bridge: boolean;
  tunnel: boolean;
  layer: number;
  name?: string;
  /** Polyline in Unreal cm, Z up. */
  points: [number, number, number][];
}

export interface UeExport {
  manifest: {
    schemaVersion: number;
    units: 'cm';
    axes: string;
    origin: { lat: number; lon: number };
    heightmap: {
      file: 'heightmap.png';
      size: number;
      /** World extent covered by the heightmap, cm, from (minX, minY) to (maxX, maxY). */
      extent: { minX: number; minY: number; maxX: number; maxY: number };
      /** Height in cm for 16-bit value 0 and 65535. */
      minZ: number;
      maxZ: number;
      /** Landscape actor scale that reproduces the extent and heights exactly. */
      landscapeScale: { x: number; y: number; z: number };
      landscapeLocation: { x: number; y: number; z: number };
    };
    attribution: string;
    datasets: DatasetCredit[];
  };
  heightmap: Buffer;
  roads: UeRoad[];
  buildings: { id: string; kind: string; baseZ: number; height: number; outline: [number, number][] }[];
}

const cm = (m: number) => Math.round(m * 100);

export function exportUnreal(result: ImportResult, elevation: ElevationSource): UeExport {
  const { manifest, graph, tiles } = result;
  const proj = new LocalProjection(manifest.origin);
  const { minX, minZ, maxX, maxZ } = manifest.bounds;
  const extent = Math.max(maxX - minX, maxZ - minZ);

  // Smallest landscape size with about 1 m (at most 1.05 m) between samples; the largest if none is that fine.
  const size =
    UE_LANDSCAPE_SIZES.find((s) => extent / (s - 1) <= 1.05) ?? UE_LANDSCAPE_SIZES[UE_LANDSCAPE_SIZES.length - 1];
  const step = extent / (size - 1);

  const heights = new Float32Array(size * size);
  let lo = Infinity;
  let hi = -Infinity;
  // Column i runs along Unreal X (our z, south), row j along Unreal Y (our -x, west).
  const maxX0 = minX + extent;
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const h = elevation.heightAt(proj.unproject({ x: maxX0 - j * step, z: minZ + i * step }));
      heights[j * size + i] = h;
      if (h < lo) lo = h;
      if (h > hi) hi = h;
    }
  }
  if (hi - lo < 1) hi = lo + 1;

  // 16-bit grayscale PNG; row 0 is the east (min Unreal Y) edge, column 0 the north.
  const png = new PNG({
    width: size,
    height: size,
    bitDepth: 16,
    colorType: 0,
    inputColorType: 0,
    inputHasAlpha: false,
  });
  // pngjs takes 16-bit samples little-endian (native) and writes them big-endian as PNG
  // requires; handing it big-endian bytes byte-swapped every height.
  const data = Buffer.alloc(size * size * 2);
  for (let k = 0; k < heights.length; k++) {
    data.writeUInt16LE(Math.round(((heights[k] - lo) / (hi - lo)) * 65535), k * 2);
  }
  png.data = data;
  const heightmap = PNG.sync.write(png, { bitDepth: 16, colorType: 0, inputColorType: 0, inputHasAlpha: false });

  // Unreal maps the 16-bit range to 512 m at Z scale 100, centred on the actor: value 32768 = actor Z.
  const zScale = ((hi - lo) * 100) / 512;
  const roads: UeRoad[] = graph.edges.map((e) => ({
    edge: e.id,
    roadClass: e.roadClass,
    lanesForward: e.lanesForward,
    lanesBackward: e.lanesBackward,
    width: cm((e.lanesForward + e.lanesBackward) * e.laneWidth),
    speedLimit: Math.round(e.speedLimit * 100) / 100,
    surface: e.surface,
    bridge: e.bridge,
    tunnel: e.tunnel,
    layer: e.layer,
    name: e.name,
    points: e.points.map((p) => positionToUe(p).map(Math.round) as [number, number, number]),
  }));

  const buildings = [...tiles.values()].flatMap((t) =>
    t.buildings.map((b) => ({
      id: b.id,
      kind: b.kind,
      baseZ: cm(b.base),
      height: cm(b.height),
      outline: b.outline.map(([x, z]) => [cm(z), cm(-x)] as [number, number]),
    })),
  );

  return {
    manifest: {
      schemaVersion: SCHEMA_VERSION,
      units: 'cm',
      axes: 'X south, Y west, Z up (crates/coords: ue = 100 * (z, -x, y))',
      origin: manifest.origin,
      heightmap: {
        file: 'heightmap.png',
        size,
        extent: { minX: cm(minZ), minY: cm(-maxX0), maxX: cm(minZ + extent), maxY: cm(-minX) },
        minZ: cm(lo),
        maxZ: cm(hi),
        landscapeScale: {
          x: Math.round(step * 100 * 1000) / 1000,
          y: Math.round(step * 100 * 1000) / 1000,
          z: Math.round(zScale * 1000) / 1000,
        },
        landscapeLocation: { x: cm(minZ), y: cm(-maxX0), z: cm((lo + hi) / 2) },
      },
      attribution: manifest.source.attribution,
      datasets: manifest.source.datasets,
    },
    heightmap,
    roads,
    buildings,
  };
}
