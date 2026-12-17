/**
 * Where the editor gets its data: the world's manifest and road graph, the overview pyramid
 * (packages/world-import/src/overview.ts) and the full tiles, fetched on demand with a
 * bounded cache. It is the `LodSource` the level-of-detail walk asks what exists and what
 * is loaded; nothing a frame draws waits for the network.
 */
import {
  TILE_SIZE,
  type GraphFile,
  type OverviewIndex,
  type OverviewNode,
  type TileData,
  type WorldManifest,
} from '@meridian/world-import/browser';
import type { LodPiece, LodSource } from '@meridian/world-render';

export type Fetcher = (path: string) => Promise<unknown>;

export type PieceData = { kind: 'tile'; tile: TileData } | { kind: 'node'; node: OverviewNode };

/** A small LRU by key. */
export class Lru<T> {
  private readonly map = new Map<string, T>();
  private readonly limit: number;
  /** Called with what falls out. */
  onEvict: (key: string, value: T) => void = () => {};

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

  peek(key: string): T | undefined {
    return this.map.get(key);
  }

  set(key: string, v: T): void {
    this.map.delete(key);
    this.map.set(key, v);
    while (this.map.size > this.limit) {
      const [k, old] = this.map.entries().next().value!;
      this.map.delete(k);
      this.onEvict(k, old);
    }
  }

  delete(key: string): void {
    this.map.delete(key);
  }

  entries(): IterableIterator<[string, T]> {
    return this.map.entries();
  }

  get size(): number {
    return this.map.size;
  }
}

export class WorldStore implements LodSource {
  readonly manifest: WorldManifest;
  readonly graph: GraphFile;
  readonly overview: OverviewIndex | undefined;
  readonly maxLevel: number;
  private readonly fetch: Fetcher;
  private readonly available: Map<number, Set<string>>;
  private readonly cache = new Lru<PieceData>(600);
  private readonly loading = new Set<string>();
  private readonly missing = new Set<string>();
  /** Called when a piece arrives. */
  onLoad: (level: number, key: string) => void = () => {};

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
      // A world built before the pyramid: full tiles only.
    }
    return new WorldStore(fetch, manifest, graph, overview);
  }

  get cached(): number {
    return this.cache.size;
  }

  get pending(): number {
    return this.loading.size;
  }

  has(level: number, key: string): boolean {
    return !!this.available.get(level)?.has(key);
  }

  loaded(level: number, key: string): boolean {
    return !!this.cache.peek(`${level}/${key}`);
  }

  /** The top of the pyramid (or every tile, without one). */
  roots(): LodPiece[] {
    return [...(this.available.get(this.maxLevel) ?? [])].map((key) => {
      const [x, z] = key.split('_').map(Number);
      return { level: this.maxLevel, x, z, key };
    });
  }

  get(level: number, key: string): PieceData | undefined {
    return this.cache.get(`${level}/${key}`);
  }

  /** Starts fetching a piece (once). */
  request(level: number, key: string): void {
    const id = `${level}/${key}`;
    if (this.loading.has(id) || this.missing.has(id) || this.cache.peek(id) || !this.has(level, key)) return;
    this.loading.add(id);
    const path = level === 0 ? `tiles/${key}.json` : `overview/${level}/${key}.json`;
    this.fetch(path).then(
      (data) => {
        this.loading.delete(id);
        this.cache.set(
          id,
          level === 0 ? { kind: 'tile', tile: data as TileData } : { kind: 'node', node: data as OverviewNode },
        );
        this.onLoad(level, key);
      },
      () => {
        this.loading.delete(id);
        this.missing.add(id);
      },
    );
  }

  /** Loaded full tiles overlapping a rectangle. */
  loadedTiles(minX: number, minZ: number, maxX: number, maxZ: number): TileData[] {
    const out: TileData[] = [];
    for (let tz = Math.floor(minZ / TILE_SIZE); tz <= Math.floor(maxZ / TILE_SIZE); tz++)
      for (let tx = Math.floor(minX / TILE_SIZE); tx <= Math.floor(maxX / TILE_SIZE); tx++) {
        const p = this.cache.peek(`0/${tx}_${tz}`);
        if (p?.kind === 'tile') out.push(p.tile);
      }
    return out;
  }

  /** Every loaded piece, finest first (for ground heights and picking). */
  loadedPieces(): { level: number; key: string; data: PieceData }[] {
    return [...this.cache.entries()]
      .map(([id, data]) => {
        const [level, key] = id.split('/');
        return { level: Number(level), key, data };
      })
      .sort((a, b) => a.level - b.level);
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
