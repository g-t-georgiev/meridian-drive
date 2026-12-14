/** Minimal types for Overpass API JSON produced with `out geom`. */

export interface LatLon {
  lat: number;
  lon: number;
}

export interface OsmWay {
  type: 'way';
  id: number;
  nodes: number[];
  geometry: LatLon[];
  tags?: Record<string, string>;
}

export interface OsmRelationMember {
  type: 'way' | 'node' | 'relation';
  ref: number;
  role: string;
  geometry?: LatLon[];
}

export interface OsmRelation {
  type: 'relation';
  id: number;
  members: OsmRelationMember[];
  tags?: Record<string, string>;
}

export interface OsmNode {
  type: 'node';
  id: number;
  lat: number;
  lon: number;
  tags?: Record<string, string>;
}

export type OsmElement = OsmWay | OsmRelation | OsmNode;

export interface OsmDocument {
  elements: OsmElement[];
}

export interface ParsedOsm {
  ways: OsmWay[];
  relations: OsmRelation[];
  nodes: OsmNode[];
}

/** Splits an Overpass document by element type, dropping ways without geometry. */
export function parseOsm(doc: OsmDocument): ParsedOsm {
  const ways: OsmWay[] = [];
  const relations: OsmRelation[] = [];
  const nodes: OsmNode[] = [];
  for (const el of doc.elements) {
    if (el.type === 'way') {
      if (el.geometry?.length >= 2 && el.nodes?.length === el.geometry.length) ways.push(el);
    } else if (el.type === 'relation') {
      relations.push(el);
    } else if (el.type === 'node') {
      nodes.push(el);
    }
  }
  return { ways, relations, nodes };
}
