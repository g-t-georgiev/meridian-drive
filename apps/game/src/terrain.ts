/**
 * Terrain streaming on the client: asks the physics which tiles the cars need (full
 * resolution near them, a coarse ring further out), fetches them from the world source,
 * and keeps the physics heightfields and the renderer's ground meshes in step with each
 * other. Tiles arrive asynchronously; each one goes into physics and the renderer together
 * on the next update, so what you see is what you drive on.
 */
import type { TileData } from '@meridian/world-import';
import {
  loadGltf,
  worldMatrices,
  writeGlb,
  type DrawItem,
  type Material,
  type Renderer,
  type WriterPrimitive,
} from '@meridian/render';
import { HEIGHT_RES, TILE_SIZE, type WorldSource } from './world-source.ts';

/** The physics calls the streamer uses (the WASM `Physics` class). */
export interface TerrainPhysics {
  terrain_plan(xz: Float32Array, near: number, far: number): Int32Array;
  add_terrain_tile(tx: number, tz: number, heights: Float32Array, res: number, coarse: boolean, surface: number): void;
  remove_terrain_tile(tx: number, tz: number): boolean;
  ground_height(x: number, z: number): number;
}

/** Coarse tiles keep every 4th sample (17 x 17), matching physics-core's `COARSE_STEP`. */
export const COARSE_STEP = 4;
const COARSE_RES = (HEIGHT_RES - 1) / COARSE_STEP + 1;

/** Plan operations from `terrain_plan`. */
const UNLOAD = 0;
const FULL = 1;

/** Until roads have their own colliders, the ground is asphalt so the roads drive right. */
const TERRAIN_SURFACE = 0;

const GROUND: Material = {
  name: 'ground',
  baseColor: [0.34, 0.33, 0.24, 1],
  metallic: 0,
  roughness: 0.95,
  emissive: [0, 0, 0],
  clearcoat: 0,
  clearcoatRoughness: 0,
};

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
      uvs.set([(i * step) / 8, (j * step) / 8], v * 2);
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

interface LoadedTile {
  coarse: boolean;
  item: DrawItem;
}

export interface StreamStats {
  loaded: number;
  full: number;
  pending: number;
}

export class TerrainStreamer {
  /** Full resolution within `near` tiles of a car, coarse out to `far`. */
  near = 1;
  far = 3;
  private readonly physics: TerrainPhysics;
  private readonly source: WorldSource;
  private readonly renderer?: Renderer;
  private readonly tiles = new Map<string, LoadedTile>();
  private readonly fetching = new Map<string, Promise<TileData | null>>();
  /** Fetched tiles waiting to go into physics and the renderer. */
  private readonly ready: { tx: number; tz: number; coarse: boolean; tile: TileData | null }[] = [];
  private readonly missing = new Set<string>();
  private pendingCount = 0;

  constructor(physics: TerrainPhysics, source: WorldSource, renderer?: Renderer) {
    this.physics = physics;
    this.source = source;
    this.renderer = renderer;
  }

  /** The ground meshes to draw this frame. */
  drawItems(): DrawItem[] {
    return [...this.tiles.values()].map((t) => t.item);
  }

  get stats(): StreamStats {
    let full = 0;
    for (const t of this.tiles.values()) if (!t.coarse) full++;
    return { loaded: this.tiles.size, full, pending: this.pendingCount };
  }

  /**
   * Plans for the given points (x, z pairs: the cars), starts the fetches it needs, unloads
   * what's no longer wanted and applies the tiles that have arrived. Returns how many
   * tiles it applied.
   */
  async update(points: Float32Array): Promise<number> {
    const plan = this.physics.terrain_plan(points, this.near, this.far);
    for (let i = 0; i < plan.length; i += 3) {
      const [op, tx, tz] = [plan[i], plan[i + 1], plan[i + 2]];
      const key = `${tx}_${tz}`;
      if (op === UNLOAD) {
        this.unload(key, tx, tz);
        continue;
      }
      if (this.missing.has(key)) continue;
      this.request(tx, tz, op !== FULL);
    }
    return this.apply();
  }

  /** Loads everything the points need before returning (the first load, before spawning). */
  async loadAround(points: Float32Array): Promise<void> {
    for (let pass = 0; pass < 8; pass++) {
      await this.update(points);
      if (this.pendingCount === 0) {
        await this.apply();
        if (this.physics.terrain_plan(points, this.near, this.far).length === 0 || this.allMissing(points)) return;
      }
      await Promise.all(this.fetching.values());
    }
  }

  private allMissing(points: Float32Array): boolean {
    const plan = this.physics.terrain_plan(points, this.near, this.far);
    for (let i = 0; i < plan.length; i += 3) if (!this.missing.has(`${plan[i + 1]}_${plan[i + 2]}`)) return false;
    return true;
  }

  private request(tx: number, tz: number, coarse: boolean): void {
    const key = `${tx}_${tz}`;
    let fetch = this.fetching.get(key);
    if (!fetch) {
      fetch = this.source.tile(tx, tz);
      this.fetching.set(key, fetch);
    }
    this.pendingCount++;
    void fetch.then(
      (tile) => {
        this.pendingCount--;
        this.ready.push({ tx, tz, coarse, tile });
      },
      () => {
        this.pendingCount--;
        this.fetching.delete(key);
      },
    );
  }

  private unload(key: string, tx: number, tz: number): void {
    this.physics.remove_terrain_tile(tx, tz);
    this.tiles.get(key)?.item.model.destroy();
    this.tiles.delete(key);
    this.fetching.delete(key);
  }

  /** Puts arrived tiles into physics and the renderer, in arrival order. */
  private async apply(): Promise<number> {
    let applied = 0;
    while (this.ready.length) {
      const { tx, tz, coarse, tile } = this.ready.shift()!;
      const key = `${tx}_${tz}`;
      if (!tile) {
        this.missing.add(key);
        continue;
      }
      if (this.tiles.get(key)?.coarse === coarse) continue;
      const { heights, res } = lodHeights(tile.heights, coarse);
      this.physics.add_terrain_tile(tx, tz, heights, res, coarse, TERRAIN_SURFACE);
      const old = this.tiles.get(key);
      const item = await this.mesh(tx, tz, heights, res);
      old?.item.model.destroy();
      this.tiles.set(key, { coarse, item });
      applied++;
    }
    return applied;
  }

  private async mesh(tx: number, tz: number, heights: Float32Array, res: number): Promise<DrawItem> {
    const asset = await loadGltf(
      writeGlb(
        {
          name: `terrain_${tx}_${tz}`,
          translation: [tx * TILE_SIZE, 0, tz * TILE_SIZE],
          mesh: { name: 'terrain', primitives: [terrainPrimitive(heights, res)] },
        },
        [GROUND],
      ),
    );
    if (!this.renderer) return { model: { asset, meshes: [], destroy() {} }, matrices: worldMatrices(asset) };
    return { model: await this.renderer.createModel(asset), matrices: worldMatrices(asset) };
  }
}
