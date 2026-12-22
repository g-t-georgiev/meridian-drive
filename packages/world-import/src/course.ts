/**
 * A race course: content JSON (`content/races/<world>/<id>.json`, schemaVersion 2; version 1
 * files are migrated on load) with a start pose and an ordered list of gates. A sprint ends at
 * its last gate; a circuit's lap ends back through its first gate (put it at the start line),
 * `laps` times.
 *
 * A gate is a line across the road: its centre, the heading a car crosses it on (radians
 * about +Y, 0 = towards +Z, as the game's yaw) and its width. A car passes it when its
 * centre moves from behind the line to in front of it, within the width, during one tick.
 * Its kind says how it looks and counts:
 *
 * - `checkpoint` (the default): an arch; passed in order, with a split.
 * - `sector`: invisible; a split where the car crosses it, never required (passing a later
 *   gate first skips it, without a split).
 * - `bonus`: an arch in gold; in a countdown race it adds `bonus` seconds to the clock.
 * - `slalom`: a pole at `at`; the car must pass on its `side` (the gate line runs from the
 *   pole `width` metres out that side).
 * - `pair`: two cones `width` apart (a narrow gate), passed between them.
 *
 * A course may give `countdown` seconds: the clock counts down from it instead of up, bonus
 * gates add to it, and the race is lost when it runs out. A course may also keep its `route`,
 * the road chain it follows (road graph edge ids in driving order): a car that leaves it for
 * `offRoute.seconds`, or by more than `offRoute.metres`, is put back on it where it left it.
 *
 * `traffic` puts AI traffic on the roads during the race (`off` by default). It is the same
 * on every attempt: it comes from `trafficSeed` (or one made from the course id), so a run
 * with traffic still replays exactly.
 */

export const COURSE_SCHEMA_VERSION = 2;

export type GateKind = 'checkpoint' | 'sector' | 'bonus' | 'slalom' | 'pair';
export const GATE_KINDS: readonly GateKind[] = ['checkpoint', 'sector', 'bonus', 'slalom', 'pair'];

export interface Gate {
  /** Centre (a slalom gate: the pole), world metres (x east, z south). */
  at: [number, number];
  /** Direction of travel through the gate, radians about +Y (0 = +Z). */
  heading: number;
  /** Width of the gate, metres (a slalom gate: how far out from the pole it counts). */
  width: number;
  /** How it looks and counts (default `checkpoint`). */
  kind?: GateKind;
  /** A `bonus` gate: seconds it adds in a countdown race. */
  bonus?: number;
  /** A `slalom` gate: the side of the pole to pass on, as the driver sees it. */
  side?: 'left' | 'right';
}

/** How far a car may stray from a course's route before it is put back on it where it left it. */
export interface OffRoute {
  /** Off the road for this long, seconds. */
  seconds: number;
  /** Or this far from it at once, metres. */
  metres: number;
}

/** Off-route limits when a course gives none: 4 s off the road, or 30 m from it. */
export const DEFAULT_OFF_ROUTE: OffRoute = { seconds: 10, metres: 60 };

export type TrafficLevel = 'off' | 'light' | 'normal';
export const TRAFFIC_LEVELS: readonly TrafficLevel[] = ['off', 'light', 'normal'];

export interface Course {
  schemaVersion: 2;
  id: string;
  name: string;
  /** The world it runs in (`?world=` name). */
  world: string;
  kind: 'sprint' | 'circuit';
  /** Laps (circuits only; sprints are 1). */
  laps: number;
  /** Where the car waits for the start lights. */
  start: { at: [number, number]; yaw: number };
  gates: Gate[];
  /** A countdown race: seconds on the clock at the green light. */
  countdown?: number;
  /** The road chain the course follows: road graph edge ids, in driving order. */
  route?: string[];
  /** Limits for leaving the route (defaults `DEFAULT_OFF_ROUTE`). */
  offRoute?: OffRoute;
  /** AI traffic during the race (default `off`). */
  traffic?: TrafficLevel;
  /** Seeds the race's traffic (default: made from the id); a 32-bit unsigned integer. */
  trafficSeed?: number;
}

/**
 * The seed a course's race traffic starts from: its `trafficSeed`, or a hash of its id
 * (FNV-1a), so two courses don't share their traffic by default.
 */
export function courseTrafficSeed(c: Pick<Course, 'id' | 'trafficSeed'>): number {
  if (c.trafficSeed !== undefined) return c.trafficSeed;
  let h = 0x811c9dc5;
  for (let i = 0; i < c.id.length; i++) h = Math.imul(h ^ c.id.charCodeAt(i), 0x01000193) >>> 0;
  return h;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const point = (v: unknown): v is [number, number] => Array.isArray(v) && v.length === 2 && v.every(finite);

/** A gate's kind (`checkpoint` when it gives none). */
export const gateKind = (g: Gate): GateKind => g.kind ?? 'checkpoint';

/**
 * A course file in an older schema brought up to this one. Version 1 had no gate kinds,
 * countdown or route: its gates are checkpoints.
 */
export function migrateCourse(json: unknown): unknown {
  const c = json as { schemaVersion?: unknown } | null;
  if (c && typeof c === 'object' && c.schemaVersion === 1) return { ...c, schemaVersion: 2 };
  return json;
}

/** Validates course JSON (migrating older versions); throws with what's wrong. */
export function parseCourse(json: unknown): Course {
  const c = migrateCourse(json) as Partial<Course>;
  const fail = (what: string): never => {
    throw new Error(`course ${typeof c?.id === 'string' ? c.id : '?'}: ${what}`);
  };
  if (!c || typeof c !== 'object') fail('expected an object');
  if (c.schemaVersion !== COURSE_SCHEMA_VERSION)
    fail(`schemaVersion ${String(c.schemaVersion)} is not supported (expected 1 or ${COURSE_SCHEMA_VERSION})`);
  if (typeof c.id !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(c.id)) fail('id must be lower-case words with dashes');
  if (typeof c.name !== 'string' || !c.name) fail('needs a name');
  if (typeof c.world !== 'string' || !c.world) fail('needs a world');
  if (c.kind !== 'sprint' && c.kind !== 'circuit') fail('kind must be "sprint" or "circuit"');
  const laps = c.kind === 'sprint' ? 1 : c.laps;
  if (!Number.isInteger(laps) || laps! < 1 || laps! > 99) fail('laps must be 1 to 99');
  if (!c.start || !point(c.start.at) || !finite(c.start.yaw)) fail('start needs at [x, z] and yaw');
  if (!Array.isArray(c.gates) || c.gates.length < (c.kind === 'circuit' ? 3 : 1))
    fail(c.kind === 'circuit' ? 'a circuit needs at least 3 gates' : 'needs at least one gate');
  c.gates!.forEach((g, i) => {
    if (!g || !point(g.at) || !finite(g.heading) || !finite(g.width) || g.width <= 0)
      fail(`gate ${i} needs at [x, z], heading and a positive width`);
    if (g.kind !== undefined && !GATE_KINDS.includes(g.kind))
      fail(`gate ${i}: kind must be one of ${GATE_KINDS.join(', ')}`);
    if (g.kind === 'bonus' && (!finite(g.bonus) || g.bonus <= 0)) fail(`gate ${i}: a bonus gate needs bonus seconds`);
    if (g.kind === 'slalom' && g.side !== 'left' && g.side !== 'right')
      fail(`gate ${i}: a slalom gate needs side "left" or "right"`);
  });
  // The finish line (a circuit's first gate, a sprint's last) is always a gate to pass.
  const finish = c.kind === 'circuit' ? c.gates![0] : c.gates![c.gates!.length - 1];
  if (gateKind(finish) === 'sector') fail('the finish gate cannot be a sector gate');
  if (c.countdown !== undefined && (!finite(c.countdown) || c.countdown <= 0))
    fail('countdown must be a positive number of seconds');
  if (c.route !== undefined && (!Array.isArray(c.route) || !c.route.every((r) => typeof r === 'string' && r)))
    fail('route must be a list of road ids');
  if (
    c.offRoute !== undefined &&
    (!finite(c.offRoute?.seconds) || !finite(c.offRoute?.metres) || c.offRoute.seconds <= 0 || c.offRoute.metres <= 0)
  )
    fail('offRoute needs positive seconds and metres');
  if (c.traffic !== undefined && !TRAFFIC_LEVELS.includes(c.traffic))
    fail(`traffic must be one of ${TRAFFIC_LEVELS.join(', ')}`);
  if (
    c.trafficSeed !== undefined &&
    (!Number.isInteger(c.trafficSeed) || c.trafficSeed < 0 || c.trafficSeed > 0xffffffff)
  )
    fail('trafficSeed must be a 32-bit unsigned integer');
  return { ...(c as Course), laps: laps! };
}

/**
 * Whether moving from `a` to `b` (x, z) passes through the gate forwards. Crossing it
 * backwards, or beside it, doesn't count; a slalom gate counts only on its side of the pole.
 */
export function crossesGate(g: Gate, a: readonly number[], b: readonly number[]): boolean {
  const [fx, fz] = [Math.sin(g.heading), Math.cos(g.heading)];
  // Signed distance along the direction of travel, before and after.
  const da = (a[0] - g.at[0]) * fx + (a[1] - g.at[1]) * fz;
  const db = (b[0] - g.at[0]) * fx + (b[1] - g.at[1]) * fz;
  if (!(da < 0 && db >= 0)) return false;
  const t = da / (da - db);
  const [x, z] = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  // Distance from the centre along the gate line, positive to the driver's left.
  const side = (x - g.at[0]) * fz - (z - g.at[1]) * fx;
  if (gateKind(g) === 'slalom') return g.side === 'left' ? side >= 0 && side <= g.width : side <= 0 && side >= -g.width;
  return Math.abs(side) <= g.width / 2;
}

/** The gates in the order a car meets them, over every lap (a circuit's last is its first gate again). */
export function gateSequence(c: Course): { gate: Gate; index: number; lap: number; lapEnd: boolean }[] {
  const out: { gate: Gate; index: number; lap: number; lapEnd: boolean }[] = [];
  if (c.kind === 'sprint') {
    c.gates.forEach((gate, index) => out.push({ gate, index, lap: 0, lapEnd: index === c.gates.length - 1 }));
    return out;
  }
  for (let lap = 0; lap < c.laps; lap++) {
    for (let i = 1; i < c.gates.length; i++) out.push({ gate: c.gates[i], index: i, lap, lapEnd: false });
    out.push({ gate: c.gates[0], index: 0, lap, lapEnd: true });
  }
  return out;
}

/** Points along the course (start, gates, and every ≤`step` m between) for loading its terrain. */
export function coursePoints(c: Course, step = 100): [number, number][] {
  const stops: [number, number][] = [c.start.at, ...c.gates.map((g) => g.at)];
  if (c.kind === 'circuit') stops.push(c.gates[0].at);
  const out: [number, number][] = [stops[0]];
  for (let i = 1; i < stops.length; i++) {
    const [a, b] = [stops[i - 1], stops[i]];
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
    for (let k = 1; k <= n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  }
  return out;
}

/**
 * A course as its content file is written: an object per block, `[x, z]` points on one line
 * (as the formatter leaves them), so the editor's saves diff cleanly.
 */
export function stringifyCourse(c: Course): string {
  const json = JSON.stringify(c, null, 2);
  return `${json.replace(/\[\s*(-?[\d.e+-]+(?:,\s*-?[\d.e+-]+)*)\s*\]/g, (_, nums: string) => `[${nums.split(/,\s*/).join(', ')}]`)}\n`;
}
