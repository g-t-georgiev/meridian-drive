import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import type { LatLon } from './osm.ts';

/** Anything that can give a ground height in metres above sea level for a coordinate. */
export interface ElevationSource {
  heightAt(p: LatLon): number;
}

export class FlatElevation implements ElevationSource {
  private readonly height: number;
  constructor(height = 0) {
    this.height = height;
  }
  heightAt(): number {
    return this.height;
  }
}

const TERRARIUM_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium';

interface DecodedTile {
  width: number;
  data: Float32Array;
}

/**
 * Elevation from the public Terrarium tiles (AWS Terrain Tiles, built from USGS 3DEP,
 * SRTM and other sources). Tiles are cached on disk so an import only downloads once.
 * Call `prefetch` for the bounding box first; `heightAt` is synchronous.
 */
export class TerrariumElevation implements ElevationSource {
  private readonly tiles = new Map<string, DecodedTile>();
  private readonly zoom: number;
  private readonly cacheDir: string;

  constructor(zoom: number, cacheDir: string) {
    this.zoom = zoom;
    this.cacheDir = cacheDir;
  }

  async prefetch(min: LatLon, max: LatLon): Promise<number> {
    const [x0, y1] = tileXY(min, this.zoom);
    const [x1, y0] = tileXY(max, this.zoom);
    await mkdir(this.cacheDir, { recursive: true });
    const jobs: Promise<void>[] = [];
    for (let x = Math.floor(x0); x <= Math.floor(x1); x++) {
      for (let y = Math.floor(y0); y <= Math.floor(y1); y++) jobs.push(this.load(x, y));
    }
    await Promise.all(jobs);
    return jobs.length;
  }

  private async load(x: number, y: number): Promise<void> {
    const key = `${this.zoom}/${x}/${y}`;
    if (this.tiles.has(key)) return;
    const file = join(this.cacheDir, `${this.zoom}_${x}_${y}.png`);
    let bytes: Buffer;
    try {
      bytes = await readFile(file);
    } catch {
      const res = await fetch(`${TERRARIUM_URL}/${key}.png`);
      if (!res.ok) throw new Error(`elevation tile ${key}: HTTP ${res.status}`);
      bytes = Buffer.from(await res.arrayBuffer());
      await writeFile(file, bytes);
    }
    const png = PNG.sync.read(bytes);
    const data = new Float32Array(png.width * png.height);
    for (let i = 0; i < data.length; i++) {
      const r = png.data[i * 4];
      const g = png.data[i * 4 + 1];
      const b = png.data[i * 4 + 2];
      data[i] = r * 256 + g + b / 256 - 32768;
    }
    this.tiles.set(key, { width: png.width, data });
  }

  heightAt(p: LatLon): number {
    const [fx, fy] = tileXY(p, this.zoom);
    const tx = Math.floor(fx);
    const ty = Math.floor(fy);
    const tile = this.tiles.get(`${this.zoom}/${tx}/${ty}`);
    if (!tile) throw new Error(`elevation tile ${this.zoom}/${tx}/${ty} not prefetched`);
    const w = tile.width;
    // Pixel centres sit at +0.5; clamp at the tile border instead of reading the neighbour.
    const px = Math.min(Math.max((fx - tx) * w - 0.5, 0), w - 1.001);
    const py = Math.min(Math.max((fy - ty) * w - 0.5, 0), w - 1.001);
    const ix = Math.floor(px);
    const iy = Math.floor(py);
    const ax = px - ix;
    const ay = py - iy;
    const h = (x: number, y: number) => tile.data[y * w + x];
    return (
      h(ix, iy) * (1 - ax) * (1 - ay) +
      h(ix + 1, iy) * ax * (1 - ay) +
      h(ix, iy + 1) * (1 - ax) * ay +
      h(ix + 1, iy + 1) * ax * ay
    );
  }
}

/** Fractional Web Mercator tile coordinates. */
export function tileXY(p: LatLon, zoom: number): [number, number] {
  const n = 2 ** zoom;
  const lat = (p.lat * Math.PI) / 180;
  const x = ((p.lon + 180) / 360) * n;
  const y = ((1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2) * n;
  return [x, y];
}
