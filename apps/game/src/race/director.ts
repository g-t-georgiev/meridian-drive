/**
 * Runs races in the game: picks the course, sets up an attempt (loads the course's
 * terrain, puts the car on the start line, raises the gates, loads the personal best and
 * its ghost) and keeps the best run when one is beaten. The per-tick work is in the race
 * systems (race/systems.ts); this holds what they share.
 */
import { loadGltf, placeholderCarGlb, worldMatrices, type DrawItem, type Renderer } from '@meridian/render';
import { coursePoints, type Course } from './course.ts';
import { carId, type Ghost } from './ghost.ts';
import { bestKey, type GhostStore } from './ghost-store.ts';
import { formatTime, type RaceEvent } from './race.ts';
import { gatesGlb, GHOST_OPACITY, nextGateGlb } from './race-scene.ts';
import { RaceRun } from './run.ts';

/** What the director needs from the game. */
export interface RaceHost {
  readonly tickRate: number;
  readonly carSpec: string;
  readonly renderer?: Renderer;
  /** Draw items the game adds to its scene. */
  readonly scene: Set<DrawItem>;
  /** Loads the terrain around these points (x, z) before returning. */
  loadTerrain(points: [number, number][]): Promise<void>;
  /** Puts the player's car at (x, z) on the ground, at rest, facing `yaw`. */
  resetPlayer(x: number, z: number, yaw: number): void;
  groundHeight(x: number, z: number): number;
}

export interface RaceResult {
  course: string;
  time: number;
  best?: number;
  improved: boolean;
}

export class RaceDirector {
  readonly courses: Course[];
  readonly world: string;
  private readonly host: RaceHost;
  private readonly store: GhostStore;
  readonly car: string;
  course?: Course;
  run?: RaceRun;
  /** Events since the HUD last looked (it clears them). */
  readonly events: RaceEvent[] = [];
  /** The last finished attempt. */
  result?: RaceResult;
  /** Draw items while a course is set up: its gates, the next-gate marker and the ghost. */
  gates?: DrawItem;
  marker?: DrawItem;
  ghost?: DrawItem;
  private starting = false;
  /** Bumped on every start, so a slow start that was overtaken drops its result. */
  private generation = 0;

  constructor(host: RaceHost, store: GhostStore, world: string, courses: Course[]) {
    this.host = host;
    this.store = store;
    this.world = world;
    this.courses = courses.filter((c) => c.world === world);
    this.car = carId(host.carSpec);
  }

  groundHeight(x: number, z: number): number {
    return this.host.groundHeight(x, z);
  }

  /** The personal best for a course (with this car), if any. */
  async best(course: Course): Promise<Ghost | undefined> {
    try {
      return await this.store.load(bestKey(this.world, course.id, this.car));
    } catch (e) {
      console.warn('Could not read the personal best:', e);
      return undefined;
    }
  }

  /**
   * Starts (or restarts) a course: the countdown begins once its terrain is loaded and the
   * car is on the start line. Without a course, the current one or the first.
   */
  async start(course = this.course ?? this.courses[0]): Promise<void> {
    if (!course || this.starting) return;
    this.starting = true;
    const generation = ++this.generation;
    try {
      this.run = undefined;
      this.result = undefined;
      const [best] = await Promise.all([this.best(course), this.host.loadTerrain(coursePoints(course))]);
      if (generation !== this.generation) return;
      if (course !== this.course) await this.setScene(course);
      this.course = course;
      await this.setGhost(best);
      this.host.resetPlayer(course.start.at[0], course.start.at[1], course.start.yaw);
      this.run = new RaceRun(course, this.host.tickRate, this.car, best);
      this.events.length = 0;
    } finally {
      this.starting = false;
    }
  }

  /** The next course of this world (for the "next course" key). */
  nextCourse(): Course | undefined {
    if (!this.courses.length) return undefined;
    const i = this.course ? this.courses.indexOf(this.course) : -1;
    return this.courses[(i + 1) % this.courses.length];
  }

  /** Leaves the race: the gates and the ghost go, the car stays where it is. */
  stop(): void {
    this.generation++;
    this.run = undefined;
    this.result = undefined;
    for (const item of [this.gates, this.marker, this.ghost]) if (item) this.drop(item);
    this.gates = this.marker = this.ghost = undefined;
    this.course = undefined;
  }

  /** Called by the race system with each tick's events. */
  onEvents(events: RaceEvent[]): void {
    if (!events.length) return;
    this.events.push(...events);
    const run = this.run;
    if (!run?.ghost || !events.some((e) => e.kind === 'finish')) return;
    const time = run.ghost.ticks / run.race.tickRate;
    this.result = {
      course: run.race.course.id,
      time,
      best: run.best && run.best.ticks / run.best.tickRate,
      improved: run.improved,
    };
    if (run.improved) {
      const ghost = run.ghost;
      this.store.save(bestKey(this.world, ghost.course, this.car), ghost).catch((e: unknown) => {
        console.warn(`Could not save the personal best (${formatTime(time)}):`, e);
      });
    }
  }

  private drop(item: DrawItem): void {
    this.host.scene.delete(item);
    item.model.destroy();
  }

  private async model(glb: Uint8Array): Promise<DrawItem | undefined> {
    const renderer = this.host.renderer;
    if (!renderer) return undefined;
    const asset = await loadGltf(glb);
    return { model: await renderer.createModel(asset), matrices: worldMatrices(asset), inProbes: false };
  }

  private async setScene(course: Course): Promise<void> {
    for (const item of [this.gates, this.marker]) if (item) this.drop(item);
    this.gates = await this.model(gatesGlb(course, (x, z) => this.host.groundHeight(x, z)));
    const width = Math.max(...course.gates.map((g) => g.width));
    this.marker = await this.model(nextGateGlb(width));
    for (const item of [this.gates, this.marker]) if (item) this.host.scene.add(item);
  }

  private async setGhost(best: Ghost | undefined): Promise<void> {
    if (!best || !this.host.renderer) {
      if (this.ghost) this.drop(this.ghost);
      this.ghost = undefined;
      return;
    }
    if (this.ghost) return;
    const asset = await loadGltf(placeholderCarGlb());
    for (const m of asset.materials) {
      m.opacity = GHOST_OPACITY;
      m.emissive = [m.emissive[0] + 0.05, m.emissive[1] + 0.12, m.emissive[2] + 0.25];
    }
    this.ghost = {
      model: await this.host.renderer.createModel(asset),
      matrices: worldMatrices(asset),
      inProbes: false,
    };
  }
}
