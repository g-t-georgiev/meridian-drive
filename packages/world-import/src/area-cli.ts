#!/usr/bin/env node
/**
 * Fetches an area's OpenStreetMap extract from Overpass and imports it with terrain.
 *
 *   bun run --filter @meridian/world-import area hollywood            # fetch (if missing) + import
 *   bun run --filter @meridian/world-import area hollywood --refetch  # fetch again
 *
 * Reads `data/areas/<area>.json`, writes `data/osm/<area>.json` (the raw extract) and
 * `data/world/<area>/` (manifest, graph, tiles, preview). Both are git-ignored: they're
 * derived data, rebuilt from this script. Overpass is a shared public service: this asks
 * once and backs off when it's busy.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

interface Area {
  name: string;
  origin: [number, number];
  halfSize: number;
  /** south, west, north, east */
  bbox: [number, number, number, number];
}

/** The repository's `data/` folder. */
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'data');
const [areaId, ...flags] = process.argv.slice(2);
if (!areaId) {
  console.error('usage: area <area> [--refetch]');
  process.exit(2);
}
const area = JSON.parse(await readFile(join(root, 'areas', `${areaId}.json`), 'utf8')) as Area;
const osmFile = join(root, 'osm', `${areaId}.json`);

/** Everything the importer reads: roads, buildings, areas, signals. */
export function overpassQuery(bbox: Area['bbox']): string {
  const b = bbox.join(',');
  const parts = [
    'way["highway"]',
    'way["building"]',
    'relation["building"]',
    'way["landuse"]',
    'relation["landuse"]',
    'way["natural"]',
    'relation["natural"]',
    'way["leisure"]',
    'relation["leisure"]',
    'way["amenity"="parking"]',
    'node["highway"="traffic_signals"]',
  ];
  return `[out:json][timeout:180];(${parts.map((p) => `${p}(${b});`).join('')});out geom;`;
}

if (!existsSync(osmFile) || flags.includes('--refetch')) {
  await mkdir(dirname(osmFile), { recursive: true });
  const body = new URLSearchParams({ data: overpassQuery(area.bbox) });
  for (let attempt = 0; ; attempt++) {
    const res = await fetch('https://overpass-api.de/api/interpreter', {
      method: 'POST',
      body,
      headers: { 'User-Agent': 'world-import/0.1 (generic client)' },
    });
    const text = await res.text();
    if (res.ok && text.startsWith('{')) {
      await writeFile(osmFile, text);
      console.log(`fetched ${osmFile} (${(text.length / 1e6).toFixed(1)} MB)`);
      break;
    }
    if (attempt >= 5) throw new Error(`Overpass failed: ${res.status} ${text.slice(0, 200)}`);
    const wait = 15 * 2 ** attempt;
    console.log(`Overpass busy (${res.status}), retrying in ${wait} s`);
    await new Promise((r) => setTimeout(r, wait * 1000));
  }
}

const cli = join(dirname(fileURLToPath(import.meta.url)), 'cli.ts');
const args = [
  cli,
  '--in',
  osmFile,
  '--out',
  join(root, 'world', areaId),
  '--name',
  area.name,
  '--origin',
  area.origin.join(','),
  '--half-size',
  String(area.halfSize),
  '--cache',
  join(root, '..', '.cache', 'elevation'),
  '--preview',
];
// The hybrid-map edits for this area, if there are any (content/worlds/<area>/edits.json).
const edits = join(root, '..', 'content', 'worlds', areaId, 'edits.json');
if (existsSync(edits)) args.push('--overlay', edits);
const run = spawnSync(process.execPath, args, { stdio: 'inherit' });
process.exit(run.status ?? 1);
