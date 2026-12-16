import type { LatLon, OsmRelation, OsmWay } from './osm.ts';
import type { LocalProjection, Vec2 } from './projection.ts';
import { areaKindOf, buildingHeight, footClassOf, type AreaKind, type FootClass } from './tags.ts';

export interface Building {
  id: string;
  /** Outer ring, counter-clockwise seen from above, not closed (last point != first). */
  outline: Vec2[];
  height: number;
  kind: string;
}

export interface Area {
  id: string;
  kind: AreaKind;
  outline: Vec2[];
}

export interface Footpath {
  /** `w<osm way id>`. */
  id: string;
  kind: FootClass;
  points: Vec2[];
}

function ring(geom: LatLon[], proj: LocalProjection): Vec2[] | undefined {
  if (geom.length < 4) return undefined;
  const first = geom[0];
  const last = geom[geom.length - 1];
  if (first.lat !== last.lat || first.lon !== last.lon) return undefined;
  const pts = geom.slice(0, -1).map((g) => proj.project(g));
  // Shoelace in x/z; with z = -north, a positive sum is counter-clockwise seen from above.
  if (signedArea(pts) < 0) pts.reverse();
  return pts;
}

export function signedArea(pts: Vec2[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p.x * q.z - q.x * p.z;
  }
  return -a / 2;
}

/** Joins a multipolygon's outer member ways into closed rings. */
function outerRings(rel: OsmRelation): LatLon[][] {
  const parts = rel.members
    .filter((m) => m.type === 'way' && m.role === 'outer' && m.geometry && m.geometry.length >= 2)
    .map((m) => [...m.geometry!]);
  const rings: LatLon[][] = [];
  const same = (a: LatLon, b: LatLon) => a.lat === b.lat && a.lon === b.lon;
  while (parts.length) {
    let cur = parts.shift()!;
    let grown = true;
    while (!same(cur[0], cur[cur.length - 1]) && grown) {
      grown = false;
      for (let i = 0; i < parts.length; i++) {
        const p = parts[i];
        const end = cur[cur.length - 1];
        if (same(end, p[0])) cur = cur.concat(p.slice(1));
        else if (same(end, p[p.length - 1])) cur = cur.concat([...p].reverse().slice(1));
        else continue;
        parts.splice(i, 1);
        grown = true;
        break;
      }
    }
    if (same(cur[0], cur[cur.length - 1])) rings.push(cur);
  }
  return rings;
}

export function extractBuildings(ways: OsmWay[], rels: OsmRelation[], proj: LocalProjection): Building[] {
  const out: Building[] = [];
  for (const w of ways) {
    if (!w.tags?.building) continue;
    const outline = ring(w.geometry, proj);
    if (outline) out.push({ id: `w${w.id}`, outline, height: buildingHeight(w.tags), kind: w.tags.building });
  }
  for (const r of rels) {
    if (!r.tags?.building) continue;
    outerRings(r).forEach((g, i) => {
      const outline = ring(g, proj);
      if (outline) out.push({ id: `r${r.id}.${i}`, outline, height: buildingHeight(r.tags!), kind: r.tags!.building });
    });
  }
  return out;
}

export function extractAreas(ways: OsmWay[], rels: OsmRelation[], proj: LocalProjection): Area[] {
  const out: Area[] = [];
  for (const w of ways) {
    const kind = areaKindOf(w.tags);
    if (!kind || w.tags?.building) continue;
    const outline = ring(w.geometry, proj);
    if (outline) out.push({ id: `w${w.id}`, kind, outline });
  }
  for (const r of rels) {
    const kind = areaKindOf(r.tags);
    if (!kind || r.tags?.building) continue;
    outerRings(r).forEach((g, i) => {
      const outline = ring(g, proj);
      if (outline) out.push({ id: `r${r.id}.${i}`, kind, outline });
    });
  }
  return out;
}

export function extractFootpaths(ways: OsmWay[], proj: LocalProjection): Footpath[] {
  const out: Footpath[] = [];
  for (const w of ways) {
    const kind = footClassOf(w.tags);
    if (!kind || w.tags?.area === 'yes') continue;
    out.push({ id: `w${w.id}`, kind, points: w.geometry.map((g) => proj.project(g)) });
  }
  return out;
}
