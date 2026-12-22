/**
 * Runs races in the game: picks the course, sets up an attempt (loads the course's
 * terrain, puts the car on the start line, raises the gates, loads the personal best and
 * its ghost) and keeps the best run when one is beaten. The per-tick work is in the race
 * systems (race/systems.ts); this holds what they share.
 */
import { loadGltf, worldMatrices, type DrawItem, type Renderer } from '@meridian/render';
import type { RouteRoads } from '@meridian/world-import/browser';
import { coursePoints, RoutePath, type Course } from './course.ts';
import { carId, type Ghost } from './ghost.ts';
import { bestKey, type GhostStore } from './ghost-store.ts';
import { formatTime, type RaceEvent } from './race.ts';
import { TRIGGERS, type Trigger } from '@meridian/audio';
import { gatesGlb, GHOST_OPACITY, nextGateGlb, routeArrowsGlb } from './race-scene.ts';
import { RaceRun } from './run.ts';
import { courseTraffic, type RaceTraffic } from './race-traffic.ts';

/** What the director needs from the game. */
export interface RaceHost {
  readonly tickRate: number;
  readonly carSpec: string;
  readonly renderer?: Renderer;
  /** Draw items the game adds to its scene. */
  readonly scene: Set<DrawItem>;
  /**
   * Sets up a fresh physics world with the terrain around these points (x, z) loaded and
   * kept, and the player's car at rest on the ground at (x, z) facing `yaw`, its assists
   * as they were. Every attempt starts from the same state this way, so it can replay.
   */
  setupRace(points: [number, number][], x: number, z: number, yaw: number, traffic?: RaceTraffic): Promise<void>;
  /** A race track world: its races never have traffic. */
  readonly noTraffic?: boolean;
  /** The race traffic's state hash, while the race has traffic. */
  trafficHash?(): string | undefined;
  /** Lets the terrain stream around the car only again (the race is over). */
  endRace(): void;
  groundHeight(x: number, z: number): number;
  /** Plays a race sound (the bank's event for this trigger), if the game has sound. */
  sound?(trigger: Trigger): void;
  /** The model the ghost car is drawn with. */
  ghostGlb(): Promise<Uint8Array>;
  /** The physics state hash now. */
  stateHash(): string;
  /** The world's roads (for a course's route), if it has any. */
  readonly roads?: RouteRoads;
  /** Puts the player's car back at (x, z) facing `yaw`, standing still (a reset to a gate). */
  placeCar(x: number, z: number, yaw: number): void;
}

export interface RaceResult {
  course: string;
  time: number;
  best?: number;
  improved: boolean;
  /** A countdown race lost: the clock ran out. */
  timedOut?: boolean;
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
  /** The arrows on the road along the course's route. */
  arrows?: DrawItem;
  /** The marker model's width (it is scaled to each gate's). */
  markerWidth = 1;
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
  async start(course = this.course ?? this.courses[0], replay?: Ghost): Promise<void> {
    if (!course || this.starting) return;
    this.starting = true;
    const generation = ++this.generation;
    try {
      this.run = undefined;
      this.result = undefined;
      const best = await this.best(course);
      if (generation !== this.generation) return;
      const shown = this.course;
      this.course = course;
      await this.setGhost(best);
      // A replay brings back the traffic its run was driven in, whatever the course says now.
      const traffic = replay ? replay.traffic : this.host.noTraffic ? undefined : courseTraffic(course);
      const [x, z] = course.start.at;
      await this.host.setupRace(coursePoints(course), x, z, course.start.yaw, traffic);
      if (generation !== this.generation) return;
      const route = this.route(course);
      // Once the course's ground is loaded: the gates and arrows stand on it.
      if (course !== shown || !this.gates) await this.setScene(course, route);
      if (generation !== this.generation) return;
      this.run = new RaceRun(course, this.host.tickRate, this.car, best, replay, route, traffic);
      this.events.length = 0;
    } finally {
      this.starting = false;
    }
  }

  /** The course's route on this world's roads, if it has one and its roads are all here. */
  private route(course: Course): RoutePath | undefined {
    if (!course.route?.length || !this.host.roads) return undefined;
    const path = new RoutePath(this.host.roads, course.route);
    if (path.missing.length || path.empty) {
      console.warn(
        `Course ${course.id}: route roads not in this world (${path.missing.join(', ')}); no off-route reset`,
      );
      return undefined;
    }
    return path;
  }

  /** Plays a recorded run back on its course (it must be this world's). */
  replay(ghost: Ghost): Promise<void> {
    const course = this.courses.find((c) => c.id === ghost.course);
    if (!course) return Promise.reject(new Error(`no course ${ghost.course} in ${this.world}`));
    return this.start(course, ghost);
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
    this.host.endRace();
    this.run = undefined;
    this.result = undefined;
    for (const item of [this.gates, this.marker, this.ghost, this.arrows]) if (item) this.drop(item);
    this.gates = this.marker = this.ghost = this.arrows = undefined;
    this.course = undefined;
  }

  /** Called by the race system with each tick's events. */
  onEvents(events: RaceEvent[]): void {
    if (!events.length) return;
    this.events.push(...events);
    for (const e of events) if ((TRIGGERS as readonly string[]).includes(e.kind)) this.host.sound?.(e.kind as Trigger);
    for (const e of events) if (e.reset) this.host.placeCar(e.reset.at[0], e.reset.at[1], e.reset.yaw);
    const run = this.run;
    if (run && events.some((e) => e.kind === 'timeout')) {
      this.result = {
        course: run.race.course.id,
        time: run.race.raceTicks / run.race.tickRate,
        improved: false,
        timedOut: true,
      };
      return;
    }
    if (!run?.ghost || !events.some((e) => e.kind === 'finish')) return;
    run.ghost.hash = this.host.stateHash();
    const trafficHash = run.traffic && this.host.trafficHash?.();
    if (trafficHash) run.ghost.trafficHash = trafficHash;
    // A replay only shows the result; it never replaces the best run.
    if (run.replay) {
      this.result = { course: run.race.course.id, time: run.ghost.ticks / run.race.tickRate, improved: false };
      return;
    }
    const time = run.ghost.ticks / run.race.tickRate;
    this.result = {
      course: run.race.course.id,
      time,
      best: run.best && run.best.ticks / run.best.tickRate,
      improved: run.improved,
    };
    if (run.improved) {
      this.host.sound?.('personalBest');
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

  private async setScene(course: Course, route: RoutePath | undefined): Promise<void> {
    for (const item of [this.gates, this.marker, this.arrows]) if (item) this.drop(item);
    this.arrows = route && (await this.model(routeArrowsGlb(route, (x, z) => this.host.groundHeight(x, z))));
    this.gates = await this.model(gatesGlb(course, (x, z) => this.host.groundHeight(x, z)));
    const width = Math.max(...course.gates.map((g) => g.width));
    this.markerWidth = width;
    this.marker = await this.model(nextGateGlb(width));
    for (const item of [this.gates, this.marker, this.arrows]) if (item) this.host.scene.add(item);
  }

  private async setGhost(best: Ghost | undefined): Promise<void> {
    if (!best || !this.host.renderer) {
      if (this.ghost) this.drop(this.ghost);
      this.ghost = undefined;
      return;
    }
    if (this.ghost) return;
    const asset = await loadGltf(await this.host.ghostGlb());
    for (const m of asset.materials) {
      m.opacity = GHOST_OPACITY;
      m.emissive = [m.emissive[0] + 0.05, m.emissive[1] + 0.12, m.emissive[2] + 0.25];
    }
    this.ghost = {
      model: await this.host.renderer.createModel(asset),
      matrices: worldMatrices(asset),
      inProbes: false,
      // See-through: a solid shadow under it would look like a second car.
      castShadow: false,
    };
  }
}
