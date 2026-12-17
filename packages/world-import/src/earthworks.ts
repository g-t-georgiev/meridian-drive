/**
 * Road earthworks: a road whose height was edited (its own profile, not the ground's) gets
 * ground that meets it. The world build reshapes the terrain under and beside it:
 *
 * - **Embankment or cut.** Under the road and a shoulder the ground sits just below the
 *   road surface; beyond, a side slope (about 1:1.5) blends back into the original ground,
 *   over at least a few metres. Above the ground this is fill, below it a cut.
 * - **Deck.** Where the road is more than `DECK_ABOVE` metres over the original ground it
 *   becomes a deck on supports instead, and the ground under it is left alone. The fill
 *   rises to the deck's ends and rounds off there like an abutment, so the change from
 *   embankment to deck needs no special case.
 *
 * Every other road on the ground is levelled too (`levelledRoad`): the ground across it is
 * made flat, out past its edges to the next height sample, at a smoothed profile of the ground
 * along it. Without this a road on a hillside takes the slope of the ground across its width
 * (on Hollywood's hill roads up to 30° and more), and cars slide off it.
 *
 * Per road, `RoadCurve.mode` (the hybrid-map overlay) picks: `auto` (the default: fill or
 * cut, a deck where high), `embankment` (never a deck) or `bridge` (all deck, no fill).
 *
 * The same code runs in the world build (Node) and the editor (browser), so both show the
 * same ground.
 */

type V3 = [number, number, number];

export type EarthworksMode = 'auto' | 'embankment' | 'bridge';
export const EARTHWORKS_MODES: readonly EarthworksMode[] = ['auto', 'embankment', 'bridge'];

/** Above this height over the original ground, `auto` builds a deck, metres. */
export const DECK_ABOVE = 4;
/** Flat ground either side of the carriageway before the side slope starts, metres. */
export const SHOULDER = 1;
/** Side slope, horizontal metres per metre of height (1:1.5). */
export const SIDE_SLOPE = 1.5;
/** The shortest side slope, so even a small change blends gently, metres. */
export const MIN_BLEND = 3;
/**
 * Flat ground either side of a levelled road (one that keeps the ground's heights), metres:
 * a little more than the heightfield's spacing (4 m), so the samples just past the road's
 * edges are level with it too and the road is flat all the way across.
 */
export const LEVEL_SHOULDER = 4.5;
/** Spacing of a levelled road's profile, metres. */
const LEVEL_STEP = 4;
/** Half the window its profile is smoothed over, metres. */
const LEVEL_SMOOTH = 6;
/** How far under the road surface the shaped ground sits, metres (so it never pokes through). */
export const GROUND_BELOW_ROAD = 0.12;
/** Decks shorter than this become embankment (a stub of bridge looks wrong), metres. */
const MIN_DECK = 8;
/** Embankment between two decks shorter than this joins them into one deck, metres. */
const MIN_GAP = 12;

/**
 * Where a road with these heights becomes a deck, as [start, end] stations. `stations` and
 * `offsets` (road height minus original ground) are per centreline point.
 */
export function deckSpans(stations: number[], offsets: number[], mode: EarthworksMode = 'auto'): [number, number][] {
  const total = stations[stations.length - 1] ?? 0;
  if (mode === 'bridge') return total > 0 ? [[0, total]] : [];
  if (mode === 'embankment' || stations.length < 2) return [];
  const spans: [number, number][] = [];
  let start: number | undefined;
  // Where the offset crosses DECK_ABOVE between two points, by linear interpolation.
  const cross = (i: number) => {
    const [a, b] = [offsets[i - 1], offsets[i]];
    const t = (DECK_ABOVE - a) / (b - a);
    return stations[i - 1] + (stations[i] - stations[i - 1]) * t;
  };
  for (let i = 0; i < stations.length; i++) {
    const high = offsets[i] > DECK_ABOVE;
    if (high && start === undefined) start = i === 0 ? 0 : cross(i);
    if (!high && start !== undefined) {
      spans.push([start, cross(i)]);
      start = undefined;
    }
  }
  if (start !== undefined) spans.push([start, total]);
  const merged: [number, number][] = [];
  for (const s of spans) {
    const last = merged[merged.length - 1];
    if (last && s[0] - last[1] < MIN_GAP) last[1] = s[1];
    else merged.push([s[0], s[1]]);
  }
  return merged.filter(([a, b]) => b - a >= MIN_DECK);
}

/** Whether station `s` lies on one of `spans`. */
export const onDeck = (spans: readonly (readonly [number, number])[] | undefined, s: number): boolean =>
  !!spans?.some(([a, b]) => s >= a && s <= b);

/**
 * A road the ground is shaped to: its centreline with heights, half its width, its deck
 * spans and its banking per point (radians, positive raises the left edge).
 */
export interface GradedRoad {
  points: readonly (readonly number[])[];
  halfWidth: number;
  decks?: readonly (readonly [number, number])[];
  bank?: readonly number[];
  /** Flat ground either side of the carriageway, metres (default `SHOULDER`). */
  shoulder?: number;
}

interface Segment {
  a: V3;
  b: V3;
  halfWidth: number;
  shoulder: number;
  /** tan(banking) at a and b: the rise per metre to the left of travel. */
  tilt: [number, number];
}

const CELL = 32;

/** The ground with the earthworks of a set of roads. */
export class Earthworks {
  private readonly cells = new Map<string, Segment[]>();
  private readonly ground: (x: number, z: number) => number;
  readonly segments: number;

  /** `ground`: the original ground height (before earthworks). */
  constructor(roads: Iterable<GradedRoad>, ground: (x: number, z: number) => number) {
    this.ground = ground;
    let count = 0;
    for (const road of roads) {
      for (const seg of fillSegments(road)) {
        count++;
        // Reach: the shoulder plus the longest side slope this segment could need.
        const rise = Math.max(...[seg.a, seg.b].map((p) => Math.abs(p[1] - ground(p[0], p[2]))));
        // A wide shoulder on a hillside can cut as deep as it is wide.
        const core = seg.halfWidth + seg.shoulder;
        const across = seg.shoulder > SHOULDER ? core : 0;
        const reach = core + Math.max(MIN_BLEND, SIDE_SLOPE * (rise + DECK_ABOVE + across)) + 1;
        const [x0, x1] = [Math.min(seg.a[0], seg.b[0]) - reach, Math.max(seg.a[0], seg.b[0]) + reach];
        const [z0, z1] = [Math.min(seg.a[2], seg.b[2]) - reach, Math.max(seg.a[2], seg.b[2]) + reach];
        for (let cz = Math.floor(z0 / CELL); cz <= Math.floor(z1 / CELL); cz++)
          for (let cx = Math.floor(x0 / CELL); cx <= Math.floor(x1 / CELL); cx++) {
            const key = `${cx},${cz}`;
            const list = this.cells.get(key);
            if (list) list.push(seg);
            else this.cells.set(key, [seg]);
          }
      }
    }
    this.segments = count;
  }

  /** Ground height at (x, z) with the earthworks. */
  heightAt(x: number, z: number): number {
    const g = this.ground(x, z);
    const list = this.cells.get(`${Math.floor(x / CELL)},${Math.floor(z / CELL)}`);
    if (!list) return g;
    let weight = 0;
    let target = g;
    let nearest = Infinity;
    for (const { a, b, halfWidth, shoulder, tilt } of list) {
      const [dx, dz] = [b[0] - a[0], b[2] - a[2]];
      const len2 = dx * dx + dz * dz;
      const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - a[0]) * dx + (z - a[2]) * dz) / len2)) : 0;
      const r = Math.hypot(a[0] + dx * t - x, a[2] + dz * t - z);
      const core = halfWidth + shoulder;
      // Banked: the ground across follows the road's cross slope out to the shoulder.
      const len = Math.sqrt(len2) || 1;
      const lateral = Math.min(core, Math.max(-core, ((x - a[0]) * dz - (z - a[2]) * dx) / len));
      const bank = (tilt[0] + (tilt[1] - tilt[0]) * t) * lateral;
      const y = a[1] + (b[1] - a[1]) * t + bank - GROUND_BELOW_ROAD;
      let w = 1;
      if (r > core) {
        const u = (r - core) / Math.max(MIN_BLEND, SIDE_SLOPE * Math.abs(y - g));
        if (u >= 1) continue;
        w = 1 - u * u * (3 - 2 * u);
      }
      // The strongest wins; under two roads at once, the nearer one.
      if (w > weight + 1e-9 || (w >= weight - 1e-9 && r < nearest)) {
        [weight, target, nearest] = [w, y, r];
      }
    }
    return g + (target - g) * weight;
  }
}

/** The parts of a road's centreline that are not deck, as segments. */
function fillSegments(road: GradedRoad): Segment[] {
  const pts = road.points.map((p): V3 => [p[0], p[1], p[2]]);
  const tan = (i: number) => Math.tan(road.bank?.[i] ?? 0);
  const out: Segment[] = [];
  let s = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [a, b] = [pts[i], pts[i + 1]];
    const len = Math.hypot(b[0] - a[0], b[2] - a[2]);
    const [s0, s1] = [s, s + len];
    s = s1;
    if (len <= 0) continue;
    // Cut the segment at the deck ends and keep the pieces off the decks.
    const cuts = [s0, s1, ...(road.decks ?? []).flat().filter((c) => c > s0 && c < s1)].sort((p, q) => p - q);
    for (let k = 0; k + 1 < cuts.length; k++) {
      const [c0, c1] = [cuts[k], cuts[k + 1]];
      if (c1 - c0 < 1e-6 || onDeck(road.decks, (c0 + c1) / 2)) continue;
      const at = (c: number): V3 => {
        const t = (c - s0) / len;
        return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
      };
      const tilt = (c: number) => tan(i) + (tan(i + 1) - tan(i)) * ((c - s0) / len);
      out.push({
        a: at(c0),
        b: at(c1),
        halfWidth: road.halfWidth,
        shoulder: road.shoulder ?? SHOULDER,
        tilt: [tilt(c0), tilt(c1)],
      });
    }
  }
  return out;
}

/**
 * A road that keeps the ground's heights, levelled across: its centreline every
 * `LEVEL_STEP` metres at the ground's height there smoothed over `LEVEL_SMOOTH` metres either
 * way, with `LEVEL_SHOULDER` of flat ground each side. `height(s)` gives the profile at a
 * distance along the road (for the road's own points).
 */
export function levelledRoad(
  points: readonly (readonly [number, number])[],
  halfWidth: number,
  ground: (x: number, z: number) => number,
): { road: GradedRoad; height: (s: number) => number } {
  const stations = [0];
  for (let i = 1; i < points.length; i++)
    stations.push(stations[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
  const total = stations[stations.length - 1];
  const at = (s: number): [number, number] => {
    let i = 0;
    while (i + 2 < stations.length && stations[i + 1] < s) i++;
    const span = stations[i + 1] - stations[i];
    const t = span > 0 ? Math.min(1, Math.max(0, (s - stations[i]) / span)) : 0;
    return [points[i][0] + (points[i + 1][0] - points[i][0]) * t, points[i][1] + (points[i + 1][1] - points[i][1]) * t];
  };
  // The ground every metre along, then each profile point the mean over the window.
  const raw: number[] = [];
  for (let s = 0; s < total; s += 1) raw.push(ground(...at(s)));
  raw.push(ground(...at(total)));
  // Symmetric, narrowing to nothing at the ends: roads meeting at a junction all take the
  // ground's height there, so they meet without a step.
  const smooth = (s: number) => {
    const w = Math.round(Math.max(0, Math.min(LEVEL_SMOOTH, s, total - s)));
    const c = Math.min(raw.length - 1, Math.round(s));
    const [a, b] = [Math.max(0, c - w), Math.min(raw.length - 1, c + w)];
    let sum = 0;
    for (let k = a; k <= b; k++) sum += raw[k];
    return sum / (b - a + 1);
  };
  const samples = new Set<number>(stations);
  for (let s = LEVEL_STEP; s < total; s += LEVEL_STEP) samples.add(s);
  const profile = [...samples].sort((p, q) => p - q);
  const road: GradedRoad = {
    points: profile.map((s) => {
      const [x, z] = at(s);
      // The road is draped on this ground, so the ground is the profile itself.
      return [x, smooth(s) + GROUND_BELOW_ROAD, z];
    }),
    halfWidth,
    shoulder: LEVEL_SHOULDER,
  };
  return { road, height: smooth };
}
