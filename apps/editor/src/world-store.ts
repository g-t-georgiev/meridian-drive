/**
 * Where the editor's map gets its data: the world's manifest and road graph, the overview
 * pyramid (packages/world-import/src/overview.ts) and the full tiles, loaded on demand for
 * the view and the zoom, with a bounded cache. What a frame draws never waits for the
 * network: until a node arrives, the next coarser level that is loaded stands in for it.
 */
import {
  levelForScale,
  nodeSize,
  nodesInView,
  TILE_SIZE,
  type GraphFile,
  type OverviewIndex,
  type OverviewNode,
  type TileData,
  type WorldManifest,
} from '@meridian/world-import/browser';
import type { Rect } from './view.ts';

/** Something to draw: an overview node (level ≥ 1) or a full tile (level 0). */
export type MapPiece =
  | { kind: 'tile'; level: 0; key: string; tile: TileData }
  | { kind: 'node'; level: number; key: string; node: OverviewNode };

export type Fetcher = (path: string) => Promise<unknown>;

/** A small LRU of loaded pieces, by `level/key`. */
class Cache<T> {
  private readonly map = new Map<string, T>();
  private readonly limit: number;
  constructor(limit: number) {
    this.limit = limit;
  }
  get(key: string): T | undefined {
    const v = this.map.get(key);
    if (v !== undefined) {
      this.map.delete(key);
      this.map.set(key, v);
    }
    return v;
  }
  set(key: string, v: T): void {
    this.map.delete(key);
    this.map.set(key, v);
    while (this.map.size > this.limit) this.map.delete(this.map.keys().next().value!);
  }
  get size(): number {
    return this.map.size;
  }
}

export class WorldStore {
  readonly manifest: WorldManifest;
  readonly graph: GraphFile;
  readonly overview: OverviewIndex | undefined;
  /** Highest overview level (0 when the world has no pyramid). */
  readonly maxLevel: number;
  private readonly fetch: Fetcher;
  private readonly available: Map<number, Set<string>>;
  private readonly cache = new Cache<MapPiece>(400);
  private readonly loading = new Set<string>();
  private readonly missing = new Set<string>();
  /** Called when a piece arrives (to redraw). */
  onLoad: () => void = () => {};

  private constructor(fetch: Fetcher, manifest: WorldManifest, graph: GraphFile, overview?: OverviewIndex) {
    this.fetch = fetch;
    this.manifest = manifest;
    this.graph = graph;
    this.overview = overview;
    this.available = new Map([[0, new Set(manifest.tiles.map((t) => t.key))]]);
    for (const l of overview?.levels ?? []) this.available.set(l.level, new Set(l.nodes));
    this.maxLevel = Math.max(0, ...(overview?.levels.map((l) => l.level) ?? []));
  }

  static async load(fetch: Fetcher): Promise<WorldStore> {
    const [manifest, graph] = (await Promise.all([fetch('manifest.json'), fetch('graph.json')])) as [
      WorldManifest,
      GraphFile,
    ];
    let overview: OverviewIndex | undefined;
    try {
      overview = (await fetch('overview/index.json')) as OverviewIndex;
    } catch {
      // A world built before the pyramid: the map uses the full tiles at every zoom.
    }
    return new WorldStore(fetch, manifest, graph, overview);
  }

  get cached(): number {
    return this.cache.size;
  }

  /** The level the map should show at this scale. */
  levelFor(mpp: number): number {
    return this.overview ? levelForScale(mpp, this.maxLevel) : 0;
  }

  /**
   * The pieces to draw for `view` at scale `mpp`, coarse first. Pieces at the wanted level
   * that aren't loaded yet are requested and, meanwhile, covered by the nearest coarser
   * level that is.
   */
  piecesFor(view: Rect, mpp: number): MapPiece[] {
    const want = this.levelFor(mpp);
    const out = new Map<string, MapPiece>();
    for (const { nx, nz, key } of this.keysInView(view, want)) {
      const piece = this.cache.get(`${want}/${key}`);
      if (piece) {
        out.set(`${want}/${key}`, piece);
        continue;
      }
      this.request(want, key);
      // Stand-in: the first loaded ancestor.
      for (let level = want + 1; level <= this.maxLevel; level++) {
        const span = 2 ** (level - want);
        const k = `${Math.floor(nx / span)}_${Math.floor(nz / span)}`;
        const parent = this.cache.get(`${level}/${k}`);
        if (parent) {
          out.set(`${level}/${k}`, parent);
          break;
        }
        if (this.available.get(level)?.has(k)) this.request(level, k);
      }
    }
    return [...out.values()].sort((a, b) => b.level - a.level);
  }

  private keysInView(view: Rect, level: number): { nx: number; nz: number; key: string }[] {
    if (level > 0) return nodesInView(view, level, this.available.get(level));
    const out: { nx: number; nz: number; key: string }[] = [];
    const tiles = this.available.get(0)!;
    for (let tz = Math.floor(view.minZ / TILE_SIZE); tz <= Math.floor(view.maxZ / TILE_SIZE); tz++)
      for (let tx = Math.floor(view.minX / TILE_SIZE); tx <= Math.floor(view.maxX / TILE_SIZE); tx++) {
        const key = `${tx}_${tz}`;
        if (tiles.has(key)) out.push({ nx: tx, nz: tz, key });
      }
    return out;
  }

  private request(level: number, key: string): void {
    const id = `${level}/${key}`;
    if (this.loading.has(id) || this.missing.has(id) || this.cache.get(id)) return;
    this.loading.add(id);
    const path = level === 0 ? `tiles/${key}.json` : `overview/${level}/${key}.json`;
    this.fetch(path).then(
      (data) => {
        this.loading.delete(id);
        this.cache.set(
          id,
          level === 0
            ? { kind: 'tile', level: 0, key, tile: data as TileData }
            : { kind: 'node', level, key, node: data as OverviewNode },
        );
        this.onLoad();
      },
      () => {
        this.loading.delete(id);
        this.missing.add(id);
      },
    );
  }

  /** The world rectangle of a piece. */
  static rectOf(p: MapPiece): Rect {
    const size = p.level === 0 ? TILE_SIZE : nodeSize(p.level);
    const [nx, nz] = p.key.split('_').map(Number);
    return { minX: nx * size, minZ: nz * size, maxX: (nx + 1) * size, maxZ: (nz + 1) * size };
  }

  /** Every full tile loaded and overlapping `r` (for hit-testing buildings). */
  loadedTiles(r: Rect): TileData[] {
    return this.keysInView(r, 0)
      .map(({ key }) => this.cache.get(`0/${key}`))
      .filter((p): p is Extract<MapPiece, { kind: 'tile' }> => p?.kind === 'tile')
      .map((p) => p.tile);
  }
}

/** A fetcher for a world served at `base` (the dev server's /world/<area>/). */
export function httpFetcher(base: string): Fetcher {
  return async (path) => {
    const res = await fetch(new URL(path, base));
    if (!res.ok) throw new Error(`${path}: ${res.status}`);
    return res.json();
  };
}
