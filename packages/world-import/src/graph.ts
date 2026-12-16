import type { OsmWay } from './osm.ts';
import type { LocalProjection, Vec2 } from './projection.ts';
import { roadAttributes, roadClassOf, type RoadAttributes } from './tags.ts';

/** Stable id of the junction at OSM node `osmNode`. */
export const junctionId = (osmNode: number): string => `n${osmNode}`;
/** Stable id of split `k` (counted along the OSM way's own node order) of OSM way `wayId`. */
export const edgeId = (wayId: number, k: number): string => `w${wayId}:${k}`;

/** A point where roads meet, or where a road ends. */
export interface Junction {
  /** `n<osm node id>`: the same on every import of the same data. */
  id: string;
  osmNode: number;
  pos: Vec2;
  /** Ids of edges that start or end here. */
  edges: string[];
}

/** A stretch of road between two junctions, drawn in the direction of travel for one-way roads. */
export interface RoadEdge extends Omit<RoadAttributes, 'reversed'> {
  /** `w<osm way id>:<split index>`: the same on every import, whatever the input order. */
  id: string;
  wayId: number;
  from: string;
  to: string;
  points: Vec2[];
  length: number;
}

export interface RoadGraph {
  /** Sorted by OSM node id. */
  junctions: Junction[];
  /** Sorted by way id, then split index. */
  edges: RoadEdge[];
}

/**
 * Builds the drivable road graph: every OSM node shared by two or more roads, or ending
 * one, becomes a junction, and every way is split at its junctions into edges. Ids come
 * from the OSM ids and the output is sorted by them, so shuffled input gives the same graph.
 */
export function buildRoadGraph(ways: OsmWay[], proj: LocalProjection): RoadGraph {
  const roads = ways.filter((w) => roadClassOf(w.tags) !== undefined).sort((a, b) => a.id - b.id);

  const uses = new Map<number, number>();
  for (const w of roads) {
    w.nodes.forEach((n, i) => {
      const end = i === 0 || i === w.nodes.length - 1;
      uses.set(n, (uses.get(n) ?? 0) + (end ? 2 : 1));
    });
  }
  const isJunction = (n: number) => (uses.get(n) ?? 0) >= 2;

  const junctionOf = new Map<number, Junction>();
  const junction = (osmNode: number, pos: Vec2): Junction => {
    let j = junctionOf.get(osmNode);
    if (!j) {
      j = { id: junctionId(osmNode), osmNode, pos, edges: [] };
      junctionOf.set(osmNode, j);
    }
    return j;
  };

  const edges: RoadEdge[] = [];
  for (const w of roads) {
    const attrs = roadAttributes(w.tags!, roadClassOf(w.tags)!);
    const { reversed, ...rest } = attrs;
    const nodes = w.nodes;
    const pts = w.geometry.map((g) => proj.project(g));
    // Split in the way's own node order (so ids don't depend on one-way tags), then flip
    // reversed ways so edges follow traffic.
    let start = 0;
    let k = 0;
    for (let i = 1; i < nodes.length; i++) {
      if (i < nodes.length - 1 && !isJunction(nodes[i])) continue;
      let points = pts.slice(start, i + 1);
      const length = polylineLength(points);
      if (length > 0.01) {
        let a = junction(nodes[start], points[0]);
        let b = junction(nodes[i], points[points.length - 1]);
        if (reversed) {
          points = points.reverse();
          [a, b] = [b, a];
        }
        const edge: RoadEdge = { id: edgeId(w.id, k), wayId: w.id, from: a.id, to: b.id, points, length, ...rest };
        edges.push(edge);
        a.edges.push(edge.id);
        if (b !== a) b.edges.push(edge.id);
      }
      k++;
      start = i;
    }
  }
  const junctions = [...junctionOf.values()].sort((a, b) => a.osmNode - b.osmNode);
  for (const j of junctions) j.edges.sort(compareEdgeIds);
  return { junctions, edges };
}

/** Orders edge ids by way id, then split index (numerically). */
export function compareEdgeIds(a: string, b: string): number {
  const [wa, ka] = a.slice(1).split(':').map(Number);
  const [wb, kb] = b.slice(1).split(':').map(Number);
  return wa - wb || ka - kb;
}

export function polylineLength(points: Vec2[]): number {
  let len = 0;
  for (let i = 1; i < points.length; i++) {
    len += Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z);
  }
  return len;
}

/** Number of connected pieces of the graph; a healthy city import has one big piece. */
export function connectedComponents(graph: RoadGraph): number[] {
  // Integer indices internally; the graph itself speaks in stable ids.
  const index = new Map(graph.junctions.map((j, i) => [j.id, i]));
  const parent = graph.junctions.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (const e of graph.edges) {
    const a = index.get(e.from);
    const b = index.get(e.to);
    if (a !== undefined && b !== undefined) parent[find(a)] = find(b);
  }
  const sizes = new Map<number, number>();
  for (let i = 0; i < parent.length; i++) sizes.set(find(i), (sizes.get(find(i)) ?? 0) + 1);
  return [...sizes.values()].sort((a, b) => b - a);
}
