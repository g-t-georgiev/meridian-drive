import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { FlatElevation } from '../src/elevation.ts';
import { signedArea } from '../src/features.ts';
import { buildRoadGraph, connectedComponents } from '../src/graph.ts';
import { importWorld } from '../src/importer.ts';
import type { OsmDocument, OsmWay } from '../src/osm.ts';
import { LocalProjection } from '../src/projection.ts';
import { parseMaxspeed, roadAttributes } from '../src/tags.ts';
import { splitByTiles } from '../src/tiles.ts';

const origin = { lat: 34.05, lon: -118.25 };
const proj = new LocalProjection(origin);
/** Lat/lon for a point x metres east and n metres north of the origin. */
const at = (x: number, n: number) => proj.unproject({ x, z: -n });

function way(id: number, nodes: number[], coords: [number, number][], tags: Record<string, string>): OsmWay {
  return { type: 'way', id, nodes, geometry: coords.map(([x, n]) => at(x, n)), tags };
}

test('projection round-trips and puts north at -z', () => {
  const p = proj.project({ lat: 34.06, lon: -118.24 });
  assert.ok(p.x > 900 && p.x < 935, `east ${p.x}`);
  assert.ok(p.z < -1100 && p.z > -1120, `north as -z ${p.z}`);
  const back = proj.unproject(p);
  assert.ok(Math.abs(back.lat - 34.06) < 1e-8 && Math.abs(back.lon + 118.24) < 1e-8);
});

test('maxspeed parsing handles mph and km/h', () => {
  assert.equal(Math.round(parseMaxspeed('35 mph')! * 3.6), 56);
  assert.equal(parseMaxspeed('50'), 50 / 3.6);
  assert.equal(parseMaxspeed('none'), undefined);
});

test('lane defaults and one-way roads', () => {
  const two = roadAttributes({ highway: 'primary', lanes: '5' }, 'primary');
  assert.deepEqual([two.lanesForward, two.lanesBackward], [3, 2]);
  const one = roadAttributes({ highway: 'secondary', oneway: 'yes', lanes: '3' }, 'secondary');
  assert.deepEqual([one.lanesForward, one.lanesBackward], [3, 0]);
  const motorway = roadAttributes({ highway: 'motorway' }, 'motorway');
  assert.equal(motorway.lanesBackward, 0);
  assert.equal(roadAttributes({ highway: 'track', surface: 'gravel' }, 'track').surface, 'gravel');
});

test('ways are split into edges at shared nodes', () => {
  // A cross: one east-west street through node 2, one north-south street through node 2.
  const ways = [
    way(
      1,
      [1, 2, 3],
      [
        [-100, 0],
        [0, 0],
        [100, 0],
      ],
      { highway: 'residential' },
    ),
    way(
      2,
      [4, 2, 5],
      [
        [0, -100],
        [0, 0],
        [0, 100],
      ],
      { highway: 'residential' },
    ),
    way(
      3,
      [6, 7],
      [
        [500, 500],
        [600, 500],
      ],
      { highway: 'footway' },
    ),
  ];
  const g = buildRoadGraph(ways, proj);
  assert.equal(g.edges.length, 4);
  assert.equal(g.junctions.length, 5);
  const centre = g.junctions.find((j) => j.osmNode === 2)!;
  assert.equal(centre.edges.length, 4);
  assert.deepEqual(connectedComponents(g), [5]);
  for (const e of g.edges) assert.ok(Math.abs(e.length - 100) < 0.01);
});

test('oneway=-1 roads are reversed so edges follow traffic', () => {
  const g = buildRoadGraph(
    [
      way(
        1,
        [1, 2],
        [
          [0, 0],
          [50, 0],
        ],
        { highway: 'service', oneway: '-1' },
      ),
    ],
    proj,
  );
  assert.ok(g.edges[0].points[0].x > 49);
  assert.equal(g.edges[0].lanesBackward, 0);
});

test('splitByTiles cuts at borders and keeps pieces joined', () => {
  const lerp = (a: { x: number; z: number }, b: { x: number; z: number }, t: number) => ({
    x: a.x + (b.x - a.x) * t,
    z: a.z + (b.z - a.z) * t,
  });
  const pieces = splitByTiles(
    [
      { x: -10, z: 10 },
      { x: 600, z: 10 },
    ],
    lerp,
  );
  assert.deepEqual(
    pieces.map((p) => p.tx),
    [-1, 0, 1, 2],
  );
  for (let i = 1; i < pieces.length; i++) {
    assert.deepEqual(pieces[i].points[0], pieces[i - 1].points.at(-1));
  }
  assert.equal(pieces[1].points[0].x, 0);
  assert.equal(pieces[1].points.at(-1)!.x, 256);
});

test('importWorld builds tiles, buildings with heights, and a full heightfield', () => {
  const doc: OsmDocument = {
    elements: [
      way(
        1,
        [1, 2, 3],
        [
          [-300, 0],
          [0, 0],
          [300, 0],
        ],
        { highway: 'primary', name: 'Main St' },
      ),
      way(
        2,
        [4, 2],
        [
          [0, -200],
          [0, 0],
        ],
        { highway: 'secondary', bridge: 'yes' },
      ),
      way(
        10,
        [20, 21, 22, 23, 20],
        [
          [10, 10],
          [30, 10],
          [30, 30],
          [10, 30],
          [10, 10],
        ],
        {
          building: 'office',
          'building:levels': '10',
        },
      ),
      way(
        11,
        [30, 31, 32, 30],
        [
          [-100, 100],
          [-50, 100],
          [-75, 150],
          [-100, 100],
        ],
        { leisure: 'park' },
      ),
    ],
  };
  const r = importWorld(doc, {
    name: 'Test',
    origin,
    halfSize: 512,
    elevation: new FlatElevation(80),
    elevationLabel: 'flat',
    osmLabel: 'fixture',
  });
  assert.equal(r.manifest.stats.roadEdges, 3);
  assert.equal(r.manifest.stats.buildings, 1);
  assert.equal(r.tiles.size, 16);
  const b = [...r.tiles.values()].flatMap((t) => t.buildings)[0];
  assert.equal(b.height, 33);
  assert.equal(b.base, 80);
  const outline = b.outline.map(([x, z]) => ({ x, z }));
  assert.ok(signedArea(outline) > 0, 'outline is counter-clockwise');
  for (const t of r.tiles.values()) assert.equal(t.heights.length, 65 * 65);
  const roadPieces = [...r.tiles.values()].flatMap((t) => t.roads);
  const ys = roadPieces.flatMap((p) => p.points.map((q) => q[1]));
  assert.ok(
    ys.every((y) => y === 80),
    String([...new Set(ys)]),
  );
  assert.equal(r.graph.edges.find((e) => e.bridge)?.roadClass, 'secondary');
  assert.equal(r.manifest.stats.largestNetworkShare, 1);
});

test('Unreal export uses cm, Z up, X south, Y west and a 16-bit landscape heightmap', async () => {
  const { exportUnreal } = await import('../src/ue-export.ts');
  const { PNG } = await import('pngjs');
  const slope = { heightAt: (p: { lat: number; lon: number }) => 100 + (proj.project(p).x + 600) / 10 };
  const doc: OsmDocument = {
    elements: [
      way(
        1,
        [1, 2],
        [
          [0, 0],
          [100, -50],
        ],
        { highway: 'residential' },
      ),
    ],
  };
  const r = importWorld(doc, {
    name: 'T',
    origin,
    halfSize: 512,
    elevation: slope,
    elevationLabel: 's',
    osmLabel: 'f',
  });
  const ue = exportUnreal(r, slope);
  assert.equal(ue.manifest.heightmap.size, 1009);
  const road = ue.roads[0];
  // 100 m east and 50 m south -> X = 5000 cm (south), Y = -10000 cm (Y is west).
  assert.deepEqual(road.points.at(-1)!.slice(0, 2), [5000, -10000]);
  assert.ok(Math.abs(road.points[0][2] - 16000) < 2, `Z ${road.points[0][2]}`);
  const png = PNG.sync.read(ue.heightmap, { skipRescale: true } as never);
  assert.equal(png.width, 1009);
  const { minZ, maxZ } = ue.manifest.heightmap;
  assert.ok(minZ < maxZ);
  // The ground rises to the east, which is Unreal -Y: row 0 (min Y) is the high edge, and
  // along a row (Unreal X, south) it stays level.
  // pngjs returns 16-bit images as a Uint16Array of RGBA samples (grey in R, G and B).
  const samples = png.data as unknown as Uint16Array;
  const sample = (row: number, col: number) => samples[(row * png.width + col) * 4];
  assert.ok(sample(0, 0) > sample(1008, 0) + 30000, `${sample(0, 0)} vs ${sample(1008, 0)}`);
  assert.ok(Math.abs(sample(500, 0) - sample(500, 1008)) < 2);
});

test('roads on a hillside are level across; the ground along them keeps its rise; off is the old ground', () => {
  // Ground rising 1 m in 2 to the south (+z, so northings fall), and 1 in 50 to the east.
  const hill = { heightAt: (p: { lat: number; lon: number }) => 200 + proj.project(p).z / 2 + proj.project(p).x / 50 };
  // A road east along the hillside (z = 50, two lanes) and one that ends on it from the north.
  const doc: OsmDocument = {
    elements: [
      way(
        1,
        [1, 2, 3],
        [
          [-200, -50],
          [0, -50],
          [200, -50],
        ],
        { highway: 'residential' },
      ),
      way(
        2,
        [2, 4],
        [
          [0, -50],
          [0, 100],
        ],
        { highway: 'residential' },
      ),
    ],
  };
  const build = (levelRoads: boolean) =>
    importWorld(doc, {
      name: 'T',
      origin,
      halfSize: 512,
      elevation: hill,
      elevationLabel: 'h',
      osmLabel: 'f',
      levelRoads,
    });
  const [levelled, raw] = [build(true), build(false)];
  const step = 256 / 64;
  /** The ground at the heightfield sample nearest (x, z). */
  const ground = (r: ReturnType<typeof build>, x: number, z: number) => {
    const [tx, tz] = [Math.floor(x / 256), Math.floor(z / 256)];
    const t = r.tiles.get(`${tx}_${tz}`)!;
    const [i, j] = [Math.round((x - tx * 256) / step), Math.round((z - tz * 256) / step)];
    return t.heights[j * 65 + i];
  };
  for (const x of [-120, -60, 40, 120]) {
    const centre = ground(levelled, x, 48);
    // The samples across the road (z = 44 .. 56, up to 6 m from its centreline at z = 50: past
    // its edges, within the levelled shoulder), level with each other.
    for (const dz of [-4, 4, 8]) assert.ok(Math.abs(ground(levelled, x, 48 + dz) - centre) < 0.05, `x ${x}, dz ${dz}`);
    // Unlevelled, the same span rises 8 m.
    assert.ok(ground(raw, x, 56) - ground(raw, x, 40) > 7.5);
    // Along it, the ground still rises to the east (1 in 50).
    assert.ok(Math.abs(ground(levelled, x + 40, 48) - centre - 0.8) < 0.1);
    // Far off the road, the ground is untouched.
    assert.equal(ground(levelled, x, 120), ground(raw, x, 120));
  }
  // Both roads end at their junction at the same height: no step where they meet.
  const ends = levelled.graph.edges.flatMap((e) =>
    [e.points[0], e.points.at(-1)!].filter((p) => Math.hypot(p[0], p[2] - 50) < 0.5).map((p) => p[1]),
  );
  assert.ok(ends.length >= 3 && Math.max(...ends) - Math.min(...ends) < 0.01, String(ends));
});
