/**
 * Building footprints, for pedestrians to stay out of: outlines in a grid, added and dropped
 * with the map tiles they belong to.
 */

/** A closed footprint: corners as [x, z], metres. */
export type Outline = readonly (readonly [number, number])[];

/** Pedestrians keep this far from a wall when they leave their path, metres. */
export const WALL_GAP = 0.35;

/** What is left of a move, and the direction along the wall that turned it, if one did. */
export interface Slide {
  dx: number;
  dz: number;
  wall?: [number, number];
}

const CELL = 32;

export class Buildings {
  private readonly groups = new Map<string, Outline[]>();
  private readonly cells = new Map<string, Set<Outline>>();

  /** Adds a tile's buildings (once: a tile already there keeps what it has). */
  add(key: string, outlines: readonly Outline[]): void {
    if (this.groups.has(key)) return;
    this.groups.set(key, [...outlines]);
    for (const o of outlines)
      for (const c of cellsOf(o)) {
        const cell = this.cells.get(c) ?? new Set();
        cell.add(o);
        this.cells.set(c, cell);
      }
  }

  /** Drops a tile's buildings. */
  remove(key: string): void {
    for (const o of this.groups.get(key) ?? [])
      for (const c of cellsOf(o)) {
        const cell = this.cells.get(c);
        cell?.delete(o);
        if (cell?.size === 0) this.cells.delete(c);
      }
    this.groups.delete(key);
  }

  /** Whether (x, z) is inside a building. */
  inside(x: number, z: number): boolean {
    for (const o of this.near(x, z)) if (contains(o, x, z)) return true;
    return false;
  }

  /**
   * A move from (x, z) by (dx, dz), stopped by walls: the whole of it where the way is clear,
   * the part along the wall where it isn't, or nothing in a corner. `wall` is the direction
   * along the wall that turned it, when one did. `others` are walls too (standing cars).
   */
  slide(x: number, z: number, dx: number, dz: number, others: readonly Outline[] = []): Slide {
    if (!this.blocks(x, z, x + dx, z + dz, others)) return { dx, dz };
    const [wx, wz] = this.wallAt(x + dx, z + dz, others);
    const along = dx * wx + dz * wz;
    const wall: [number, number] = along >= 0 ? [wx, wz] : [-wx, -wz];
    const [ax, az] = [wx * along, wz * along];
    return this.blocks(x, z, x + ax, z + az, others) ? { dx: 0, dz: 0, wall } : { dx: ax, dz: az, wall };
  }

  /**
   * Whether a step goes into a building, or closer to a wall than `WALL_GAP` and nearing it.
   * One already inside may go anywhere (out).
   */
  private blocks(x0: number, z0: number, x1: number, z1: number, others: readonly Outline[]): boolean {
    for (const o of [...this.near(x1, z1), ...others]) {
      if (contains(o, x0, z0)) continue;
      if (contains(o, x1, z1)) return true;
      const d = distance(o, x1, z1).d;
      // A millimetre's slack: along a wall is not nearing it.
      if (d < WALL_GAP && d < distance(o, x0, z0).d - 1e-3 * Math.hypot(x1 - x0, z1 - z0)) return true;
    }
    return false;
  }

  /** The direction of the wall nearest (x, z). */
  private wallAt(x: number, z: number, others: readonly Outline[]): [number, number] {
    let best = { d: Infinity, wx: 1, wz: 0 };
    for (const o of [...this.near(x, z), ...others]) {
      const w = distance(o, x, z);
      if (w.d < best.d) best = w;
    }
    return [best.wx, best.wz];
  }

  private near(x: number, z: number): Iterable<Outline> {
    return this.cells.get(`${Math.floor(x / CELL)},${Math.floor(z / CELL)}`) ?? [];
  }
}

function cellsOf(o: Outline): string[] {
  const [xs, zs] = [o.map((p) => p[0]), o.map((p) => p[1])];
  const cell = (v: number) => Math.floor(v / CELL);
  const out: string[] = [];
  for (let i = cell(Math.min(...xs) - WALL_GAP); i <= cell(Math.max(...xs) + WALL_GAP); i++)
    for (let k = cell(Math.min(...zs) - WALL_GAP); k <= cell(Math.max(...zs) + WALL_GAP); k++) out.push(`${i},${k}`);
  return out;
}

function contains(o: Outline, x: number, z: number): boolean {
  let odd = false;
  for (let i = 0, j = o.length - 1; i < o.length; j = i++) {
    const [a, b] = [o[i], o[j]];
    if (a[1] > z !== b[1] > z && x < a[0] + ((z - a[1]) / (b[1] - a[1])) * (b[0] - a[0])) odd = !odd;
  }
  return odd;
}

/** The distance from (x, z) to an outline's nearest wall, and that wall's direction. */
function distance(o: Outline, x: number, z: number): { d: number; wx: number; wz: number } {
  const best = { d: Infinity, wx: 1, wz: 0 };
  for (let i = 0; i < o.length; i++) {
    const [a, b] = [o[i], o[(i + 1) % o.length]];
    const [ex, ez] = [b[0] - a[0], b[1] - a[1]];
    const len = Math.hypot(ex, ez);
    if (len === 0) continue;
    const t = Math.max(0, Math.min(1, ((x - a[0]) * ex + (z - a[1]) * ez) / (len * len)));
    const d = Math.hypot(a[0] + ex * t - x, a[1] + ez * t - z);
    if (d < best.d) [best.d, best.wx, best.wz] = [d, ex / len, ez / len];
  }
  return best;
}
