import type { GraphFile, TileData, WorldManifest } from './importer.ts';

const ROAD_COLOR: Record<string, string> = {
  motorway: '#e8743b',
  trunk: '#f0a03a',
  primary: '#f5c84c',
  secondary: '#f7e27a',
  tertiary: '#ffffff',
  residential: '#ffffff',
  service: '#cfd3d8',
  track: '#b08a5a',
};

const AREA_COLOR: Record<string, string> = {
  park: '#9fd38f',
  grass: '#b9e0a5',
  forest: '#7fb878',
  water: '#8cc2e8',
  parking: '#d9d6cf',
  plaza: '#e6e1d6',
  sports: '#a8d8a0',
};

/** A top-down SVG of an imported world: terrain shading, areas, buildings, roads, tile grid. */
export function renderPreview(manifest: WorldManifest, graph: GraphFile, tiles: Iterable<TileData>): string {
  const { minX, minZ, maxX, maxZ } = manifest.bounds;
  const w = maxX - minX;
  const h = maxZ - minZ;
  const all = [...tiles];
  let lo = Infinity;
  let hi = -Infinity;
  for (const t of all) {
    for (const y of t.heights) {
      if (y < lo) lo = y;
      if (y > hi) hi = y;
    }
  }
  const res = manifest.heightRes;
  const cell = manifest.tileSize / (res - 1);

  const out: string[] = [];
  out.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${minX} ${minZ} ${w} ${h}" width="${Math.round(w / 2)}" height="${Math.round(h / 2)}">`,
  );
  out.push(`<rect x="${minX}" y="${minZ}" width="${w}" height="${h}" fill="#e9e6df"/>`);

  // Terrain: one rect per 4 cells, shaded by height.
  for (const t of all) {
    for (let j = 0; j < res - 1; j += 4) {
      for (let i = 0; i < res - 1; i += 4) {
        const y = t.heights[j * res + i];
        const k = hi > lo ? (y - lo) / (hi - lo) : 0;
        const c = Math.round(235 - k * 70);
        out.push(
          `<rect x="${t.tx * manifest.tileSize + i * cell}" y="${t.tz * manifest.tileSize + j * cell}" width="${cell * 4}" height="${cell * 4}" fill="rgb(${c},${c - 4},${c - 14})"/>`,
        );
      }
    }
  }

  for (const t of all) {
    for (const a of t.areas) {
      out.push(
        `<polygon points="${a.outline.map((p) => p.join(',')).join(' ')}" fill="${AREA_COLOR[a.kind] ?? '#ccc'}" fill-opacity="0.8"/>`,
      );
    }
  }
  for (const t of all) {
    for (const b of t.buildings) {
      const k = Math.min(b.height / 120, 1);
      const c = Math.round(170 - k * 90);
      out.push(
        `<polygon points="${b.outline.map((p) => p.join(',')).join(' ')}" fill="rgb(${c},${c + 4},${c + 12})"/>`,
      );
    }
  }
  for (const t of all) {
    for (const f of t.footpaths) {
      out.push(
        `<polyline points="${f.points.map((p) => `${p[0]},${p[2]}`).join(' ')}" fill="none" stroke="#b5654f" stroke-width="1" stroke-dasharray="3 2"/>`,
      );
    }
  }

  // Roads at their real width: lanes x lane width, casing first.
  const edges = new Map(graph.edges.map((e) => [e.id, e]));
  const order = ['service', 'track', 'residential', 'tertiary', 'secondary', 'primary', 'trunk', 'motorway'];
  const pieces = all
    .flatMap((t) => t.roads)
    .sort((a, b) => order.indexOf(edges.get(a.edge)!.roadClass) - order.indexOf(edges.get(b.edge)!.roadClass));
  for (const pass of ['casing', 'fill'] as const) {
    for (const r of pieces) {
      const e = edges.get(r.edge)!;
      const width = (e.lanesForward + e.lanesBackward) * e.laneWidth;
      const pts = r.points.map((p) => `${p[0]},${p[2]}`).join(' ');
      const stroke = pass === 'casing' ? '#5b6168' : e.bridge ? '#c9b8f0' : ROAD_COLOR[e.roadClass];
      out.push(
        `<polyline points="${pts}" fill="none" stroke="${stroke}" stroke-width="${pass === 'casing' ? width + 2 : width}" stroke-linecap="round" stroke-linejoin="round"/>`,
      );
    }
  }

  for (const t of all) {
    out.push(
      `<rect x="${t.tx * manifest.tileSize}" y="${t.tz * manifest.tileSize}" width="${manifest.tileSize}" height="${manifest.tileSize}" fill="none" stroke="#2b6cb0" stroke-width="1" stroke-opacity="0.5"/>`,
    );
  }
  out.push('</svg>');
  return out.join('\n');
}
