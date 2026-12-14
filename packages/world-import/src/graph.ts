import type { OsmWay } from './osm.ts';
import type { LocalProjection, Vec2 } from './projection.ts';
import { roadAttributes, roadClassOf, type RoadAttributes } from './tags.ts';

/** A point where roads meet, or where a road ends. */
export interface Junction {
  id: number;
  osmNode: number;
  pos: Vec2;
  /** Ids of edges that start or end here. */
  edges: number[];
}

/** A stretch of road between two junctions, drawn in the direction of travel for one-way roads. */
export interface RoadEdge extends Omit<RoadAttributes, 'reversed'> {
  id: number;
  wayId: number;
  from: number;
  to: number;
  points: Vec2[];
  length: number;
}

export interface RoadGraph {
  junctions: Junction[];
  edges: RoadEdge[];
}

/**
 * Builds the drivable road graph: every OSM node shared by two or more roads, or ending
 * one, becomes a junction, and every way is split at its junctions into edges.
 */
export function buildRoadGraph(ways: OsmWay[], proj: LocalProjection): RoadGraph {
  const roads = ways.filter((w) => roadClassOf(w.tags) !== undefined);

  const uses = new Map<number, number>();
  for (const w of roads) {
    w.nodes.forEach((n, i) => {
      const end = i === 0 || i === w.nodes.length - 1;
      uses.set(n, (uses.get(n) ?? 0) + (end ? 2 : 1));
    });
  }
  const isJunction = (n: number) => (uses.get(n) ?? 0) >= 2;

  const junctions: Junction[] = [];
  const junctionOf = new Map<number, Junction>();
  const junction = (osmNode: number, pos: Vec2): Junction => {
    let j = junctionOf.get(osmNode);
    if (!j) {
      j = { id: junctions.length, osmNode, pos, edges: [] };
      junctions.push(j);
      junctionOf.set(osmNode, j);
    }
    return j;
  };

  const edges: RoadEdge[] = [];
  for (const w of roads) {
    const attrs = roadAttributes(w.tags!, roadClassOf(w.tags)!);
    const { reversed, ...rest } = attrs;
    let nodes = w.nodes;
    let pts = w.geometry.map((g) => proj.project(g));
    if (reversed) {
      nodes = [...nodes].reverse();
      pts = [...pts].reverse();
    }
    let start = 0;
    for (let i = 1; i < nodes.length; i++) {
      if (i < nodes.length - 1 && !isJunction(nodes[i])) continue;
      const points = pts.slice(start, i + 1);
      const length = polylineLength(points);
      if (length > 0.01) {
        const a = junction(nodes[start], points[0]);
        const b = junction(nodes[i], points[points.length - 1]);
        const edge: RoadEdge = { id: edges.length, wayId: w.id, from: a.id, to: b.id, points, length, ...rest };
        edges.push(edge);
        a.edges.push(edge.id);
        if (b !== a) b.edges.push(edge.id);
      }
      start = i;
    }
  }
  return { junctions, edges };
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
  const parent = graph.junctions.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (const e of graph.edges) parent[find(e.from)] = find(e.to);
  const sizes = new Map<number, number>();
  for (let i = 0; i < parent.length; i++) sizes.set(find(i), (sizes.get(find(i)) ?? 0) + 1);
  return [...sizes.values()].sort((a, b) => b - a);
}
