/**
 * Race courses in the editor: the world's courses (`content/races/<world>/<id>.json`), the
 * one being edited, and its edits with undo and redo. Gates are placed on roads: a new or
 * moved gate takes the road's direction there (pointing on from the gate before it) and a
 * width that spans the road with room to spare. The start pose faces the first gate along
 * its road. A course can also keep its route (the roads it follows, picked one road at a time
 * with the shortest way between picks) and have its gates laid out along it (`autoGates`).
 */
import {
  autoGates,
  COURSE_SCHEMA_VERSION,
  extendRoute,
  parseCourse,
  remapRoute,
  RoutePath,
  type AutoGateOptions,
  type Course,
  type Gate,
  type GateKind,
  type RouteRoads,
} from '@meridian/world-import/browser';

type P2 = [number, number];

/** The road under a point: its direction of travel there (unit x, z) and its width, metres. */
export type RoadAt = (x: number, z: number) => { dir: P2; width: number } | undefined;

/** Room a gate leaves either side of the road, metres. */
export const GATE_MARGIN = 3;
/** Gate width away from any road, metres. */
export const DEFAULT_GATE_WIDTH = 24;
/** A narrow gate's width (cone pairs, slalom poles), metres. */
export const NARROW_GATE_WIDTH = 6;
/** A new bonus gate's seconds. */
export const DEFAULT_BONUS = 5;

const r1 = (v: number) => Math.round(v * 10) / 10;
const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
/** Heading (radians about +Y, 0 = +Z) of an x, z direction. */
export const headingOf = (dx: number, dz: number): number => Math.atan2(dx, dz);

export class CourseStore {
  courses: Course[];
  /** The course being edited (a copy; saved back with `save`). */
  course?: Course;
  /** The selected gate, or -1 for the start pose. */
  selected?: number;
  /** True when the course has changes not yet saved. */
  dirty = false;
  private readonly history: (Course | undefined)[] = [];
  private readonly undone: (Course | undefined)[] = [];
  private listeners: (() => void)[] = [];
  readonly world: string;
  private readonly roadAt: RoadAt;
  private readonly roads: () => RouteRoads | undefined;

  constructor(world: string, courses: Course[], roadAt: RoadAt, roads: () => RouteRoads | undefined = () => undefined) {
    this.world = world;
    this.roadAt = roadAt;
    this.roads = roads;
    this.courses = courses.filter((c) => c.world === world);
  }

  onChange(fn: () => void): void {
    this.listeners.push(fn);
  }

  private changed(): void {
    for (const fn of this.listeners) fn();
  }

  /** Opens course `id` for editing (undefined: none). */
  open(id: string | undefined): void {
    const c = this.courses.find((x) => x.id === id);
    this.course = c ? structuredClone(c) : undefined;
    this.selected = undefined;
    this.history.length = this.undone.length = 0;
    this.dirty = false;
    this.changed();
  }

  /** A new sprint with no gates yet, starting at `at` (placed with the start tool). */
  create(name: string): Course {
    const base =
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'course';
    let id = base;
    for (let k = 2; this.courses.some((c) => c.id === id); k++) id = `${base}-${k}`;
    const course: Course = {
      schemaVersion: COURSE_SCHEMA_VERSION,
      id,
      name,
      world: this.world,
      kind: 'sprint',
      laps: 1,
      start: { at: [0, 0], yaw: 0 },
      gates: [],
    };
    this.course = course;
    this.selected = undefined;
    this.history.length = this.undone.length = 0;
    this.dirty = true;
    this.changed();
    return course;
  }

  private commit(next: Course): void {
    this.history.push(this.course && structuredClone(this.course));
    this.undone.length = 0;
    this.course = next;
    this.dirty = true;
    this.changed();
  }

  private edit(fn: (c: Course) => void): boolean {
    if (!this.course) return false;
    const next = structuredClone(this.course);
    fn(next);
    this.commit(next);
    return true;
  }

  undo(): boolean {
    if (!this.history.length) return false;
    this.undone.push(this.course && structuredClone(this.course));
    this.course = this.history.pop();
    this.dirty = true;
    this.changed();
    return true;
  }

  redo(): boolean {
    if (!this.undone.length) return false;
    this.history.push(this.course && structuredClone(this.course));
    this.course = this.undone.pop();
    this.dirty = true;
    this.changed();
    return true;
  }

  /** The stops in driving order: the start, then every gate. */
  private stops(c: Course): P2[] {
    return [c.start.at, ...c.gates.map((g) => g.at)];
  }

  /**
   * A gate at `at`, along the road there, facing on from `prev` (or back towards `next`
   * when it is the first).
   */
  private gateAt(at: P2, prev?: P2, next?: P2): Gate {
    const road = this.roadAt(at[0], at[1]);
    let [dx, dz] = road?.dir ?? [0, 1];
    const [fx, fz] = prev ? [at[0] - prev[0], at[1] - prev[1]] : next ? [next[0] - at[0], next[1] - at[1]] : [dx, dz];
    if (!road && (fx || fz)) [dx, dz] = [fx, fz];
    if (dx * fx + dz * fz < 0) [dx, dz] = [-dx, -dz];
    return {
      at: [r1(at[0]), r1(at[1])],
      heading: r4(headingOf(dx, dz)),
      width: road ? Math.ceil(road.width + 2 * GATE_MARGIN) : DEFAULT_GATE_WIDTH,
    };
  }

  /**
   * Adds a gate at `at`: after the selected gate (after the start, with the start
   * selected), or at the end. Selects it.
   */
  addGate(at: P2): boolean {
    return this.edit((c) => {
      const k = this.selected === undefined ? c.gates.length : this.selected + 1;
      const stops = this.stops(c);
      c.gates.splice(k, 0, this.gateAt(at, stops[k], stops[k + 1]));
      // A new first gate: the start turns to face it (along its road).
      if (k === 0) c.start.yaw = this.gateAt(c.start.at, undefined, c.gates[0].at).heading;
      this.selected = k;
    });
  }

  /** Moves gate `i` (or the start pose, -1) to `at`, along the road there. */
  move(i: number, at: P2): boolean {
    return this.edit((c) => {
      const stops = this.stops(c);
      if (i < 0) {
        const g = this.gateAt(at, undefined, stops[1]);
        c.start = { at: g.at, yaw: g.heading };
      } else if (c.gates[i]) c.gates[i] = { ...this.gateAt(at, stops[i], stops[i + 2]), width: c.gates[i].width };
    });
  }

  /** Puts the start pose at `at`, facing along the road towards the first gate. */
  setStart(at: P2): boolean {
    this.selected = -1;
    return this.move(-1, at);
  }

  deleteGate(i: number): boolean {
    if (!this.course?.gates[i]) return false;
    return this.edit((c) => {
      c.gates.splice(i, 1);
      this.selected = c.gates.length ? Math.min(i, c.gates.length - 1) : undefined;
    });
  }

  /** Turns gate `i` (or the start, -1) round by `radians` (pi: reverses it). */
  turn(i: number, radians: number): boolean {
    return this.edit((c) => {
      const wrap = (a: number) => r4(Math.atan2(Math.sin(a + radians), Math.cos(a + radians)));
      if (i < 0) c.start.yaw = wrap(c.start.yaw);
      else if (c.gates[i]) c.gates[i].heading = wrap(c.gates[i].heading);
    });
  }

  /** Widens (or narrows) gate `i` by `metres`, never under 4 m. */
  widen(i: number, metres: number): boolean {
    if (!this.course?.gates[i]) return false;
    return this.edit((c) => {
      c.gates[i].width = Math.max(4, c.gates[i].width + metres);
    });
  }

  /**
   * Sets the course's name, kind, laps, countdown and traffic (`undefined` takes the countdown
   * or the traffic level away: no clock, the default traffic).
   */
  setInfo(info: Partial<Pick<Course, 'name' | 'kind' | 'laps' | 'countdown' | 'traffic'>>): boolean {
    return this.edit((c) => {
      Object.assign(c, info);
      if (c.kind === 'sprint') c.laps = 1;
      if ('countdown' in info && info.countdown === undefined) delete c.countdown;
      if ('traffic' in info && info.traffic === undefined) delete c.traffic;
    });
  }

  /**
   * Makes gate `i` a gate of `kind`, with what that kind needs: bonus seconds, the side of a
   * slalom pole, a narrow width for a pole or a cone pair.
   */
  setKind(i: number, kind: GateKind): boolean {
    if (!this.course?.gates[i]) return false;
    return this.edit((c) => {
      const g = c.gates[i];
      const was = g.kind ?? 'checkpoint';
      delete g.bonus;
      delete g.side;
      if (kind === 'checkpoint') delete g.kind;
      else g.kind = kind;
      if (kind === 'bonus') g.bonus = DEFAULT_BONUS;
      if (kind === 'slalom') g.side = 'left';
      const narrow = (k: GateKind) => k === 'slalom' || k === 'pair';
      if (narrow(kind) && !narrow(was)) g.width = NARROW_GATE_WIDTH;
      else if (!narrow(kind) && narrow(was)) {
        const road = this.roadAt(g.at[0], g.at[1]);
        g.width = road ? Math.ceil(road.width + 2 * GATE_MARGIN) : DEFAULT_GATE_WIDTH;
      }
    });
  }

  /** Sets a bonus gate's seconds or a slalom gate's side. */
  setGate(i: number, patch: Partial<Pick<Gate, 'bonus' | 'side'>>): boolean {
    if (!this.course?.gates[i]) return false;
    return this.edit((c) => Object.assign(c.gates[i], patch));
  }

  /** The course's route as one path (for drawing it), if it has one. */
  routePath(): RoutePath | undefined {
    const roads = this.roads();
    const route = this.course?.route;
    return roads && route?.length ? new RoutePath(roads, route) : undefined;
  }

  /**
   * Adds road `id` to the route: straight on when it joins the route's end, otherwise by the
   * shortest way there. False when it can't be reached.
   */
  addToRoute(id: string): boolean {
    const roads = this.roads();
    if (!roads || !this.course) return false;
    const before = this.course.route ?? [];
    const route = extendRoute(roads, before, id);
    if (route.length === before.length) return false;
    return this.edit((c) => {
      c.route = route;
    });
  }

  /** Takes the last pick off the route (the road, or the way to it). */
  undoRouteStep(): boolean {
    const route = this.course?.route;
    if (!route?.length) return false;
    return this.edit((c) => {
      c.route = route.slice(0, -1);
      if (!c.route.length) delete c.route;
    });
  }

  clearRoute(): boolean {
    if (!this.course?.route) return false;
    return this.edit((c) => {
      delete c.route;
    });
  }

  /** Lays the course's start and gates out along its route (replacing its gates). */
  autoGates(options: AutoGateOptions = {}): boolean {
    const roads = this.roads();
    const route = this.course?.route;
    if (!roads || !route?.length) return false;
    const laid = autoGates(roads, route, options);
    return this.edit((c) => {
      c.kind = laid.kind;
      if (laid.kind === 'sprint') c.laps = 1;
      c.start = laid.start;
      c.gates = laid.gates;
      this.selected = undefined;
    });
  }

  /** The stop (gate index, or -1 for the start) within `radius` metres of (x, z), nearest first. */
  pick(x: number, z: number, radius: number): number | undefined {
    if (!this.course) return undefined;
    let best: number | undefined;
    let bestD = radius;
    this.stops(this.course).forEach((p, k) => {
      const d = Math.hypot(p[0] - x, p[1] - z);
      if (d < bestD) [best, bestD] = [k - 1, d];
    });
    return best;
  }

  /** The course, checked as the game will check it (throws with what's wrong). */
  checked(): Course {
    if (!this.course) throw new Error('no course open');
    return parseCourse(this.course);
  }

  /**
   * Courses whose routes run over roads that have since been cut in two (`pieces`, from the
   * world's split and junction edits): their routes are remapped to the pieces, in driving
   * order, in the list and in the open course. Returns the courses changed, to be saved.
   */
  remapRoutes(pieces: ReadonlyMap<string, readonly [string, string]>): Course[] {
    const roads = this.roads();
    if (!roads || !pieces.size) return [];
    const changed: Course[] = [];
    this.courses = this.courses.map((c) => {
      if (!c.route?.length) return c;
      const route = remapRoute(roads, c.route, pieces, c.start.at);
      if (route.join() === c.route.join()) return c;
      const next = { ...c, route };
      changed.push(next);
      if (this.course?.id === c.id) this.course = { ...this.course, route };
      return next;
    });
    if (changed.length) this.changed();
    return changed;
  }

  /** Records a successful save: the list keeps the saved copy. */
  saved(): void {
    if (!this.course) return;
    const copy = structuredClone(this.course);
    const i = this.courses.findIndex((c) => c.id === copy.id);
    if (i < 0) this.courses.push(copy);
    else this.courses[i] = copy;
    this.dirty = false;
    this.changed();
  }
}
