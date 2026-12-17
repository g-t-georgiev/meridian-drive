/**
 * A race course: content JSON (`content/races/<world>/<id>.json`, schemaVersion 1) with a
 * start pose and an ordered list of gates. A sprint ends at its last gate; a circuit's lap
 * ends back through its first gate (put it at the start line), `laps` times.
 *
 * A gate is a line across the road: its centre, the heading a car crosses it on (radians
 * about +Y, 0 = towards +Z, as the game's yaw) and its width. A car passes it when its
 * centre moves from behind the line to in front of it, within the width, during one tick.
 */

export const COURSE_SCHEMA_VERSION = 1;

export interface Gate {
  /** Centre, world metres (x east, z south). */
  at: [number, number];
  /** Direction of travel through the gate, radians about +Y (0 = +Z). */
  heading: number;
  /** Width of the gate, metres. */
  width: number;
}

export interface Course {
  schemaVersion: 1;
  id: string;
  name: string;
  /** The world it runs in (`?world=` name). */
  world: string;
  kind: 'sprint' | 'circuit';
  /** Laps (circuits only; sprints are 1). */
  laps: number;
  /** Where the car waits for the countdown. */
  start: { at: [number, number]; yaw: number };
  gates: Gate[];
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const point = (v: unknown): v is [number, number] => Array.isArray(v) && v.length === 2 && v.every(finite);

/** Validates course JSON; throws with what's wrong. */
export function parseCourse(json: unknown): Course {
  const c = json as Partial<Course>;
  const fail = (what: string): never => {
    throw new Error(`course ${typeof c?.id === 'string' ? c.id : '?'}: ${what}`);
  };
  if (!c || typeof c !== 'object') fail('expected an object');
  if (c.schemaVersion !== COURSE_SCHEMA_VERSION)
    fail(`schemaVersion ${String(c.schemaVersion)} is not supported (expected ${COURSE_SCHEMA_VERSION})`);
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
  });
  return { ...(c as Course), laps: laps! };
}

/**
 * Whether moving from `a` to `b` (x, z) passes through the gate forwards. Crossing it
 * backwards, or beside it, doesn't count.
 */
export function crossesGate(g: Gate, a: readonly number[], b: readonly number[]): boolean {
  const [fx, fz] = [Math.sin(g.heading), Math.cos(g.heading)];
  // Signed distance along the direction of travel, before and after.
  const da = (a[0] - g.at[0]) * fx + (a[1] - g.at[1]) * fz;
  const db = (b[0] - g.at[0]) * fx + (b[1] - g.at[1]) * fz;
  if (!(da < 0 && db >= 0)) return false;
  const t = da / (da - db);
  const [x, z] = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  // Distance from the centre along the gate line (perpendicular to travel).
  const side = (x - g.at[0]) * fz - (z - g.at[1]) * fx;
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
