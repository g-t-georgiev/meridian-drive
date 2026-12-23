/**
 * Verges: the strip of ground that brings a road's edge down to the terrain beside it.
 *
 * The heightfield has a sample every 4 m, and it is kept under the asphalt (`clearAsphalt`), so
 * beside a road the ground can be some decimetres lower than the road's edge. A car's nose is
 * lower than that: a car on the ground there could not get back onto the road, stopped by a step
 * that is hardly seen. Each such edge gets a slope out to where it meets the ground, drawn as
 * part of the ground and solid like it.
 */
import type { RoadNetwork, RoadEdgeInfo, TileData } from '@meridian/world-import/browser';
import { MeshBuilder, tileHeightAt, type V3 } from './mesh-builder.ts';

/** One side of a road's surface: its edge points along the road, and the way out from it at each. */
export interface RoadSide {
  road: RoadEdgeInfo;
  /** 1 for the left side of the road's direction, -1 for the right. */
  side: 1 | -1;
  /**
   * Per point: the edge of the asphalt and the unit vector away from the road, or undefined where
   * there is no ground to meet (a deck, another road's surface).
   */
  points: ({ at: V3; out: [number, number] } | undefined)[];
}

/** A step lower than this needs no verge: a wheel and the car's nose clear it, metres. */
const MIN_STEP = 0.08;
/** A drop higher than this is an embankment or a wall, not a verge, metres. */
const MAX_STEP = 1.5;
/**
 * How steep a verge may be: the gentlest that reaches the ground is used. Level first: between a
 * road and a bank that rises beside it the ditch is filled, as a car would wedge in it, nose on
 * the road's side and tail on the bank's.
 */
const SLOPES = [0, 0.05, 0.1, 0.15, 0.25, 0.35, 0.5, 0.75, 1];
/** Widest verge, metres. */
export const MAX_WIDTH = 5;
/** The foot is looked for this far apart, metres. */
const TRY_EVERY = 0.25;
/** The verge's foot goes this far into the ground, metres. */
const FOOT = 0.04;

/** The verges of a tile's roads, over its final ground (`heights`, kept under the asphalt). */
export function buildVerges(
  tile: TileData,
  network: RoadNetwork,
  sides: readonly RoadSide[],
  heights: ArrayLike<number>,
): MeshBuilder {
  const mesh = new MeshBuilder();
  const ground = (x: number, z: number) => tileHeightAt(heights, tile.tx, tile.tz, x, z);
  for (const { road, side, points } of sides) {
    const near = network.around(road);
    const onRoad = (x: number, z: number) => near.some((o) => network.onRoadway(o, x, z));
    const steps = points.map((p) => (p ? p.at[1] - ground(p.at[0] + p.out[0] * 0.1, p.at[2] + p.out[1] * 0.1) : 0));
    const high = (k: number) => steps[k] >= MIN_STEP;
    // Most of a road needs none: the feet are only looked for at the steps, and beside them.
    const feet = points.map((p, k) =>
      p && steps[k] <= MAX_STEP && (high(k) || high(k - 1) || high(k + 1))
        ? footOf(p.at, p.out, ground, onRoad)
        : undefined,
    );
    for (let k = 0; k + 1 < points.length; k++) {
      const [p, q, f, g] = [points[k], points[k + 1], feet[k], feet[k + 1]];
      if (!p || !q || !f || !g || !(high(k) || high(k + 1))) continue;
      if (side > 0) mesh.strip([f, g], [p.at, q.at], 1, 1);
      else mesh.strip([p.at, q.at], [f, g], 1, 1);
    }
  }
  // The next tile has its own, over its own ground.
  const own = new MeshBuilder();
  own.addWithin(mesh, tile.tx, tile.tz);
  return own;
}

/** Where a verge from the road's edge meets the ground, a little into it; undefined where there can be none. */
function footOf(
  [x, y, z]: V3,
  [ox, oz]: [number, number],
  ground: (x: number, z: number) => number,
  onRoad: (x: number, z: number) => boolean,
): V3 | undefined {
  const heights: number[] = [];
  for (let w = TRY_EVERY; w <= MAX_WIDTH; w += TRY_EVERY) heights.push(ground(x + ox * w, z + oz * w));
  for (const slope of SLOPES) {
    const at = heights.findIndex((g, i) => g >= y - slope * (i + 1) * TRY_EVERY);
    if (at < 0) continue;
    // Another road's surface may start before the ground is reached.
    for (let i = at; i >= 0; i--)
      if (onRoad(x + ox * (i + 1) * TRY_EVERY, z + oz * (i + 1) * TRY_EVERY)) return undefined;
    const w = (at + 1) * TRY_EVERY;
    return [x + ox * w, Math.min(heights[at], y) - FOOT, z + oz * w];
  }
  return undefined;
}
