/**
 * The game's IndexedDB database: one per origin, `meridian-drive`, with an object store per
 * kind of saved thing. Every store is made in the one upgrade, so whichever part opens the
 * database first, the others find theirs.
 *
 * Version 1 had `ghosts`; version 2 adds `progress` (events: medals and best times).
 */
const DB = 'meridian-drive';
const VERSION = 2;
export const STORES = ['ghosts', 'progress'] as const;
export type StoreName = (typeof STORES)[number];

const opened = new WeakMap<IDBFactory, Promise<IDBDatabase>>();

/** The database (opened once per factory). */
export function openDatabase(factory: IDBFactory = indexedDB): Promise<IDBDatabase> {
  let db = opened.get(factory);
  if (!db) {
    db = new Promise((resolve, reject) => {
      const req = factory.open(DB, VERSION);
      req.onupgradeneeded = () => {
        for (const name of STORES) if (!req.result.objectStoreNames.contains(name)) req.result.createObjectStore(name);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
    });
    opened.set(factory, db);
  }
  return db;
}

/** One request on a store, as a promise. */
export async function storeRequest<T>(
  db: Promise<IDBDatabase>,
  store: StoreName,
  mode: IDBTransactionMode,
  run: (s: IDBObjectStore) => IDBRequest,
): Promise<T> {
  const d = await db;
  return new Promise((resolve, reject) => {
    const req = run(d.transaction(store, mode).objectStore(store));
    req.onsuccess = () => resolve(req.result as T);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}
