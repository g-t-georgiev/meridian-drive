import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { deckSpans, Earthworks, GROUND_BELOW_ROAD } from '../src/earthworks.ts';
import { FlatElevation } from '../src/elevation.ts';
import { HEIGHT_RES, importWorld, type TileData } from '../src/importer.ts';
import type { OsmDocument, OsmWay } from '../src/osm.ts';
import {
  OVERLAY_SCHEMA_VERSION,
  parseOverlay,
  stringifyOverlay,
  type OverlayEdit,
  type WorldOverlay,
} from '../src/overlay.ts';
import { LocalProjection } from '../src/projection.ts';
import { TILE_SIZE } from '../src/tiles.ts';

const origin = { lat: 34.05, lon: -118.25 };
const proj = new LocalProjection(origin);
/** A way through points given as world x, z (z = south). */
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

// Roads: w1 runs west to east through n2, where w2 heads north (to -z).
const doc: OsmDocument = {
  elements: [
    way(
      1,
      [1, 2, 3],
      [
        [-200, 0],
        [0, 0],
        [200, 0],
      ],
      { highway: 'residential' },
    ),
    way(
      2,
      [2, 4],
      [
        [0, 0],
        [0, -200],
      ],
      { highway: 'secondary' },
    ),
    way(10, [10, 11, 12, 13, 10], square(100, -80, 130, -50), { building: 'house' }),
    way(11, [20, 21, 22, 23, 20], square(-150, -80, -120, -50), { building: 'house' }),
    way(12, [30, 31, 32, 33, 30], square(100, -140, 140, -100), { leisure: 'park' }),
  ],
};
const build = (overlay?: WorldOverlay) =>
  importWorld(doc, {
    name: 'Test',
    origin,
    halfSize: 512,
    elevation: new FlatElevation(80),
    elevationLabel: 'flat',
    osmLabel: 'fixture',
    overlay,
  });
const overlay = (edits: OverlayEdit[]): WorldOverlay => ({ schemaVersion: OVERLAY_SCHEMA_VERSION, edits });
const all = <K extends 'buildings' | 'areas' | 'roads'>(tiles: Map<string, TileData>, k: K): TileData[K] =>
  [...tiles.values()].flatMap((t) => t[k] as unknown[]) as TileData[K];
/** The ground height the importer wrote at world (x, z) (nearest sample). */
function heightAt(tiles: Map<string, TileData>, x: number, z: number): number {
  const [tx, tz] = [Math.floor(x / TILE_SIZE), Math.floor(z / TILE_SIZE)];
  const t = tiles.get(`${tx}_${tz}`)!;
  const step = TILE_SIZE / (HEIGHT_RES - 1);
  const [i, j] = [Math.round((x - tx * TILE_SIZE) / step), Math.round((z - tz * TILE_SIZE) / step)];
  return t.heights[j * HEIGHT_RES + i];
}

test('an empty overlay changes nothing but the report', () => {
  const plain = build();
  const empty = build(overlay([]));
  assert.deepEqual(empty.manifest.overlay, { edits: 0, applied: [], orphaned: [], invalid: [], warnings: [] });
  delete empty.manifest.overlay;
  assert.deepEqual(empty, plain);
});

test('land cover replaces the buildings and areas under it and paints every tile it covers', () => {
  const r = build(
    overlay([
      {
        op: 'landcover',
        id: 'corn',
        kind: 'cornfield',
        outline: [
          [90, -400],
          [400, -400],
          [400, -40],
          [90, -40],
        ],
      },
    ]),
  );
  assert.deepEqual(
    all(r.tiles, 'buildings').map((b) => b.id),
    ['w11'],
  );
  const areas = all(r.tiles, 'areas');
  assert.ok(!areas.some((a) => a.id === 'w12'), 'the park under the field is gone');
  const field = areas.filter((a) => a.id === 'x:corn');
  // x 90..400 and z -400..-40 span tiles 0..1 by -2..-1.
  assert.equal(field.length, 4);
  assert.equal(field[0].kind, 'cornfield');
  assert.equal(r.manifest.stats.buildings, 1);
});

test('road edits: a curve with a height profile, attributes, a new bridge and a removed road', () => {
  const r = build(
    overlay([
      {
        op: 'editRoad',
        id: 'e1',
        target: 'w1:1',
        curve: {
          plan: [
            [0, 0],
            [100, 30],
            [200, 0],
          ],
          profile: [[100, 90]],
        },
        attributes: { lanesForward: 2 },
      },
      { op: 'addJunction', id: 'far', pos: [0, -400] },
      {
        op: 'addRoad',
        id: 'bridge',
        from: 'n4',
        to: 'x:far',
        curve: {
          plan: [
            [0, -200],
            [0, -400],
          ],
          profile: [[100, 88]],
          banking: [
            [0, 0],
            [200, 0.05],
          ],
        },
        attributes: { roadClass: 'primary', bridge: true, layer: 1 },
      },
      { op: 'removeRoad', id: 'e2', target: 'w1:0' },
    ]),
  );
  const edges = new Map(r.graph.edges.map((e) => [e.id, e]));
  const edited = edges.get('w1:1')!;
  assert.equal(edited.lanesForward, 2);
  // The curve passes through its handle and is sampled finely; its ends sit on the junctions.
  assert.ok(edited.points.some((p) => p[0] === 100 && p[2] === 30));
  assert.ok(edited.points.length > 100);
  assert.deepEqual([edited.points[0][1], edited.points.at(-1)![1]], [80, 80]);
  // The profile peaks at its control point and never overshoots it.
  const ys = edited.points.map((p) => p[1]);
  assert.ok(Math.max(...ys) <= 90 && Math.max(...ys) > 89.5);
  for (let i = 1; i < edited.points.length; i++) {
    const [a, b] = [edited.points[i - 1], edited.points[i]];
    assert.ok(Math.hypot(b[0] - a[0], b[2] - a[2]) <= 2.01);
  }
  const bridge = edges.get('x:bridge')!;
  assert.deepEqual([bridge.from, bridge.to, bridge.roadClass, bridge.bridge], ['n4', 'x:far', 'primary', true]);
  assert.equal(bridge.length, 200);
  assert.equal(bridge.points[50][1], 88);
  assert.equal(bridge.bank![0], 0);
  assert.equal(bridge.bank!.at(-1), 0.05);
  assert.equal(edges.get('w2:0')!.bank, undefined);
  assert.ok(!edges.has('w1:0'));
  const junctions = new Map(r.graph.junctions.map((j) => [j.id, j]));
  assert.ok(!junctions.has('n1'), 'the removed road took its dead-end junction with it');
  assert.deepEqual(junctions.get('n4')!.edges.sort(), ['w2:0', 'x:bridge']);
  assert.deepEqual(junctions.get('x:far')!.edges, ['x:bridge']);
  assert.ok(all(r.tiles, 'roads').some((p) => p.edge === 'x:bridge'));
  assert.equal(r.manifest.stats.largestNetworkShare, 1);
  // A smooth profile is steepest between its points, about 1.5x its average grade: 10 m
  // over 100 m peaks near 15 % (residential allows 12 %), 8 m over 100 m near 12 % (primary
  // allows 8 %). Both are flagged; a gentle edit is not.
  assert.deepEqual(
    r.manifest.overlay!.warnings.map((w) => w.edit),
    ['e1', 'bridge'],
  );
  assert.match(r.manifest.overlay!.warnings[0].reason, /^w1:1 reaches a 1\d\.\d % grade \(residential limit 12 %\)$/);
  const gentle = build(
    overlay([
      {
        op: 'editRoad',
        id: 'g',
        target: 'w1:1',
        curve: {
          plan: [
            [0, 0],
            [200, 0],
          ],
          profile: [[100, 83]],
        },
      },
    ]),
  );
  assert.deepEqual(gentle.manifest.overlay!.warnings, []);
});

test('curves, profiles and simplification', async () => {
  const { sampleCurve, monotoneCubic, simplifyPolyline } = await import('../src/overlay.ts');
  const straight = sampleCurve([
    { x: 0, z: 0 },
    { x: 10, z: 0 },
    { x: 20, z: 0 },
  ]);
  assert.ok(straight.every((p) => Math.abs(p.z) < 1e-9));
  assert.deepEqual(straight.at(-1), { x: 20, z: 0 });
  const y = monotoneCubic([
    [0, 0],
    [10, 10],
    [20, 10],
    [30, 0],
  ]);
  for (let s = 0; s <= 30; s += 0.5) assert.ok(y(s) >= 0 && y(s) <= 10 + 1e-9, `${s}: ${y(s)}`);
  assert.equal(y(15), 10);
  const wiggly = Array.from({ length: 21 }, (_, i) => ({ x: i * 5, z: i % 2 ? 0.2 : 0 }));
  assert.deepEqual(simplifyPolyline(wiggly, 0.5), [wiggly[0], wiggly[20]]);
  assert.equal(simplifyPolyline(wiggly, 0.1).length, 21);
});

test('moving a junction moves the ends of every road that meets there', () => {
  const r = build(overlay([{ op: 'moveJunction', id: 'm', target: 'n2', pos: [10, 5] }]));
  for (const e of r.graph.edges) {
    const end = e.from === 'n2' ? e.points[0] : e.to === 'n2' ? e.points.at(-1)! : undefined;
    if (end) assert.deepEqual([end[0], end[2]], [10, 5], e.id);
  }
  assert.deepEqual(r.graph.junctions.find((j) => j.id === 'n2')!.pos, [10, 80, 5]);
});

test('terrain edits flatten inside the outline and fade out over the falloff', () => {
  const r = build(
    overlay([
      {
        op: 'terrain',
        id: 't',
        mode: 'flatten',
        height: 70,
        outline: [
          [-300, -60],
          [-240, -60],
          [-240, 60],
          [-300, 60],
        ],
        falloff: 16,
      },
      {
        op: 'terrain',
        id: 'hill',
        mode: 'raise',
        height: 12,
        outline: [
          [200, 200],
          [260, 200],
          [260, 260],
          [200, 260],
        ],
        falloff: 0,
      },
    ]),
  );
  assert.equal(heightAt(r.tiles, -272, 0), 70);
  assert.equal(heightAt(r.tiles, -232, 0), 75); // 8 m out of 16: halfway on the smoothstep
  assert.equal(heightAt(r.tiles, -220, 0), 80);
  assert.equal(heightAt(r.tiles, 232, 232), 92);
  assert.equal(heightAt(r.tiles, 280, 232), 80);
  // Roads and buildings follow the edited ground.
  const w10 = all(r.tiles, 'buildings').find((b) => b.id === 'w10')!;
  assert.equal(w10.base, 80);
});

test('after a re-import, edits whose targets are gone are reported, not lost; the rest still apply', () => {
  const edits = overlay([
    { op: 'removeBuilding', id: 'gone', target: 'w999' },
    { op: 'editRoad', id: 'moved', target: 'w77:0', attributes: { lanesForward: 3 } },
    { op: 'addRoad', id: 'stub', from: 'n555', to: 'n4', curve: { plan: [] } },
    { op: 'addRoad', id: 'typo', from: 'x:nowhere', to: 'n4', curve: { plan: [] } },
    { op: 'removeBuilding', id: 'ok', target: 'w11' },
    { op: 'removeBuilding', id: 'twice', target: 'w11' },
    {
      op: 'landcover',
      id: 'tiny',
      kind: 'desert',
      outline: [
        [0, 0],
        [1, 1],
      ],
    },
  ]);
  const r = build(edits);
  assert.deepEqual(r.manifest.overlay, {
    edits: 7,
    applied: ['ok'],
    orphaned: [
      { edit: 'gone', target: 'w999', reason: 'no such building' },
      { edit: 'moved', target: 'w77:0', reason: 'no such road' },
      { edit: 'stub', target: 'n555', reason: 'no such junction' },
      { edit: 'twice', target: 'w11', reason: 'no such building' },
    ],
    invalid: [
      { edit: 'typo', reason: 'no junction x:nowhere' },
      { edit: 'tiny', reason: 'the outline needs at least 3 points' },
    ],
    warnings: [],
  });
  assert.deepEqual(
    all(r.tiles, 'buildings').map((b) => b.id),
    ['w10'],
  );
});

test('overlay files are checked for their version and duplicate ids', () => {
  assert.throws(() => parseOverlay({ schemaVersion: 2, edits: [] }), /schemaVersion 2/);
  assert.throws(() => parseOverlay({ edits: 3 }), /expected/);
  assert.throws(
    () =>
      parseOverlay({
        schemaVersion: 1,
        edits: [
          { op: 'removeRoad', id: 'a', target: 'w1:0' },
          { op: 'removeRoad', id: 'a', target: 'w1:1' },
        ],
      }),
    /duplicate edit id a/,
  );
  assert.equal(parseOverlay({ schemaVersion: 1, edits: [] }).edits.length, 0);
});

test('the edits file keeps points on one line and parses back', () => {
  const overlay = {
    schemaVersion: OVERLAY_SCHEMA_VERSION,
    edits: [
      {
        op: 'landcover' as const,
        id: 'c',
        kind: 'cornfield' as const,
        outline: [
          [1.5, -2],
          [3, 4e-7],
          [0, 1],
        ] as [number, number][],
      },
    ],
  };
  const text = stringifyOverlay(overlay);
  assert.ok(text.includes('[1.5, -2],'), text);
  assert.ok(text.includes('[3, 4e-7],'), text);
  assert.deepEqual(parseOverlay(JSON.parse(text)), overlay);
});

test('earthworks: an edited road gets fill or cut, a deck where it is high, or what its mode asks', () => {
  // w1:1 runs from (0, 0) to (200, 0) on flat ground at 80 m.
  const raise = (peak: number, mode?: 'auto' | 'embankment' | 'bridge') =>
    build(
      overlay([
        {
          op: 'editRoad',
          id: 'r',
          target: 'w1:1',
          curve: {
            plan: [
              [0, 0],
              [200, 0],
            ],
            profile: [[100, peak]],
            ...(mode ? { mode } : {}),
          },
        },
      ]),
    );
  const edgeOf = (r: ReturnType<typeof build>) => r.graph.edges.find((e) => e.id === 'w1:1')!;

  // 3 m up: all embankment. The ground sits just under the road across its width and
  // shoulder, then slopes back down to 80 m.
  const fill = raise(83);
  assert.equal(edgeOf(fill).graded, true);
  assert.equal(edgeOf(fill).decks, undefined);
  assert.ok(Math.abs(heightAt(fill.tiles, 100, 0) - (83 - GROUND_BELOW_ROAD)) < 0.05);
  assert.ok(Math.abs(heightAt(fill.tiles, 100, 4) - (83 - GROUND_BELOW_ROAD)) < 0.05);
  assert.ok(heightAt(fill.tiles, 100, 8) < 82.9 && heightAt(fill.tiles, 100, 8) > 80);
  assert.equal(heightAt(fill.tiles, 100, 20), 80);
  // The road's other end and the untouched road w2 stay on the original ground.
  assert.equal(heightAt(fill.tiles, 0, -100), 80);

  // 3 m down: a cut.
  const cut = raise(77);
  assert.ok(Math.abs(heightAt(cut.tiles, 100, 0) - (77 - GROUND_BELOW_ROAD)) < 0.05);
  assert.equal(heightAt(cut.tiles, 100, 20), 80);

  // 10 m up: a deck over the middle, where it is more than 4 m above the ground, on
  // embankment either side; the ground under the deck is left alone.
  const high = raise(90);
  const [deck] = edgeOf(high).decks!;
  assert.equal(edgeOf(high).decks!.length, 1);
  assert.ok(deck[0] > 20 && deck[0] < 80 && deck[1] > 120 && deck[1] < 180, `deck ${deck.join('–')}`);
  assert.equal(heightAt(high.tiles, 100, 0), 80);
  const ramp = edgeOf(high).points.find((p) => p[0] >= deck[0] - 12)!;
  assert.ok(Math.abs(heightAt(high.tiles, ramp[0], 0) - ramp[1] + GROUND_BELOW_ROAD) < 0.3);

  // Forced: embankment all the way up, or a bridge with no fill at all.
  const bank = raise(90, 'embankment');
  assert.equal(edgeOf(bank).decks, undefined);
  assert.ok(Math.abs(heightAt(bank.tiles, 100, 0) - (90 - GROUND_BELOW_ROAD)) < 0.05);
  const bridge = raise(83, 'bridge');
  assert.deepEqual(edgeOf(bridge).decks, [[0, 200]]);
  assert.equal(heightAt(bridge.tiles, 100, 0), 80);

  // An unknown mode is refused with the reason.
  const bad = raise(83, 'viaduct' as never);
  assert.match(bad.manifest.overlay!.invalid[0].reason, /unknown earthworks mode viaduct/);
});

test('deck spans: crossings interpolated, short gaps joined, stubs dropped', () => {
  const st = [0, 10, 20, 30, 40, 50, 60, 70, 80];
  assert.deepEqual(deckSpans(st, [0, 2, 6, 6, 6, 2, 0, 0, 0]), [[15, 45]]);
  // Two decks 10 m apart join; a deck shorter than 8 m becomes embankment.
  const joined = deckSpans(st, [0, 6, 6, 2, 6, 6, 0, 0, 0]);
  assert.equal(joined.length, 1);
  assert.ok(Math.abs(joined[0][0] - 20 / 3) < 1e-9 && Math.abs(joined[0][1] - 160 / 3) < 1e-9);
  assert.deepEqual(deckSpans(st, [0, 0, 0, 5, 0, 0, 0, 0, 0]), []);
  assert.deepEqual(deckSpans(st, [6, 6, 2, 0, 0, 0, 0, 0, 0]), [[0, 15]]);
  assert.deepEqual(
    deckSpans(
      st,
      st.map(() => 1),
      'bridge',
    ),
    [[0, 80]],
  );
  assert.deepEqual(
    deckSpans(
      st,
      st.map(() => 9),
      'embankment',
    ),
    [],
  );
});

test('earthworks blend: the nearer road wins where two meet, slopes are monotone', () => {
  const works = new Earthworks(
    [
      {
        points: [
          [0, 83, 0],
          [100, 83, 0],
        ],
        halfWidth: 3,
      },
      {
        points: [
          [50, 78, -100],
          [50, 78, -6],
        ],
        halfWidth: 3,
      },
    ],
    () => 80,
  );
  let last = Infinity;
  for (let z = 0; z <= 30; z += 0.5) {
    const h = works.heightAt(20, z);
    assert.ok(h <= last + 1e-9, `rises at z=${z}`);
    last = h;
  }
  assert.ok(Math.abs(works.heightAt(50, -40) - (78 - GROUND_BELOW_ROAD)) < 1e-9);
  assert.ok(Math.abs(works.heightAt(50, 0) - (83 - GROUND_BELOW_ROAD)) < 1e-9);
  assert.equal(works.heightAt(500, 500), 80);
});
