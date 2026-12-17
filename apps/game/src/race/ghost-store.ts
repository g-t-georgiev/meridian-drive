/**
 * Where personal bests are kept: one ghost per course, world and car. In the browser that
 * is IndexedDB (typed arrays are stored as they are); tests and browsers without it use
 * the in-memory store.
 */
import type { Ghost } from './ghost.ts';

export interface GhostStore {
  load(key: string): Promise<Ghost | undefined>;
  save(key: string, ghost: Ghost): Promise<void>;
}

/** The key of a personal best. */
export const bestKey = (world: string, course: string, car: string): string => `${world}/${course}/${car}`;

export class MemoryGhostStore implements GhostStore {
  private readonly ghosts = new Map<string, Ghost>();

  load(key: string): Promise<Ghost | undefined> {
    return Promise.resolve(this.ghosts.get(key));
  }

  save(key: string, ghost: Ghost): Promise<void> {
    this.ghosts.set(key, ghost);
    return Promise.resolve();
  }
}

const DB = 'meridian-drive';
const STORE = 'ghosts';

export class IndexedDbGhostStore implements GhostStore {
  private readonly db: Promise<IDBDatabase>;

  constructor(factory: IDBFactory = indexedDB) {
    this.db = new Promise((resolve, reject) => {
      const req = factory.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
    });
  }

  private async request<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest): Promise<T> {
    const db = await this.db;
    return new Promise((resolve, reject) => {
      const req = run(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result as T);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
    });
  }

  async load(key: string): Promise<Ghost | undefined> {
    const g = await this.request<Ghost | undefined>('readonly', (s) => s.get(key));
    return g?.version === 1 ? g : undefined;
  }

  async save(key: string, ghost: Ghost): Promise<void> {
    await this.request('readwrite', (s) => s.put(ghost, key));
  }
}

/** IndexedDB where the browser has it (and allows it), otherwise memory. */
export function defaultGhostStore(): GhostStore {
  try {
    if (typeof indexedDB !== 'undefined') return new IndexedDbGhostStore();
  } catch {
    // Private modes can refuse storage.
  }
  return new MemoryGhostStore();
}
