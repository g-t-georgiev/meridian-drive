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
const MAX_WIDTH = 5;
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
    let edge: V3[] = [];
    let foot: V3[] = [];
    /** Whether any point of the run has a step worth a verge. */
    let steps = false;
    const flush = () => {
      if (steps && edge.length > 1) mesh.strip(side > 0 ? foot : edge, side > 0 ? edge : foot, 1, 1);
      [edge, foot, steps] = [[], [], false];
    };
    for (const p of points) {
      const f = p && footOf(p.at, p.out, ground, (x, z) => near.some((o) => network.onRoadway(o, x, z)));
      if (!f) {
        flush();
        continue;
      }
      edge.push(p.at);
      foot.push(f.at);
      if (f.step >= MIN_STEP) steps = true;
      else if (edge.length > 1) {
        // Down to no step: this run ends here, and the next may start here.
        flush();
        edge.push(p.at);
        foot.push(f.at);
      }
    }
    flush();
  }
  return mesh;
}

/** Where a verge from the road's edge meets the ground, and the step it bridges; undefined where there can be none. */
function footOf(
  [x, y, z]: V3,
  [ox, oz]: [number, number],
  ground: (x: number, z: number) => number,
  onRoad: (x: number, z: number) => boolean,
): { at: V3; step: number } | undefined {
  const step = y - ground(x + ox * 0.1, z + oz * 0.1);
  if (step > MAX_STEP) return undefined;
  for (const slope of SLOPES)
    for (let w = TRY_EVERY; w <= MAX_WIDTH; w += TRY_EVERY) {
      const [fx, fz] = [x + ox * w, z + oz * w];
      // Another road's surface starts before the ground is reached.
      if (onRoad(fx, fz)) return undefined;
      const g = ground(fx, fz);
      if (g >= y - slope * w) return { at: [fx, Math.min(g, y) - FOOT, fz], step };
    }
  return undefined;
}
