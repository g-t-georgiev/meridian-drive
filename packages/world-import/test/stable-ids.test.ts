import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { connectedComponents, edgeId, junctionId } from '../src/graph.ts';
import { FlatElevation } from '../src/elevation.ts';
import { HEIGHT_RES, importWorld, type ImportResult } from '../src/importer.ts';
import type { OsmDocument, OsmWay } from '../src/osm.ts';
import { LocalProjection } from '../src/projection.ts';
import { attributionFor, DATA_SOURCES } from '../src/provenance.ts';
import { contentId, readVersioned, SCHEMA_VERSION, SchemaError } from '../src/schema.ts';
import { exportUnreal } from '../src/ue-export.ts';

const origin = { lat: 34.05, lon: -118.25 };
const proj = new LocalProjection(origin);
const at = (x: number, n: number) => proj.unproject({ x, z: -n });
const way = (id: number, nodes: number[], coords: [number, number][], tags: Record<string, string>): OsmWay => ({
  type: 'way',
  id,
  nodes,
  geometry: coords.map(([x, n]) => at(x, n)),
  tags,
});

/** A small town: a main street split by two side streets, a one-way, a footpath, buildings. */
const elements: OsmWay[] = [
  way(
    501,
    [1, 2, 3, 4],
    [
      [-400, 0],
      [-100, 0],
      [100, 0],
      [400, 0],
    ],
    { highway: 'primary' },
  ),
  way(
    502,
    [5, 2],
    [
      [-100, -300],
      [-100, 0],
    ],
    { highway: 'residential' },
  ),
  way(
    503,
    [3, 6, 7],
    [
      [100, 0],
      [100, 200],
      [300, 300],
    ],
    { highway: 'secondary', oneway: '-1' },
  ),
  way(
    504,
    [8, 9],
    [
      [-50, 50],
      [50, 50],
    ],
    { highway: 'footway' },
  ),
  way(
    510,
    [20, 21, 22, 23, 20],
    [
      [10, 10],
      [30, 10],
      [30, 30],
      [10, 30],
      [10, 10],
    ],
    { building: 'yes' },
  ),
  way(
    511,
    [24, 25, 26, 24],
    [
      [-200, 100],
      [-150, 100],
      [-175, 150],
      [-200, 100],
    ],
    { building: 'house' },
  ),
];

// Terrain: a slope east and a bump north, between 50 and ~110 m.
const hills = {
  heightAt: (p: { lat: number; lon: number }) => {
    const q = proj.project(p);
    return 80 + q.x / 20 + 10 * Math.sin(q.z / 90);
  },
};

const run = (els: OsmWay[]): ImportResult =>
  importWorld({ elements: els } as OsmDocument, {
    name: 'Town',
    origin,
    halfSize: 512,
    elevation: hills,
    elevationLabel: 'hills',
    osmLabel: 'fixture',
  });

/** Everything the importer writes, as the JSON it would put on disk. */
const files = (r: ImportResult) =>
  JSON.stringify({
    manifest: r.manifest,
    graph: r.graph,
    tiles: [...r.tiles.entries()].sort(([a], [b]) => (a < b ? -1 : 1)),
  });

test('road and junction ids come from OSM ids', () => {
  const { graph } = run(elements);
  assert.deepEqual(
    graph.edges.map((e) => e.id),
    ['w501:0', 'w501:1', 'w501:2', 'w502:0', 'w503:0'],
  );
  assert.deepEqual(
    graph.junctions.map((j) => j.id),
    ['n1', 'n2', 'n3', 'n4', 'n5', 'n7'],
  );
  // The one-way is reversed to follow traffic but keeps the id of its OSM order.
  const oneWay = graph.edges.find((e) => e.id === 'w503:0')!;
  assert.deepEqual([oneWay.from, oneWay.to], [junctionId(7), junctionId(3)]);
  assert.equal(edgeId(503, 0), oneWay.id);
  for (const j of graph.junctions) for (const id of j.edges) assert.ok(graph.edges.some((e) => e.id === id));
});

test('ids and output are the same for shuffled input and on re-import', () => {
  const first = files(run(elements));
  assert.equal(files(run(elements)), first, 're-import');
  const shuffled = [elements[3], elements[5], elements[2], elements[0], elements[4], elements[1]];
  assert.equal(files(run(shuffled)), first, 'shuffled input');
  assert.equal(files(run([...elements].reverse())), first, 'reversed input');
});

test('no duplicate ids; the network stays one connected piece', () => {
  const r = run(elements);
  const all = [
    ...r.graph.edges.map((e) => e.id),
    ...r.graph.junctions.map((j) => j.id),
    ...[...r.tiles.values()].flatMap((t) => [...t.buildings, ...t.areas].map((f) => f.id)),
  ];
  assert.equal(new Set(all).size, all.length);
  const footpaths = [...r.tiles.values()].flatMap((t) => t.footpaths.map((f) => f.id));
  assert.deepEqual([...new Set(footpaths)], ['w504']);
  const graph = { junctions: r.graph.junctions.map((j) => ({ ...j, pos: { x: 0, z: 0 } })), edges: [] as never[] };
  const edges = r.graph.edges.map((e) => ({ ...e, points: [] }));
  assert.deepEqual(connectedComponents({ ...graph, edges }), [6]);
  assert.equal(r.manifest.stats.largestNetworkShare, 1);
  // Every road piece in a tile names an edge of the graph.
  const ids = new Set(r.graph.edges.map((e) => e.id));
  for (const t of r.tiles.values()) for (const p of t.roads) assert.ok(ids.has(p.edge), p.edge);
});

test('neighbouring tiles share identical heights along their seams; heights stay in range', () => {
  const r = run(elements);
  const n = HEIGHT_RES;
  let seams = 0;
  for (const t of r.tiles.values()) {
    const east = r.tiles.get(`${t.tx + 1}_${t.tz}`);
    if (east)
      for (let j = 0; j < n; j++) {
        assert.equal(t.heights[j * n + n - 1], east.heights[j * n], `east seam ${t.tx},${t.tz} row ${j}`);
        seams++;
      }
    const south = r.tiles.get(`${t.tx}_${t.tz + 1}`);
    if (south)
      for (let i = 0; i < n; i++) {
        assert.equal(t.heights[(n - 1) * n + i], south.heights[i], `south seam ${t.tx},${t.tz} col ${i}`);
        seams++;
      }
    for (const h of t.heights) assert.ok(h >= 40 && h <= 120, `height ${h}`);
  }
  assert.ok(seams > 0, 'the fixture has seams');
});

test('every output carries the schema version; readers migrate old and refuse newer', () => {
  const r = run(elements);
  assert.equal(r.manifest.schemaVersion, SCHEMA_VERSION);
  assert.equal(r.graph.schemaVersion, SCHEMA_VERSION);
  for (const t of r.tiles.values()) assert.equal(t.schemaVersion, SCHEMA_VERSION);
  assert.equal(exportUnreal(r, hills).manifest.schemaVersion, SCHEMA_VERSION);
  assert.deepEqual(readVersioned('manifest', r.manifest), r.manifest);

  assert.throws(
    () => readVersioned('graph', { ...r.graph, schemaVersion: SCHEMA_VERSION + 1 }),
    /newer than this reader/,
  );
  assert.throws(() => readVersioned('tile', { tx: 0 }), SchemaError);

  // Version 1 files: `format` and positional ids.
  const v1Manifest = { format: 1, name: 'Old' };
  assert.deepEqual(readVersioned('manifest', v1Manifest), {
    schemaVersion: 4,
    name: 'Old',
    source: { datasets: attributionFor(['osm', 'terrain-tiles']).datasets },
  });
  const v1Graph = {
    format: 1,
    junctions: [
      { id: 0, osmNode: 11, edges: [0, 1] },
      { id: 1, osmNode: 12, edges: [0] },
      { id: 2, osmNode: 13, edges: [1] },
    ],
    edges: [
      { id: 0, wayId: 7, from: 0, to: 1 },
      { id: 1, wayId: 7, from: 0, to: 2 },
    ],
  };
  const g = readVersioned<{ junctions: { id: string; edges: string[] }[]; edges: { id: string; to: string }[] }>(
    'graph',
    v1Graph,
  );
  assert.deepEqual(
    g.edges.map((e) => [e.id, e.to]),
    [
      ['w7:0', 'n12'],
      ['w7:1', 'n13'],
    ],
  );
  assert.deepEqual(g.junctions[0], { id: 'n11', osmNode: 11, edges: ['w7:0', 'w7:1'] });
  assert.throws(() => readVersioned('tile', { format: 1, roads: [] }), /re-import/);
});

test('content ids are stable and ignore key order', () => {
  const a = contentId('g', { kind: 'cone', at: [1, 2] });
  assert.equal(a, contentId('g', { at: [1, 2], kind: 'cone' }));
  assert.notEqual(a, contentId('g', { kind: 'cone', at: [1, 3] }));
  assert.match(a, /^g[0-9a-f]{13}$/);
});

test('manifests credit every dataset used, with its licence', () => {
  const r = run(elements);
  assert.deepEqual(
    r.manifest.source.datasets.map((d) => [d.id, d.licence, d.shareAlike]),
    [
      ['osm', 'ODbL-1.0', true],
      ['terrain-tiles', DATA_SOURCES['terrain-tiles'].licence, false],
    ],
  );
  assert.match(r.manifest.source.attribution, /^© OpenStreetMap contributors; Elevation: Terrain Tiles/);
  assert.deepEqual(exportUnreal(r, hills).manifest.datasets, r.manifest.source.datasets);
  // Flat ground uses no elevation data, so it isn't credited.
  const flat = importWorld({ elements } as OsmDocument, {
    name: 'Flat',
    origin,
    elevation: new FlatElevation(0),
    elevationLabel: 'flat',
    osmLabel: 'fixture',
  });
  assert.deepEqual(
    flat.manifest.source.datasets.map((d) => d.id),
    ['osm'],
  );
  // A v2 manifest gains the datasets its attribution named.
  const v2 = { schemaVersion: 2, source: { attribution: '© OpenStreetMap contributors (ODbL)' } };
  const migrated = readVersioned<typeof r.manifest>('manifest', v2);
  assert.equal(migrated.schemaVersion, 4);
  assert.deepEqual(
    migrated.source.datasets.map((d) => d.id),
    ['osm'],
  );
});
