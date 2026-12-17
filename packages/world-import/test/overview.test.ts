import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { FlatElevation, type ElevationSource } from '../src/elevation.ts';
import { HEIGHT_RES, importWorld } from '../src/importer.ts';
import type { OsmDocument, OsmWay } from '../src/osm.ts';
import {
  buildOverview,
  cellSize,
  COVER_CLASSES,
  COVER_RES,
  decodeCover,
  GRID_RES,
  levelForScale,
  nodeSize,
  nodesInView,
  roadClassesAt,
} from '../src/overview.ts';
import { LocalProjection } from '../src/projection.ts';
import { TILE_SIZE } from '../src/tiles.ts';

const origin = { lat: 34.05, lon: -118.25 };
const proj = new LocalProjection(origin);
function way(id: number, nodes: number[], xz: [number, number][], tags: Record<string, string>): OsmWay {
  return { type: 'way', id, nodes, geometry: xz.map(([x, z]) => proj.unproject({ x, z })), tags };
}
const square = (x0: number, z0: number, x1: number, z1: number): [number, number][] => [
  [x0, z0],
  [x1, z0],
  [x1, z1],
  [x0, z1],
  [x0, z0],
];
// A wiggly residential street, a straight primary road, a big park, a big and a small building.
const wiggle: [number, number][] = Array.from({ length: 41 }, (_, i) => [-1000 + i * 50, 300 + (i % 2) * 3]);
const doc: OsmDocument = {
  elements: [
    way(
      1,
      wiggle.map((_, i) => 100 + i),
      wiggle,
      { highway: 'residential' },
    ),
    way(
      2,
      [1, 2],
      [
        [0, -1000],
        [0, 1000],
      ],
      { highway: 'primary' },
    ),
    way(3, [10, 11, 12, 13, 10], square(-900, -900, -500, -500), { leisure: 'park' }),
    way(4, [20, 21, 22, 23, 20], square(200, -200, 260, -140), { building: 'warehouse' }),
    way(5, [30, 31, 32, 33, 30], square(400, -200, 406, -194), { building: 'house' }),
  ],
};
// Ground rising 0.1 m per metre east, so heights can be checked exactly.
const slope: ElevationSource = { heightAt: (p) => 100 + proj.project(p).x / 10 };
const world = importWorld(doc, {
  name: 'Test',
  origin,
  halfSize: 1024,
  elevation: slope,
  elevationLabel: 'slope',
  osmLabel: 'fixture',
});
const { index, nodes } = buildOverview(world.graph, world.tiles.values());
const node = (level: number, nx: number, nz: number) =>
  nodes.find((n) => n.level === level && n.nx === nx && n.nz === nz)!;

test('levels go up until the 2 x 2 nodes around the origin cover everything', () => {
  // 8 x 8 tiles (-4..3): levels 1 (16 nodes), 2 (4 nodes) and stop.
  assert.deepEqual(
    index.levels.map((l) => [l.level, l.nodes.length]),
    [
      [1, 16],
      [2, 4],
    ],
  );
  assert.deepEqual(index.levels[1].nodes, ['-1_-1', '-1_0', '0_-1', '0_0']);
  assert.equal(nodes.length, 20);
});

test('heights sample the full tiles', () => {
  const n = node(1, 0, 0);
  assert.equal(n.heights.length, GRID_RES * GRID_RES);
  assert.deepEqual(n.origin, [0, 0]);
  const cell = cellSize(1);
  for (const [i, j] of [
    [0, 0],
    [16, 5],
    [32, 32],
  ])
    assert.equal(n.heights[j * GRID_RES + i], 100 + (i * cell) / 10);
  // Every grid point lies on the tiles: nothing is missing inside the area.
  assert.ok(nodes.every((m) => m.heights.every((h) => h !== null)));
});

test('roads are simplified to the level and minor classes drop out', () => {
  const pieces = (level: number, edge: string) =>
    nodes.filter((n) => n.level === level).flatMap((n) => n.roads.filter((r) => r.edge === edge));
  // The 3 m wiggle is below a quarter of a level-1 cell (16 m / 4): it straightens out.
  const residential = pieces(1, 'w1:0');
  assert.ok(residential.length >= 4);
  for (const r of residential) assert.ok(r.points.length <= 3, `${r.points.length} points`);
  const primary = pieces(2, 'w2:0');
  assert.deepEqual(
    primary.map((r) => r.points.length),
    [2, 2],
  );
  // Service roads go at level 2, residential streets at 3, tertiary at 4.
  assert.ok(roadClassesAt(1).includes('service'));
  assert.ok(!roadClassesAt(2).includes('service') && roadClassesAt(2).includes('residential'));
  assert.ok(!roadClassesAt(3).includes('residential'));
  assert.deepEqual(roadClassesAt(9), ['motorway', 'trunk', 'primary', 'secondary']);
});

test('cover marks areas and built-up cells; small buildings only show as cover', () => {
  const n = node(2, -1, -1);
  const cover = decodeCover(n);
  assert.equal(cover.length, COVER_RES * COVER_RES);
  const at = (x: number, z: number) => {
    const c = nodeSize(2) / COVER_RES;
    return COVER_CLASSES[cover[Math.floor((z - n.origin[1]) / c) * COVER_RES + Math.floor((x - n.origin[0]) / c)]];
  };
  assert.equal(at(-700, -700), 'park');
  assert.equal(at(-100, -900), 'ground');
  const ne = node(1, 0, -1);
  const neCover = decodeCover(ne);
  const c = nodeSize(1) / COVER_RES;
  assert.equal(COVER_CLASSES[neCover[Math.floor((-197 + 512) / c) * COVER_RES + Math.floor(403 / c)]], 'built');
  assert.deepEqual(
    ne.buildings.map((b) => b.id),
    ['w4'],
  );
  assert.equal(ne.buildings[0].height > 0, true);
});

test('choosing a level and the nodes in view', () => {
  // 1 m per pixel: level-1 cells (16 m) are 16 px, too coarse; the full tiles it is.
  assert.equal(levelForScale(1, 4), 0);
  assert.equal(levelForScale(4, 4), 1);
  assert.equal(levelForScale(64, 4), 4);
  assert.equal(levelForScale(64, 2), 2);
  const all = new Set(index.levels[0].nodes);
  assert.deepEqual(
    nodesInView({ minX: -10, minZ: -10, maxX: 10, maxZ: 10 }, 1, all).map((n) => n.key),
    ['-1_-1', '0_-1', '-1_0', '0_0'],
  );
  assert.deepEqual(nodesInView({ minX: 5000, minZ: 5000, maxX: 6000, maxZ: 6000 }, 1, all), []);
});

test('flat worlds and a single tile still build', () => {
  const tiny = importWorld(
    {
      elements: [
        way(
          1,
          [1, 2],
          [
            [10, 10],
            [100, 10],
          ],
          { highway: 'service' },
        ),
      ],
    },
    { name: 'T', origin, elevation: new FlatElevation(5), elevationLabel: 'flat', osmLabel: 'x' },
  );
  const o = buildOverview(tiny.graph, tiny.tiles.values());
  assert.deepEqual(
    o.index.levels.map((l) => l.nodes),
    [['0_0']],
  );
  assert.equal(o.nodes[0].heights[0], 5);
  assert.equal(o.nodes[0].roads[0].roadClass, 'service');
  assert.equal(HEIGHT_RES, 65);
  assert.equal(TILE_SIZE, 256);
});
