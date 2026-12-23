/**
 * Terrain streaming on the client: asks the physics which tiles the cars need (full
 * resolution near them, a coarse ring further out), fetches them from the world source,
 * and keeps the physics heightfields and the renderer's ground meshes in step with each
 * other. Tiles arrive asynchronously; each one goes into physics and the renderer together
 * on the next update, so what you see is what you drive on.
 */
import type { TileData } from '@meridian/world-import/browser';
import { Buildings } from '@meridian/traffic';
import { loadGltf, worldMatrices, type DrawItem, type Renderer } from '@meridian/render';
import {
  buildTileContent,
  fitTile,
  lodHeights,
  SURFACE,
  SURFACE_RES,
  terrainGlb,
  type TileContent,
} from '@meridian/world-render';
import type { WorldSource } from './world-source.ts';

/** The physics calls the streamer uses (the WASM `Physics` class). */
export interface TerrainPhysics {
  terrain_plan(xz: Float32Array, near: number, far: number): Int32Array;
  add_terrain_tile(tx: number, tz: number, heights: Float32Array, res: number, coarse: boolean, surface: number): void;
  remove_terrain_tile(tx: number, tz: number): boolean;
  add_tile_mesh(tx: number, tz: number, vertices: Float32Array, indices: Uint32Array, surface: number): void;
  remove_tile_meshes(tx: number, tz: number): number;
  set_terrain_surfaces(tx: number, tz: number, res: number, cells: Uint8Array): void;
  remove_terrain_surfaces(tx: number, tz: number): boolean;
  ground_height(x: number, z: number): number;
}

/** Plan operations from `terrain_plan`. */
const UNLOAD = 0;
const FULL = 1;

/**
 * Off-road ground where a tile has no surface grid yet. Each tile's land cover then sets the
 * surface per 8 m cell (`terrainSurfaces`: sand, dirt, forest floor, grass). Roads, bridge
 * decks and building walls have their own colliders.
 */
const TERRAIN_SURFACE = SURFACE.grass;

interface LoadedTile {
  coarse: boolean;
  item: DrawItem;
  /** Roads and buildings, built once when the tile first loads. */
  content: TileContent;
  contentItem?: DrawItem;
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
  /** The loaded tiles, fitted to the roads. */
  private readonly fitted = new Map<string, TileData>();
  private readonly missing = new Set<string>();
  private pendingCount = 0;
  private disposed = false;
  /**
   * Points (x, z pairs) kept loaded besides the cars: a race course's corridor, so that
   * nothing loads or unloads while a car stays on it and a run replays exactly.
   */
  anchors = new Float32Array(0);
  /** The loaded tiles' building footprints (pedestrians stay out of them). */
  readonly buildings = new Buildings();
  /** While set, the terrain system leaves this streamer alone (it's being set up). */
  paused = false;

  constructor(physics: TerrainPhysics, source: WorldSource, renderer?: Renderer) {
    this.physics = physics;
    this.source = source;
    this.renderer = renderer;
  }

  /** The ground meshes to draw this frame. */
  drawItems(): DrawItem[] {
    const out: DrawItem[] = [];
    for (const t of this.tiles.values()) {
      out.push(t.item);
      if (t.contentItem) out.push(t.contentItem);
    }
    return out;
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
    if (this.disposed) return 0;
    if (this.anchors.length) {
      const all = new Float32Array(points.length + this.anchors.length);
      all.set(this.anchors);
      all.set(points, this.anchors.length);
      points = all;
    }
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
    this.physics.remove_tile_meshes(tx, tz);
    this.physics.remove_terrain_surfaces(tx, tz);
    const t = this.tiles.get(key);
    t?.item.model.destroy();
    t?.contentItem?.model.destroy();
    this.tiles.delete(key);
    this.fitted.delete(key);
    this.buildings.remove(key);
    this.fetching.delete(key);
  }

  /** Drops every tile; the streamer does nothing more (its physics world is going away). */
  dispose(): void {
    this.disposed = true;
    for (const t of this.tiles.values()) {
      t.item.model.destroy();
      t.contentItem?.model.destroy();
    }
    this.tiles.clear();
    this.fitted.clear();
    this.ready.length = 0;
  }

  /**
   * Puts arrived tiles into physics and the renderer, ordered by tile (not by arrival), so
   * the same tiles always enter the physics world in the same order.
   */
  private async apply(): Promise<number> {
    let applied = 0;
    while (this.ready.length && !this.disposed) {
      this.ready.sort((a, b) => a.tz - b.tz || a.tx - b.tx || Number(a.coarse) - Number(b.coarse));
      const { tx, tz, coarse, tile: raw } = this.ready.shift()!;
      const key = `${tx}_${tz}`;
      if (!raw) {
        this.missing.add(key);
        continue;
      }
      const old = this.tiles.get(key);
      if (old?.coarse === coarse) continue;
      // Fitted once: a tile comes back when its resolution changes.
      const tile = this.fitted.get(key) ?? fitTile(raw, this.source.roads);
      this.fitted.set(key, tile);
      let content = old?.content;
      let contentItem = old?.contentItem;
      const fresh = !content;
      content ??= buildTileContent(tile, this.source.roads);
      const { heights, res } = lodHeights(content.heights, coarse);
      this.physics.add_terrain_tile(tx, tz, heights, res, coarse, TERRAIN_SURFACE);
      if (fresh) {
        this.buildings.add(
          key,
          tile.buildings.map((b) => b.outline),
        );
        for (const c of content.colliders) this.physics.add_tile_mesh(tx, tz, c.vertices, c.indices, c.surface);
        this.physics.set_terrain_surfaces(tx, tz, SURFACE_RES, content.surfaces);
        if (content.glb) contentItem = await this.model(content.glb);
      }
      const item = await this.mesh(tx, tz, heights, res, content);
      if (this.disposed) {
        item.model.destroy();
        if (contentItem !== old?.contentItem) contentItem?.model.destroy();
        break;
      }
      old?.item.model.destroy();
      this.tiles.set(key, { coarse, item, content, contentItem });
      applied++;
    }
    return applied;
  }

  private mesh(tx: number, tz: number, heights: Float32Array, res: number, content: TileContent): Promise<DrawItem> {
    return this.model(terrainGlb(tx, tz, heights, res, content.groundPng, content.verges));
  }

  private async model(glb: Uint8Array): Promise<DrawItem> {
    const asset = await loadGltf(glb);
    if (!this.renderer) return { model: { asset, meshes: [], destroy() {} }, matrices: worldMatrices(asset) };
    return { model: await this.renderer.createModel(asset), matrices: worldMatrices(asset) };
  }
}
