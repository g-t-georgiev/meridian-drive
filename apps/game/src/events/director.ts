/**
 * Events in the game: this world's events (content/events), the player's progress in them,
 * entering one (by driving into its start marker, or from the events list) and what each
 * finished attempt earns.
 *
 * An event is raced through the race director: entering it starts its course, with the
 * event's own traffic level if it gives one. The event stays active while that course is
 * set up (restarts included); its results are scored against the event's medal times.
 */
import type { EventDef } from '@meridian/world-import/browser';
import type { Course } from '../race/course.ts';
import type { RaceDirector, RaceResult } from '../race/director.ts';
import { award, progressKey, type Award, type EventProgress, type ProgressStore } from './progress.ts';

/** Drive within this of a marker to enter its event, metres; leave beyond `REARM` to arm it again. */
export const ENTER_RADIUS = 7;
const REARM = 20;
/** Too fast to enter (driving through at speed doesn't start a race), m/s. */
const ENTER_SPEED = 25;

export interface EventEntry {
  event: EventDef;
  course: Course;
  /** Where its start marker stands (x, z). */
  marker: [number, number];
}

export class EventDirector {
  readonly world: string;
  /** This world's events whose course is here, in file order. */
  readonly entries: EventEntry[] = [];
  private readonly race: RaceDirector;
  private readonly store: ProgressStore;
  readonly progress = new Map<string, EventProgress>();
  /** The event being raced, and the course object it was started with. */
  active?: EventEntry;
  private activeCourse?: Course;
  /** The last attempt's award (shown with the race result), until the next start. */
  lastAward?: Award;
  /** The result last scored (each is scored once). */
  private scored?: RaceResult;
  /** Markers the player must leave before they can enter it again (left the race standing on it). */
  private readonly disarmed = new Set<string>();
  /** An event asked for from the list, started on the next tick. */
  requested?: string;
  private loaded: Promise<void>;
  /** An event's course is being set up (the race director has not switched to it yet). */
  private entering = false;
  /** The markers have been checked against where the player started. */
  private looked = false;

  constructor(race: RaceDirector, store: ProgressStore, events: readonly EventDef[]) {
    this.race = race;
    this.store = store;
    this.world = race.world;
    for (const event of events) {
      if (event.world !== this.world) continue;
      const course = race.courses.find((c) => c.id === event.course);
      if (!course) {
        console.warn(`Event ${event.id}: no course ${event.course} in ${this.world}`);
        continue;
      }
      this.entries.push({ event, course, marker: event.marker ?? course.start.at });
    }
    this.loaded = store.all().then(
      (all) => {
        for (const p of all) this.progress.set(p.key, p);
      },
      (e: unknown) => console.warn('Could not read event progress:', e),
    );
  }

  /** Resolves once saved progress has been read. */
  ready(): Promise<void> {
    return this.loaded;
  }

  groundHeight(x: number, z: number): number {
    return this.race.groundHeight(x, z);
  }

  progressOf(id: string): EventProgress | undefined {
    return this.progress.get(progressKey(this.world, id));
  }

  /** Enters an event: its course, set up with the event's traffic. */
  async enter(id: string): Promise<void> {
    const entry = this.entries.find((e) => e.event.id === id);
    if (!entry) return;
    const { event, course } = entry;
    const raced: Course = event.traffic !== undefined ? { ...course, traffic: event.traffic } : course;
    this.active = entry;
    this.activeCourse = raced;
    this.lastAward = undefined;
    // Standing on its marker when it ends must not start it again at once.
    this.disarmed.add(id);
    this.entering = true;
    try {
      await this.race.start(raced);
    } finally {
      this.entering = false;
    }
  }

  /**
   * Each tick: a requested event is entered; outside a race, driving slowly into a marker
   * enters its event; in a race, a new result of the active event is scored.
   */
  update(player: { x: number; z: number; speed: number } | undefined): void {
    if (this.requested) {
      const id = this.requested;
      this.requested = undefined;
      void this.enter(id);
      return;
    }
    // The active event ends when its course is no longer the one set up (left, or another one).
    if (this.entering) return;
    if (this.active && this.race.course !== this.activeCourse) {
      this.active = undefined;
      this.activeCourse = undefined;
    }
    if (this.race.course) {
      const result = this.race.result;
      // A replay is only shown; it earns nothing.
      const replay = !!this.race.run?.replay;
      if (this.active && result && result !== this.scored && result.course === this.active.course.id && !replay) {
        this.scored = result;
        this.score(this.active, result);
      }
      return;
    }
    if (!player) return;
    for (const { event, marker } of this.entries) {
      const d = Math.hypot(player.x - marker[0], player.z - marker[1]);
      // Starting the game on a marker doesn't enter it: drive out and back in.
      if (!this.looked && d <= REARM) this.disarmed.add(event.id);
      if (d > REARM) this.disarmed.delete(event.id);
      else if (d < ENTER_RADIUS && player.speed < ENTER_SPEED && !this.disarmed.has(event.id)) {
        void this.enter(event.id);
        return;
      }
    }
    this.looked = true;
  }

  /** The nearest event marker within `range` metres of (x, z), if any. */
  nearest(x: number, z: number, range: number): { entry: EventEntry; distance: number } | undefined {
    let best: { entry: EventEntry; distance: number } | undefined;
    for (const entry of this.entries) {
      const d = Math.hypot(x - entry.marker[0], z - entry.marker[1]);
      if (d <= range && (!best || d < best.distance)) best = { entry, distance: d };
    }
    return best;
  }

  private score(entry: EventEntry, result: RaceResult): void {
    const key = progressKey(this.world, entry.event.id);
    const a = award(entry.event, this.progress.get(key), key, result.timedOut ? undefined : result.time);
    this.lastAward = a;
    this.progress.set(key, a.progress);
    this.store.save(a.progress).catch((e: unknown) => console.warn('Could not save event progress:', e));
  }
}
