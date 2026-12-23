/**
 * The world in the viewport: the level-of-detail walk (packages/world-render) picks the
 * pieces to draw from the camera; this turns them into GPU models with the game's own mesh
 * builders (full tiles: ground, roads, decks, buildings; overview nodes: far meshes) and keeps
 * them in a bounded cache. A piece counts as loaded for the walk once its model exists, so
 * its coarser parent stays on screen until then. Building is spread over frames.
 *
 * Full tiles are built as edited (edited-tile.ts): when the edits change, the tiles they
 * touch are rebuilt, the old model staying until the new one is ready.
 */
import { loadGltf, worldMatrices, type DrawItem, type Renderer } from '@meridian/render';
import { TILE_SIZE, type RoadNetwork } from '@meridian/world-import/browser';
import {
  buildTileContent,
  fitTile,
  lodHeights,
  nodeHeightAt,
  overviewGlb,
  pieceDistance,
  pieceSize,
  selectLod,
  terrainGlb,
  tileHeightAt,
  type LodPiece,
  type LodSource,
} from '@meridian/world-render';
import type { EditorCamera } from './camera.ts';
import { editTile } from './edited-tile.ts';
import type { EditPreview } from './edits.ts';
import { Lru, type WorldStore } from './world-store.ts';

interface Built {
  items: DrawItem[];
  /** The edits version this tile was built with (overview nodes: -1). */
  version: number;
}

/** What the edited tiles need. */
export interface EditState {
  preview: EditPreview;
  edited: ReadonlySet<string>;
  network: RoadNetwork;
  version: number;
}

export interface SceneStats {
  drawn: number;
  tiles: number;
  nodes: number;
  building: number;
  loading: number;
}

/** Most models built per frame (a full tile takes a few milliseconds). */
const BUILDS_PER_FRAME = 3;
/** Most fetches in flight. */
const MAX_FETCHES = 12;

export class WorldScene implements LodSource {
  readonly store: WorldStore;
  private readonly renderer: Renderer;
  private readonly models = new Lru<Built>(500);
  private readonly building = new Set<string>();
  /** Tiles whose edits changed: rebuilt before anything new. */
  private readonly stale = new Set<string>();
  edits: EditState;
  /** The pixel error the walk refines to. */
  pixelError = 12;
  stats: SceneStats = { drawn: 0, tiles: 0, nodes: 0, building: 0, loading: 0 };
  /** Called when a model is ready (to redraw). */
  onChange: () => void = () => {};

  constructor(store: WorldStore, renderer: Renderer, edits: EditState) {
    this.store = store;
    this.renderer = renderer;
    this.edits = edits;
    this.models.onEvict = (_, b) => {
      for (const it of b.items) it.model.destroy();
    };
    store.onLoad = () => this.onChange();
  }

  get maxLevel(): number {
    return this.store.maxLevel;
  }

  has(level: number, key: string): boolean {
    return this.store.has(level, key);
  }

  loaded(level: number, key: string): boolean {
    return !!this.models.peek(`${level}/${key}`);
  }

  /** Marks the loaded tiles overlapping a rectangle for rebuilding with the current edits. */
  invalidate(minX: number, minZ: number, maxX: number, maxZ: number): void {
    for (let tz = Math.floor(minZ / TILE_SIZE); tz <= Math.floor(maxZ / TILE_SIZE); tz++)
      for (let tx = Math.floor(minX / TILE_SIZE); tx <= Math.floor(maxX / TILE_SIZE); tx++)
        if (this.models.peek(`0/${tx}_${tz}`)) this.stale.add(`${tx}_${tz}`);
  }

  /** The draw items for this frame; starts fetches and builds for what the view wants. */
  frame(camera: EditorCamera, groundY: number): DrawItem[] {
    const visible = (p: LodPiece) => {
      const s = pieceSize(p.level);
      return camera.boxVisible([p.x * s, groundY - 600, p.z * s], [(p.x + 1) * s, groundY + 900, (p.z + 1) * s]);
    };
    const view = {
      eye: camera.position,
      fovY: camera.fovY,
      viewportHeight: camera.height,
      pixelError: this.pixelError,
      groundY,
      visible,
    };
    const { draw, want } = selectLod(this.store.roots(), this, view);
    want.sort((a, b) => pieceDistance(a, camera.position, groundY) - pieceDistance(b, camera.position, groundY));
    let fetching = this.store.pending;
    let builds = this.building.size;
    for (const key of this.stale) {
      if (builds >= BUILDS_PER_FRAME) break;
      this.stale.delete(key);
      if (this.store.get(0, key)) {
        void this.build({ level: 0, key, x: 0, z: 0 });
        builds++;
      }
    }
    for (const p of want) {
      if (this.store.loaded(p.level, p.key)) {
        if (builds < BUILDS_PER_FRAME && !this.building.has(`${p.level}/${p.key}`)) {
          void this.build(p);
          builds++;
        }
      } else if (fetching < MAX_FETCHES) {
        this.store.request(p.level, p.key);
        fetching++;
      }
    }
    const items: DrawItem[] = [];
    let [tiles, nodes] = [0, 0];
    for (const p of draw) {
      const b = this.models.get(`${p.level}/${p.key}`);
      if (!b) continue;
      items.push(...b.items);
      if (p.level === 0) tiles++;
      else nodes++;
    }
    this.stats = { drawn: draw.length, tiles, nodes, building: this.building.size, loading: this.store.pending };
    return items;
  }

  private async build(p: LodPiece): Promise<void> {
    const id = `${p.level}/${p.key}`;
    const data = this.store.get(p.level, p.key);
    if (!data || this.building.has(id)) return;
    this.building.add(id);
    try {
      const version = this.edits.version;
      const glbs: Uint8Array[] = [];
      if (data.kind === 'tile') {
        const edited = editTile(data.tile, this.edits.preview, this.edits.edited, this.edits.network);
        const tile = fitTile(edited, this.edits.network);
        const content = buildTileContent(tile, this.edits.network);
        const { heights, res } = lodHeights(content.heights, false);
        glbs.push(terrainGlb(tile.tx, tile.tz, heights, res, content.groundPng, content.verges));
        if (content.glb) glbs.push(content.glb);
      } else {
        const glb = overviewGlb(data.node);
        if (glb) glbs.push(glb);
      }
      const items: DrawItem[] = [];
      for (const glb of glbs) {
        const asset = await loadGltf(glb);
        items.push({ model: await this.renderer.createModel(asset), matrices: worldMatrices(asset) });
      }
      const old = this.models.peek(id);
      this.models.set(id, { items, version: data.kind === 'tile' ? version : -1 });
      if (old) for (const it of old.items) it.model.destroy();
      // Edits that changed while this built: build it again.
      if (data.kind === 'tile' && version !== this.edits.version) this.stale.add(p.key);
    } finally {
      this.building.delete(id);
      this.onChange();
    }
  }

  /** Ground height at (x, z) from the finest loaded data (NaN where nothing is loaded). */
  heightAt(x: number, z: number): number {
    for (let level = 0; level <= this.store.maxLevel; level++) {
      const size = pieceSize(level);
      const key = `${Math.floor(x / size)}_${Math.floor(z / size)}`;
      if (!this.store.loaded(level, key)) continue;
      const d = this.store.get(level, key)!;
      if (d.kind === 'tile') return tileHeightAt(d.tile.heights, d.tile.tx, d.tile.tz, x, z);
      return nodeHeightAt(d.node, x, z);
    }
    return NaN;
  }
}
