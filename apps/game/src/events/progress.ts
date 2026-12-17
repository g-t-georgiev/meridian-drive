/**
 * The player's progress in events: per event, the best medal and the best finish time. Kept
 * in IndexedDB (`progress`) in the browser, in memory in tests and where storage is refused.
 */
import { medalFor, type EventDef, type Medal } from '@meridian/world-import/browser';
import { openDatabase, storeRequest } from '../storage.ts';

export interface EventProgress {
  /** The world and event id (`<world>/<event>`). */
  key: string;
  /** Best medal so far (0: finished without one, or never finished). */
  medal: Medal;
  /** Best finish time, seconds. */
  best?: number;
  /** Attempts that reached the finish or ran out of time. */
  runs: number;
}

export const progressKey = (world: string, event: string): string => `${world}/${event}`;

export interface ProgressStore {
  all(): Promise<EventProgress[]>;
  save(progress: EventProgress): Promise<void>;
}

export class MemoryProgressStore implements ProgressStore {
  private readonly items = new Map<string, EventProgress>();

  all(): Promise<EventProgress[]> {
    return Promise.resolve([...this.items.values()].map((p) => ({ ...p })));
  }

  save(progress: EventProgress): Promise<void> {
    this.items.set(progress.key, { ...progress });
    return Promise.resolve();
  }
}

export class IndexedDbProgressStore implements ProgressStore {
  private readonly db: Promise<IDBDatabase>;

  constructor(factory: IDBFactory = indexedDB) {
    this.db = openDatabase(factory);
  }

  all(): Promise<EventProgress[]> {
    return storeRequest<EventProgress[]>(this.db, 'progress', 'readonly', (s) => s.getAll());
  }

  async save(progress: EventProgress): Promise<void> {
    await storeRequest(this.db, 'progress', 'readwrite', (s) => s.put(progress, progress.key));
  }
}

/** IndexedDB where the browser has it (and allows it), otherwise memory. */
export function defaultProgressStore(): ProgressStore {
  try {
    if (typeof indexedDB !== 'undefined') return new IndexedDbProgressStore();
  } catch {
    // Private modes can refuse storage.
  }
  return new MemoryProgressStore();
}

/** What one attempt earned. */
export interface Award {
  event: string;
  /** Finish time, seconds (undefined: ran out of time). */
  time?: number;
  medal: Medal;
  /** Better than the medal held before. */
  newMedal: boolean;
  /** A faster finish than the best before. */
  newBest: boolean;
  progress: EventProgress;
}

/** The progress after an attempt (`time` undefined: out of time), and what it earned. */
export function award(event: EventDef, before: EventProgress | undefined, key: string, time?: number): Award {
  const medal = medalFor(event.medals, time);
  const held = before?.medal ?? 0;
  const newBest = time !== undefined && (before?.best === undefined || time < before.best);
  const progress: EventProgress = {
    key,
    medal: Math.max(held, medal) as Medal,
    best: newBest ? time : before?.best,
    runs: (before?.runs ?? 0) + 1,
  };
  return { event: event.id, time, medal, newMedal: medal > held, newBest, progress };
}
