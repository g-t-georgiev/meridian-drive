#!/usr/bin/env node
/**
 * Imports an Overpass JSON extract (`out geom`) into world tiles.
 *
 *   node src/cli.ts --in la.json --out out/la --name "Los Angeles" \
 *     --origin 34.0466,-118.2551 [--half-size 1024] [--zoom 15] [--flat] [--preview] [--ue]
 */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';
import { FlatElevation, TerrariumElevation } from './elevation.ts';
import { importWorld } from './importer.ts';
import { parseOverlay } from './overlay.ts';
import { buildOverview } from './overview.ts';
import type { OsmDocument } from './osm.ts';
import { renderPreview } from './preview.ts';
import { exportUnreal } from './ue-export.ts';

const { values } = parseArgs({
  options: {
    in: { type: 'string' },
    out: { type: 'string' },
    name: { type: 'string', default: 'World' },
    origin: { type: 'string' },
    'half-size': { type: 'string' },
    zoom: { type: 'string', default: '15' },
    cache: { type: 'string', default: '.cache/elevation' },
    flat: { type: 'boolean', default: false },
    preview: { type: 'boolean', default: false },
    ue: { type: 'boolean', default: false },
    overlay: { type: 'string' },
  },
});

if (!values.in || !values.out || !values.origin) {
  console.error(
    'usage: --in <overpass.json> --out <dir> --origin <lat,lon> [--name] [--half-size m] [--zoom 15] [--flat] [--preview] [--ue] [--overlay edits.json]',
  );
  process.exit(2);
}

const [lat, lon] = values.origin.split(',').map(Number);
const origin = { lat, lon };
const halfSize = values['half-size'] ? Number(values['half-size']) : undefined;
const doc = JSON.parse(await readFile(values.in, 'utf8')) as OsmDocument;

let elevation;
let elevationLabel;
if (values.flat) {
  elevation = new FlatElevation(0);
  elevationLabel = 'flat';
} else {
  const zoom = Number(values.zoom);
  const terrarium = new TerrariumElevation(zoom, values.cache!);
  // Rough lat/lon box: the import area, or the extract's own bounds.
  const span = (halfSize ?? 5000) + 600;
  const dLat = span / 111_000;
  const dLon = span / (111_000 * Math.cos((lat * Math.PI) / 180));
  const n = await terrarium.prefetch({ lat: lat - dLat, lon: lon - dLon }, { lat: lat + dLat, lon: lon + dLon });
  elevation = terrarium;
  elevationLabel = `terrarium z${zoom} (${n} tiles)`;
}

const overlay = values.overlay ? parseOverlay(JSON.parse(await readFile(values.overlay, 'utf8'))) : undefined;

const t0 = performance.now();
const result = importWorld(doc, {
  name: values.name!,
  origin,
  halfSize,
  elevation,
  elevationLabel,
  osmLabel: basename(values.in),
  overlay,
});
const report = result.manifest.overlay;
if (report) {
  console.log(`overlay: ${report.applied.length} of ${report.edits} edits applied`);
  for (const o of report.orphaned) console.warn(`  orphaned ${o.edit}: ${o.target} (${o.reason})`);
  for (const o of report.invalid) console.warn(`  invalid ${o.edit}: ${o.reason}`);
}
const ms = Math.round(performance.now() - t0);

await mkdir(join(values.out, 'tiles'), { recursive: true });
await writeFile(join(values.out, 'manifest.json'), JSON.stringify(result.manifest, null, 1));

// The overview pyramid (overview.ts), for maps that show the whole world at once.
const overview = buildOverview(result.graph, result.tiles.values());
await rm(join(values.out, 'overview'), { recursive: true, force: true });
let overviewBytes = 0;
for (const node of overview.nodes) {
  const dir = join(values.out, 'overview', String(node.level));
  await mkdir(dir, { recursive: true });
  const json = JSON.stringify(node);
  overviewBytes += json.length;
  await writeFile(join(dir, `${node.nx}_${node.nz}.json`), json);
}
await writeFile(join(values.out, 'overview', 'index.json'), JSON.stringify(overview.index, null, 1));
console.log(
  `overview: ${overview.index.levels.length} levels, ${overview.nodes.length} nodes, ${(overviewBytes / 1e6).toFixed(2)} MB`,
);
await writeFile(join(values.out, 'graph.json'), JSON.stringify(result.graph));
let bytes = 0;
for (const [key, tile] of result.tiles) {
  const json = JSON.stringify(tile);
  bytes += json.length;
  await writeFile(join(values.out, 'tiles', `${key}.json`), json);
}
if (values.preview) {
  await writeFile(join(values.out, 'preview.svg'), renderPreview(result.manifest, result.graph, result.tiles.values()));
}

if (values.ue) {
  const ue = exportUnreal(result, elevation);
  const dir = join(values.out, 'ue');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(ue.manifest, null, 1));
  await writeFile(join(dir, 'heightmap.png'), ue.heightmap);
  await writeFile(join(dir, 'roads.json'), JSON.stringify(ue.roads));
  await writeFile(join(dir, 'buildings.json'), JSON.stringify(ue.buildings));
  console.log(
    `ue export: ${ue.manifest.heightmap.size} px heightmap, ${ue.roads.length} roads, ${ue.buildings.length} buildings`,
  );
}

console.log(JSON.stringify({ ...result.manifest.stats, importMs: ms, tileMB: Math.round(bytes / 1e4) / 100 }, null, 1));
