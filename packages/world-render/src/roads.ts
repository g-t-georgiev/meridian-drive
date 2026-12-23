/**
 * Road geometry for one tile: carriageways (asphalt), lane markings, and for elevated roads
 * a deck edge, barriers and pillars (concrete). The same surfaces become the tile's
 * physics colliders, so the car drives on the road and on bridge decks, not the terrain.
 *
 * Height rule: at-grade roads are draped on the heightfield a few centimetres up, sampled
 * across their width, so their edges meet the ground without a ledge a car could hang on.
 * Elevated roads keep the solved centreline height (`RoadNetwork`, clearance applied),
 * flat across the deck, and blend into the draped road near their ends.
 */
import type { TileData } from '@meridian/world-import/browser';
import { MeshBuilder, tileHeightAt, type V3 } from './mesh-builder.ts';
import type { RoadSide } from './verges.ts';
import {
  DECK_THICKNESS,
  isElevated,
  onDeck,
  roadWidth,
  type RoadEdgeInfo,
  type RoadNetwork,
} from '@meridian/world-import/browser';

/** How far road surfaces sit above the terrain, metres. */
export const ROAD_LIFT = 0.06;
const MARKING_LIFT = 0.015;
const MAX_STEP = 4;
/** Widest spacing between the surface's columns across the road, metres. */
const MAX_COLUMN = 3;
/** Over how many metres from an elevated edge's ends its deck blends into the draped road. */
const DECK_BLEND = 15;
/** Over how many metres a lifted road blends back into the ground. */
const LIFT_BLEND = 10;
/** Roads on each other are level where their heights differ by less than this, metres. */
const LEVEL = 1.6;
/** A lifted road this far off the ground is a deck, with barriers and pillars, metres. */
const LIFTED_DECK = 0.8;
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
  /** The sides of the roads that lie on the ground, for their verges. */
  sides: RoadSide[];
}

/** A line with points put in so that none are more than `MAX_STEP` apart. */
function resample(points: readonly V3[]): V3[] {
  return points.flatMap((b, k) => {
    if (k === 0) return [b];
    const a = points[k - 1];
    const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[2] - a[2]) / MAX_STEP - 1e-6));
    return Array.from({ length: steps }, (_, i): V3 => {
      const t = (i + 1) / steps;
      return t === 1 ? b : [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
    });
  });
}

/**
 * A road piece resampled every few metres along and every few metres across, with the
 * surface height at each of those points.
 *
 * At-grade roads are draped on the heightfield (each point at the ground under it plus
 * `ROAD_LIFT`), so their edges meet the terrain with no ledge and the terrain never pokes
 * through. Elevated roads keep their solved centreline height, flat across the deck, and
 * blend into the draped surface over `deck` = 0 .. 1 (0 at the edge's ends, where they join
 * the roads around them).
 */
export class RoadPath {
  readonly centre: V3[];
  /** Unit vector to the left of travel, per point (XZ). */
  readonly left: [number, number][] = [];
  readonly halfWidth: number;
  /** Lateral offsets of the columns, from +halfWidth (left) to -halfWidth. */
  readonly columns: number[] = [];
  /** Surface height per point and column. */
  readonly heights: number[][] = [];

  /**
   * `bank` (radians, positive raises the left edge) tilts the surface across where the road is
   * at its own heights (`deck` 1), and blends out with `deck` where it is draped. `level` has the
   * last word on each point's height (another road's surface there).
   */
  constructor(
    points: V3[],
    halfWidth: number,
    ground: (x: number, z: number) => number,
    deck: (x: number, z: number) => number = () => 0,
    bank: (x: number, z: number) => number = () => 0,
    level: (x: number, y: number, z: number) => number = (_x, y) => y,
  ) {
    this.halfWidth = halfWidth;
    const n = Math.max(1, Math.ceil((2 * halfWidth) / MAX_COLUMN));
    for (let c = 0; c <= n; c++) this.columns.push(halfWidth - (c * 2 * halfWidth) / n);
    this.centre = resample(points);
    const c = this.centre;
    for (let k = 0; k < c.length; k++) {
      const a = c[Math.max(0, k - 1)];
      const b = c[Math.min(c.length - 1, k + 1)];
      const [dx, dz] = [b[0] - a[0], b[2] - a[2]];
      const len = Math.hypot(dx, dz) || 1;
      // Left of travel along (dx, dz) is (dz, -dx) with x east and z south.
      this.left.push([dz / len, -dx / len]);
      const w = Math.min(1, Math.max(0, deck(c[k][0], c[k][2])));
      const tilt = Math.tan(bank(c[k][0], c[k][2]));
      this.heights.push(
        this.columns.map((lat) => {
          const [x, z] = this.offset(k, lat);
          const g = ground(x, z);
          return level(x, g + (Math.max(c[k][1] + tilt * lat, g) - g) * w + ROAD_LIFT, z);
        }),
      );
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
    const cols = this.columns;
    const f = Math.min(
      cols.length - 1 - 1e-9,
      Math.max(0, ((this.halfWidth - lateral) / (2 * this.halfWidth)) * (cols.length - 1)),
    );
    const i = Math.floor(f);
    const h = this.heights[k];
    return [x, h[i] + (h[i + 1] - h[i]) * (f - i) + lift, z];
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

/**
 * Deck edges, barriers and pillars along an elevated road; `deck(k)` says which points are
 * deck (default all; a graded road has decks only where it is high). No barrier stands at an
 * `open` point of the edge (on the roadway of another road), and no pillar at a point that is
 * `inWay` (in a road under the deck).
 */
function structure(
  m: RoadMeshes,
  path: RoadPath,
  ground: (x: number, z: number) => number,
  deck: (k: number) => boolean = () => true,
  open: (p: V3) => boolean = () => false,
  inWay: (p: V3) => boolean = () => false,
): void {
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
      if (!deck(k) || !deck(k + 1) || open(top[k]) || open(top[k + 1])) continue;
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
    if (deck(k) && deck(k + 1))
      m.concrete.quad(under(k, half), under(k + 1, half), under(k + 1, -half), under(k, -half));
  // Pillars where the deck is well off the ground.
  const st = path.stations();
  let next = PILLAR_SPACING / 2;
  for (let k = 0; k < path.length; k++) {
    if (st[k] < next || !deck(k)) continue;
    next += PILLAR_SPACING;
    const c = path.at(k, 0);
    const bottomY = c[1] - DECK_THICKNESS;
    const g = ground(c[0], c[2]);
    if (bottomY - g < 2 || inWay(c)) continue;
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

/**
 * 0 at an elevated edge's ends rising to 1 `DECK_BLEND` metres in (smoothstep); 1 up to an end
 * where the road goes on at its height (onto another deck).
 */
function deckWeight(network: RoadNetwork, e: RoadEdgeInfo, x: number, z: number): number {
  const s = network.stationAt(e.id, x, z);
  const total = e.stations[e.stations.length - 1];
  const fromEnd = Math.min(
    network.carriesOn(e, 'from') ? Infinity : s,
    network.carriesOn(e, 'to') ? Infinity : total - s,
  );
  const t = Math.min(1, Math.max(0, fromEnd / DECK_BLEND));
  return t * t * (3 - 2 * t);
}

/** 1 along the lifted stretches of a road on the ground, down to 0 `LIFT_BLEND` metres past them. */
export function liftWeight(e: Pick<RoadEdgeInfo, 'lifted'>, s: number): number {
  const past = Math.min(...e.lifted!.map(([a, b]) => Math.max(a - s, s - b, 0)));
  return Math.max(0, 1 - past / LIFT_BLEND);
}

/**
 * How far a road is at its own heights (1) rather than on the ground (0); undefined for one that is
 * on the ground all along. A graded road is at its own heights throughout: the ground was shaped to it.
 */
function ownHeights(network: RoadNetwork, e: RoadEdgeInfo): ((x: number, z: number) => number) | undefined {
  if (e.graded) return () => 1;
  if (isElevated(e)) return (x, z) => deckWeight(network, e, x, z);
  if (e.lifted) return (x, z) => liftWeight(e, network.stationAt(e.id, x, z));
  return undefined;
}

/**
 * Where a road runs on others (a ramp along a freeway, two carriageways that merge): the height
 * they share at a point of its surface at height `y`, the highest of them, or undefined where it is
 * on its own. Without it, one sheet of asphalt would end in a step on the other.
 */
function others(
  network: RoadNetwork,
  e: RoadEdgeInfo,
  ground: (x: number, z: number) => number,
): (x: number, y: number, z: number) => number | undefined {
  const near = network.around(e).map((o) => ({ o, deck: ownHeights(network, o) }));
  return (x, y, z) => {
    let top: number | undefined;
    for (const { o, deck } of near) {
      if (!network.onRoadway(o, x, z)) continue;
      const g = ground(x, z);
      const own = network.heightAt(o.id, x, z, g);
      const at = g + (Math.max(own, g) - g) * (deck?.(x, z) ?? 0) + ROAD_LIFT;
      if (Math.abs(at - y) < LEVEL) top = Math.max(top ?? y, at);
    }
    return top;
  };
}

/** All road geometry of a tile. `heights` is the tile's full-resolution heightfield. */
export function buildRoads(tile: TileData, network: RoadNetwork, heights: ArrayLike<number>): RoadMeshes {
  const m: RoadMeshes = {
    asphalt: new MeshBuilder(),
    white: new MeshBuilder(),
    yellow: new MeshBuilder(),
    concrete: new MeshBuilder(),
    sides: [],
  };
  const ground = (x: number, z: number) => tileHeightAt(heights, tile.tx, tile.tz, x, z);
  for (const piece of tile.roads) {
    const e = network.edge(piece.edge);
    if (!e || e.tunnel || piece.points.length < 2) continue;
    // The solved heights every few metres, not only at the map's own points: the solver adds
    // points where a road's grade changes.
    const points = resample(piece.points).map((p): V3 => [p[0], network.heightAt(e.id, p[0], p[2], p[1]), p[2]]);
    const elevated = isElevated(e);
    const deck = ownHeights(network, e);
    const bank = e.bank ? (x: number, z: number) => network.bankAt(e.id, x, z) : undefined;
    const level = others(network, e, ground);
    const path = new RoadPath(points, roadWidth(e) / 2, ground, deck, bank, (x, y, z) => level(x, y, z) ?? y);
    const open = (p: V3) => level(p[0], p[1], p[2]) !== undefined;
    const inWay = (p: V3) => network.around(e).some((o) => network.onRoadway(o, p[0], p[2]));
    const cols = path.columns;
    for (let c = 0; c + 1 < cols.length; c++) {
      const left: V3[] = [];
      const right: V3[] = [];
      for (let k = 0; k < path.length; k++) {
        left.push(path.at(k, cols[c]));
        right.push(path.at(k, cols[c + 1]));
      }
      m.asphalt.strip(left, right, (cols[c] - cols[c + 1]) / 3, 3);
    }
    markings(m, path, e);
    let isDeck: ((k: number) => boolean) | undefined;
    if (e.graded && e.decks?.length) {
      // Pad the spans a little so the barrier reaches the abutment.
      const pad = 1;
      const decks = e.decks;
      isDeck = (k) => {
        const c = path.at(k, 0);
        return onDeck(
          decks.map(([a, b]) => [a - pad, b + pad] as [number, number]),
          network.stationAt(e.id, c[0], c[2]),
        );
      };
    } else if (elevated && !e.graded) isDeck = () => true;
    else if (e.lifted && !e.dug) {
      // A deck where it is well off the ground.
      isDeck = (k) => {
        const c = path.at(k, 0);
        return c[1] - ground(c[0], c[2]) > LIFTED_DECK;
      };
    }
    if (isDeck) structure(m, path, ground, isDeck, open, inWay);
    for (const side of [1, -1] as const)
      m.sides.push({
        road: e,
        side,
        points: path.centre.map((_, k) => {
          const at = path.at(k, side * path.halfWidth);
          if (isDeck?.(k) || open(at)) return undefined;
          return { at, out: [path.left[k][0] * side, path.left[k][1] * side] };
        }),
      });
  }
  return m;
}
