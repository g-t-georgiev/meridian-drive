/**
 * Road geometry for one tile: carriageways (asphalt), lane markings, and for elevated roads
 * a deck edge, barriers and pillars (concrete). The same surfaces become the tile's
 * physics colliders, so the car drives on the road and on bridge decks, not the terrain.
 *
 * Height rule: each rail of a road sits at the solved centreline height (`RoadNetwork`,
 * clearance applied) or the terrain under it, whichever is higher, plus a few centimetres,
 * so roads never sink into the 4 m heightfield and decks stay where the solver put them.
 */
import type { TileData } from '@meridian/world-import';
import { MeshBuilder, tileHeightAt, type V3 } from './mesh-builder.ts';
import { DECK_THICKNESS, isElevated, roadWidth, type RoadEdgeInfo, type RoadNetwork } from './road-network.ts';

/** How far road surfaces sit above the terrain, metres. */
export const ROAD_LIFT = 0.06;
const MARKING_LIFT = 0.015;
const MAX_STEP = 4;
const LINE = 0.12;
const DASH = 3;
const GAP = 9;
const BARRIER_HEIGHT = 0.9;
const BARRIER_WIDTH = 0.3;
const PILLAR_SPACING = 30;
const PILLAR_HALF = 0.6;

const EDGE_LINE_CLASSES = new Set(['motorway', 'trunk', 'primary', 'secondary']);
const UNMARKED_CLASSES = new Set(['service', 'track', 'unclassified']);

export interface RoadMeshes {
  asphalt: MeshBuilder;
  white: MeshBuilder;
  yellow: MeshBuilder;
  concrete: MeshBuilder;
}

/** A road piece resampled every few metres, with its two rails' heights. */
export class RoadPath {
  readonly centre: V3[] = [];
  /** Unit vector to the left of travel, per point (XZ). */
  readonly left: [number, number][] = [];
  readonly halfWidth: number;
  readonly yLeft: number[] = [];
  readonly yRight: number[] = [];

  constructor(points: V3[], halfWidth: number, ground: (x: number, z: number) => number) {
    this.halfWidth = halfWidth;
    for (let k = 0; k < points.length; k++) {
      if (k > 0) {
        const [a, b] = [points[k - 1], points[k]];
        const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[2] - a[2]) / MAX_STEP));
        for (let i = 1; i < n; i++) {
          const t = i / n;
          this.centre.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
        }
      }
      this.centre.push(points[k]);
    }
    const c = this.centre;
    for (let k = 0; k < c.length; k++) {
      const a = c[Math.max(0, k - 1)];
      const b = c[Math.min(c.length - 1, k + 1)];
      const [dx, dz] = [b[0] - a[0], b[2] - a[2]];
      const len = Math.hypot(dx, dz) || 1;
      // Left of travel along (dx, dz) is (dz, -dx) with x east and z south.
      this.left.push([dz / len, -dx / len]);
      const [lx, lz] = this.offset(k, halfWidth);
      const [rx, rz] = this.offset(k, -halfWidth);
      this.yLeft.push(Math.max(c[k][1], ground(lx, lz)) + ROAD_LIFT);
      this.yRight.push(Math.max(c[k][1], ground(rx, rz)) + ROAD_LIFT);
    }
  }

  get length(): number {
    return this.centre.length;
  }

  private offset(k: number, lateral: number): [number, number] {
    return [this.centre[k][0] + this.left[k][0] * lateral, this.centre[k][2] + this.left[k][1] * lateral];
  }

  /** The road surface point `lateral` metres left of the centreline at sample `k`, raised by `lift`. */
  at(k: number, lateral: number, lift = 0): V3 {
    const [x, z] = this.offset(k, lateral);
    const t = (lateral + this.halfWidth) / (2 * this.halfWidth);
    return [x, this.yRight[k] + (this.yLeft[k] - this.yRight[k]) * t + lift, z];
  }

  /** Distance along the path at each sample. */
  stations(): number[] {
    const out = [0];
    for (let k = 1; k < this.centre.length; k++) {
      const [a, b] = [this.centre[k - 1], this.centre[k]];
      out.push(out[k - 1] + Math.hypot(b[0] - a[0], b[2] - a[2]));
    }
    return out;
  }
}

/** A line `lateral` metres left of centre: solid, or dashed (`dashed`). */
function line(mesh: MeshBuilder, path: RoadPath, lateral: number, dashed: boolean): void {
  const st = path.stations();
  let run: { l: V3[]; r: V3[] } = { l: [], r: [] };
  const flush = () => {
    if (run.l.length > 1) mesh.strip(run.l, run.r, 1, 1);
    run = { l: [], r: [] };
  };
  for (let k = 0; k < path.length; k++) {
    const on = !dashed || st[k] % (DASH + GAP) < DASH;
    if (!on) {
      flush();
      continue;
    }
    run.l.push(path.at(k, lateral + LINE / 2, MARKING_LIFT));
    run.r.push(path.at(k, lateral - LINE / 2, MARKING_LIFT));
  }
  flush();
}

function markings(m: RoadMeshes, path: RoadPath, e: RoadEdgeInfo): void {
  if (UNMARKED_CLASSES.has(e.roadClass)) return;
  const half = path.halfWidth;
  const lw = e.laneWidth;
  const leftEdge = half - (e.roadClass === 'motorway' ? 1 : 0);
  if (e.lanesBackward > 0 && e.lanesForward > 0) {
    // Backward lanes on the left (driving on the right): the divider sits after them.
    const divider = leftEdge - e.lanesBackward * lw;
    line(m.yellow, path, divider + 0.1, false);
    line(m.yellow, path, divider - 0.1, false);
  }
  const lanes = e.lanesBackward + e.lanesForward;
  for (let k = 1; k < lanes; k++) {
    if (k === e.lanesBackward && e.lanesForward > 0 && e.lanesBackward > 0) continue;
    line(m.white, path, leftEdge - k * lw, true);
  }
  if (EDGE_LINE_CLASSES.has(e.roadClass)) {
    line(m.white, path, half - 0.25, false);
    line(m.white, path, -half + 0.25, false);
  }
}

/** Deck edges, barriers and pillars along an elevated road. */
function structure(m: RoadMeshes, path: RoadPath, ground: (x: number, z: number) => number): void {
  const half = path.halfWidth;
  for (const side of [1, -1]) {
    const top: V3[] = [];
    const bottom: V3[] = [];
    const barrierIn: V3[] = [];
    const barrierOut: V3[] = [];
    for (let k = 0; k < path.length; k++) {
      const edge = path.at(k, side * half);
      top.push(edge);
      bottom.push([edge[0], edge[1] - DECK_THICKNESS, edge[2]]);
      barrierOut.push(path.at(k, side * half, BARRIER_HEIGHT));
      barrierIn.push(path.at(k, side * (half - BARRIER_WIDTH), BARRIER_HEIGHT));
    }
    for (let k = 0; k + 1 < path.length; k++) {
      // Outer face (deck edge and barrier) faces away from the road.
      const [a, b] = side > 0 ? [k + 1, k] : [k, k + 1];
      m.concrete.quad(bottom[a], bottom[b], barrierOut[b], barrierOut[a]);
      const inner = (i: number): V3 => path.at(i, side * (half - BARRIER_WIDTH));
      m.concrete.quad(inner(b), inner(a), barrierIn[a], barrierIn[b]);
      m.concrete.quad(barrierIn[b], barrierIn[a], barrierOut[a], barrierOut[b]);
    }
  }
  // Underside of the deck.
  const under = (k: number, lat: number): V3 => {
    const p = path.at(k, lat);
    return [p[0], p[1] - DECK_THICKNESS, p[2]];
  };
  for (let k = 0; k + 1 < path.length; k++)
    m.concrete.quad(under(k, half), under(k + 1, half), under(k + 1, -half), under(k, -half));
  // Pillars where the deck is well off the ground.
  const st = path.stations();
  let next = PILLAR_SPACING / 2;
  for (let k = 0; k < path.length; k++) {
    if (st[k] < next) continue;
    next += PILLAR_SPACING;
    const c = path.at(k, 0);
    const bottomY = c[1] - DECK_THICKNESS;
    const g = ground(c[0], c[2]);
    if (bottomY - g < 2) continue;
    box(m.concrete, [c[0], (bottomY + g) / 2 - 0.5, c[2]], [PILLAR_HALF, (bottomY - g) / 2 + 0.5, PILLAR_HALF]);
  }
}

function box(mesh: MeshBuilder, c: V3, h: V3): void {
  const p = (sx: number, sy: number, sz: number): V3 => [c[0] + sx * h[0], c[1] + sy * h[1], c[2] + sz * h[2]];
  mesh.quad(p(-1, -1, 1), p(1, -1, 1), p(1, 1, 1), p(-1, 1, 1)); // +z
  mesh.quad(p(1, -1, -1), p(-1, -1, -1), p(-1, 1, -1), p(1, 1, -1)); // -z
  mesh.quad(p(1, -1, 1), p(1, -1, -1), p(1, 1, -1), p(1, 1, 1)); // +x
  mesh.quad(p(-1, -1, -1), p(-1, -1, 1), p(-1, 1, 1), p(-1, 1, -1)); // -x
}

/** All road geometry of a tile. `heights` is the tile's full-resolution heightfield. */
export function buildRoads(tile: TileData, network: RoadNetwork, heights: ArrayLike<number>): RoadMeshes {
  const m: RoadMeshes = {
    asphalt: new MeshBuilder(),
    white: new MeshBuilder(),
    yellow: new MeshBuilder(),
    concrete: new MeshBuilder(),
  };
  const ground = (x: number, z: number) => tileHeightAt(heights, tile.tx, tile.tz, x, z);
  for (const piece of tile.roads) {
    const e = network.edge(piece.edge);
    if (!e || e.tunnel || piece.points.length < 2) continue;
    const points = piece.points.map((p): V3 => [p[0], network.heightAt(e.id, p[0], p[2], p[1]), p[2]]);
    const path = new RoadPath(points, roadWidth(e) / 2, ground);
    const left: V3[] = [];
    const right: V3[] = [];
    for (let k = 0; k < path.length; k++) {
      left.push(path.at(k, path.halfWidth));
      right.push(path.at(k, -path.halfWidth));
    }
    m.asphalt.strip(left, right, roadWidth(e) / 3, 3);
    markings(m, path, e);
    if (isElevated(e)) structure(m, path, ground);
  }
  return m;
}
