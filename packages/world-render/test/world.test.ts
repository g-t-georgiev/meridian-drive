import type { TileData } from '@meridian/world-import/browser';
import { describe, expect, test } from 'vite-plus/test';
import { buildBuildings, materialFor, signedArea2, triangulate } from '../src/buildings.ts';
import { MeshBuilder, tileHeightAt } from '../src/mesh-builder.ts';
import {
  CLEARANCE,
  DECK_THICKNESS,
  Earthworks,
  HEIGHT_RES,
  onDeck,
  RoadNetwork,
  roadWidth,
  TILE_SIZE,
  type RoadEdgeInfo,
} from '@meridian/world-import/browser';
import { buildTileContent } from '../src/tile-content.ts';
import { buildRoads, ROAD_LIFT } from '../src/roads.ts';
import { clearAsphalt, fitTile } from '../src/fit-tile.ts';
import {
  AREA_SURFACES,
  SURFACE_RES,
  terrainColours,
  terrainSurfaces,
  TEXTURE_SIZE,
  valueNoise,
} from '../src/terrain-texture.ts';

type Edge = Omit<RoadEdgeInfo, 'stations'>;
const edge = (id: string, points: [number, number, number][], extra: Partial<Edge> = {}): Edge => ({
  id,
  roadClass: 'primary',
  lanesForward: 1,
  lanesBackward: 1,
  laneWidth: 3.5,
  bridge: false,
  tunnel: false,
  layer: 0,
  from: `${id}a`,
  to: `${id}b`,
  points,
  ...extra,
});

const flatTile = (tx = 0, tz = 0, h = 10): TileData => ({
  schemaVersion: 4,
  tx,
  tz,
  heights: Array.from({ length: HEIGHT_RES * HEIGHT_RES }, () => h),
  roads: [],
  footpaths: [],
  buildings: [],
  areas: [],
});

describe('road network clearance', () => {
  test('raises a bridge over a crossing road to the clearance plus deck thickness', () => {
    // A 400 m bridge along x at ground level, crossing a road along z at x = 200.
    const net = new RoadNetwork([
      edge(
        'bridge',
        [
          [0, 10, 50],
          [400, 10, 50],
        ],
        { bridge: true, layer: 1 },
      ),
      edge('below', [
        [200, 10, 0],
        [200, 10, 100],
      ]),
    ]);
    net.solveClearance();
    const top = net.heightAt('bridge', 200, 50, 0);
    expect(top).toBeCloseTo(10 + CLEARANCE + DECK_THICKNESS, 3);
    // The ends stay put and the grade stays within primary's 8 %.
    const e = net.edge('bridge')!;
    expect(e.points[0][1]).toBe(10);
    expect(e.points.at(-1)![1]).toBe(10);
    for (let k = 1; k < e.points.length; k++) {
      const run = e.stations[k] - e.stations[k - 1];
      expect(Math.abs(e.points[k][1] - e.points[k - 1][1]) / run).toBeLessThanOrEqual(0.08 + 1e-9);
    }
    expect(net.clashes).toEqual([]);
    // Solving again changes nothing.
    net.solveClearance();
    expect(net.heightAt('bridge', 200, 50, 0)).toBeCloseTo(top, 6);
  });

  test('reports a deck too short to clear its crossing', () => {
    const net = new RoadNetwork([
      edge(
        'bridge',
        [
          [0, 10, 50],
          [60, 10, 50],
        ],
        { bridge: true, layer: 1 },
      ),
      edge('below', [
        [30, 10, 0],
        [30, 10, 100],
      ]),
    ]);
    net.solveClearance();
    expect(net.clashes).toHaveLength(1);
    expect(net.clashes[0].headroom).toBeLessThan(CLEARANCE);
    expect(net.clashes[0]).toMatchObject({ upper: 'bridge', lower: 'below' });
  });

  test('ignores roads that meet at a junction or run on top', () => {
    const net = new RoadNetwork([
      edge(
        'bridge',
        [
          [0, 10, 50],
          [400, 10, 50],
        ],
        { bridge: true, layer: 1, from: 'j' },
      ),
      edge(
        'joins',
        [
          [0, 10, 50],
          [0, 10, 200],
        ],
        { to: 'j' },
      ),
      edge(
        'above',
        [
          [200, 30, 0],
          [200, 30, 100],
        ],
        { layer: 2, bridge: true },
      ),
    ]);
    net.solveClearance();
    expect(net.heightAt('bridge', 200, 50, 0)).toBe(10);
  });

  /** A freeway on two decks at 20 m along x, meeting at x = 100, and a ramp that leaves it there. */
  const freeway = () => {
    const bridge = { bridge: true, layer: 1, roadClass: 'motorway', lanesForward: 3, lanesBackward: 0 };
    return [
      edge(
        'in',
        [
          [20, 20, 100],
          [100, 20, 100],
        ],
        { ...bridge, to: 'j' },
      ),
      edge(
        'on',
        [
          [100, 20, 100],
          [250, 20, 100],
        ],
        { ...bridge, from: 'j' },
      ),
      // The import put both its ends on the ground, at 10 m.
      edge(
        'ramp',
        [
          [100, 10, 100],
          [150, 10, 107],
          [200, 10, 140],
          [250, 10, 240],
        ],
        { ...bridge, lanesForward: 1, from: 'j' },
      ),
    ];
  };

  test('a ramp is brought up to the deck it leaves, and runs level with it until clear of it', () => {
    const net = new RoadNetwork(freeway());
    net.solveClearance();
    const e = net.edge('ramp')!;
    expect(e.points[0][1]).toBe(20);
    expect(net.heightAt('ramp', 125, 103.5, 0)).toBeCloseTo(20, 3);
    expect(e.points.at(-1)![1]).toBe(10);
    for (let k = 1; k < e.points.length; k++) {
      const grade = Math.abs(e.points[k][1] - e.points[k - 1][1]) / (e.stations[k] - e.stations[k - 1]);
      expect(grade).toBeLessThan(0.08);
    }
    // Solving again changes nothing.
    const before = structuredClone(e.points);
    net.solveClearance();
    expect(e.points).toEqual(before);
  });

  test('a deck that meets another deck stays up, with no barrier across the ramp', () => {
    const net = new RoadNetwork(freeway());
    net.solveClearance();
    const tile = flatTile();
    for (const e of net.all()) tile.roads.push({ edge: e.id, points: e.points });
    const m = buildRoads(tile, net, tile.heights);
    const p = m.asphalt.positions;
    // At the junction every road is at deck height; the freeway's far end still comes down.
    for (let i = 0; i < p.length; i += 3)
      if (Math.abs(p[i] - 100) < 0.1) expect(p[i + 1]).toBeCloseTo(20 + ROAD_LIFT, 3);
    // Nothing stands on the ramp's lane as it crosses the freeway's edge.
    const c = m.concrete.positions;
    for (let x = 105; x <= 190; x += 1) {
      const e = net.edge('ramp')!;
      const k = e.points.findIndex((q) => q[0] >= x);
      const [a, b] = [e.points[k - 1], e.points[k]];
      const t = (x - a[0]) / (b[0] - a[0]);
      const [y, z] = [a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
      for (let i = 0; i < c.length; i += 3) {
        const on = Math.hypot(c[i] - x, c[i + 2] - z) < 1.2 && c[i + 1] > y + 0.3 && c[i + 1] < y + 2;
        expect(on, `barrier at ${c[i]}, ${c[i + 2]}`).toBe(false);
      }
    }
    // Both roads still have barriers elsewhere.
    expect(m.concrete.empty).toBe(false);
  });

  test('a road on the ground is brought to the raised road it joins, and back down', () => {
    const net = new RoadNetwork([
      edge(
        'raised',
        [
          [0, 13, 100],
          [200, 13, 100],
        ],
        { graded: true, from: 'j' },
      ),
      edge(
        'slip',
        [
          [0, 10, 100],
          [60, 10, 104],
          [240, 10, 220],
        ],
        { from: 'j' },
      ),
    ]);
    net.solveClearance();
    const e = net.edge('slip')!;
    expect(e.points[0][1]).toBeCloseTo(13);
    expect(net.heightAt('slip', 30, 102, 0)).toBeCloseTo(13, 1);
    expect(e.points.at(-1)![1]).toBe(10);
    expect(e.lifted).toHaveLength(1);
    expect(net.edge('raised')!.lifted).toBeUndefined();
  });

  test('road width counts lanes and a motorway shoulder', () => {
    expect(roadWidth({ lanesForward: 2, lanesBackward: 1, laneWidth: 3.5, roadClass: 'primary' })).toBe(10.5);
    expect(roadWidth({ lanesForward: 3, lanesBackward: 0, laneWidth: 3.6, roadClass: 'motorway' })).toBeCloseTo(12.8);
  });
});

describe('road meshes', () => {
  test('a road sits just above the ground, faces up, and carries lane markings', () => {
    const tile = flatTile();
    tile.roads.push({
      edge: 'r',
      points: [
        [20, 10, 128],
        [200, 10, 128],
      ],
    });
    const net = new RoadNetwork([
      edge('r', [
        [20, 10, 128],
        [200, 10, 128],
      ]),
    ]);
    const m = buildRoads(tile, net, tile.heights);
    for (let i = 1; i < m.asphalt.positions.length; i += 3)
      expect(m.asphalt.positions[i]).toBeCloseTo(10 + ROAD_LIFT, 6);
    for (let i = 1; i < m.asphalt.normals.length; i += 3) expect(m.asphalt.normals[i]).toBeCloseTo(1, 6);
    // Up-facing winding: each triangle's geometric normal points up.
    const p = m.asphalt.positions;
    for (let t = 0; t < m.asphalt.indices.length; t += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => m.asphalt.indices[t + k] * 3);
      const [ux, uz, vx, vz] = [p[b] - p[a], p[b + 2] - p[a + 2], p[c] - p[a], p[c + 2] - p[a + 2]];
      expect(uz * vx - ux * vz).toBeGreaterThan(0);
    }
    // Two-way primary: a double yellow centre line and white edge lines.
    expect(m.yellow.empty).toBe(false);
    expect(m.white.empty).toBe(false);
    expect(m.concrete.empty).toBe(true);
  });

  test('a banked road tilts across, and the ground shaped to it follows', () => {
    const tile = flatTile();
    const pts: [number, number, number][] = [
      [20, 12, 128],
      [200, 12, 128],
    ];
    tile.roads.push({ edge: 'r', points: pts });
    const bank = 0.1; // radians, left edge up
    const net = new RoadNetwork([edge('r', pts, { graded: true, bank: [bank, bank] })]);
    expect(net.bankAt('r', 100, 128)).toBeCloseTo(bank);
    const m = buildRoads(tile, net, tile.heights);
    // Travel is +x, so left of travel is -z: the -z edge is higher by tan(bank) per metre.
    const half = roadWidth(net.edge('r')!) / 2;
    let [hi, lo] = [-Infinity, Infinity];
    for (let i = 0; i < m.asphalt.positions.length; i += 3) {
      const [y, z] = [m.asphalt.positions[i + 1], m.asphalt.positions[i + 2]];
      const expected = 12 + Math.tan(bank) * (128 - z) + ROAD_LIFT;
      expect(y).toBeCloseTo(expected, 4);
      hi = Math.max(hi, y);
      lo = Math.min(lo, y);
    }
    expect(hi - lo).toBeCloseTo(2 * half * Math.tan(bank), 4);
    // Earthworks with the same banking put the ground just under both edges.
    const works = new Earthworks([{ points: pts, halfWidth: half, bank: [bank, bank] }], () => 10);
    for (const lat of [-half, 0, half]) {
      const y = works.heightAt(100, 128 - lat);
      expect(y).toBeCloseTo(12 + Math.tan(bank) * lat - 0.12, 4);
    }
  });

  test('a road climbs over terrain that rises above its centreline', () => {
    const tile = flatTile();
    tile.roads.push({
      edge: 'r',
      points: [
        [20, 5, 128],
        [200, 5, 128],
      ],
    });
    const net = new RoadNetwork([
      edge('r', [
        [20, 5, 128],
        [200, 5, 128],
      ]),
    ]);
    const m = buildRoads(tile, net, tile.heights);
    expect(Math.min(...m.asphalt.positions.filter((_, i) => i % 3 === 1))).toBeCloseTo(10 + ROAD_LIFT, 6);
  });

  test('an at-grade road above the heightfield is draped on it, with no ledge at its edges', () => {
    // A cross-slope (rising 0.1 m per metre to +x) and a centreline 0.5 m above the ground.
    const tile = flatTile();
    const step = TILE_SIZE / (HEIGHT_RES - 1);
    for (let j = 0; j < HEIGHT_RES; j++)
      for (let i = 0; i < HEIGHT_RES; i++) tile.heights[j * HEIGHT_RES + i] = 10 + 0.1 * i * step;
    const pts: [number, number, number][] = [
      [100, 20.5, 20],
      [100, 20.5, 200],
    ];
    tile.roads.push({ edge: 'r', points: pts });
    const m = buildRoads(tile, new RoadNetwork([edge('r', pts)]), tile.heights);
    const p = m.asphalt.positions;
    for (let i = 0; i < p.length; i += 3) expect(p[i + 1]).toBeCloseTo(10 + 0.1 * p[i] + ROAD_LIFT, 4);
  });

  test('a graded road keeps its own heights; only its deck span gets barriers and pillars', () => {
    // Ground at 10 m. The road rises to 18 m: embankment from x = 20 to 80, deck 80-160.
    const tile = flatTile();
    const pts: [number, number, number][] = [
      [20, 10, 100],
      [80, 15, 100],
      [120, 18, 100],
      [160, 15, 100],
      [220, 10, 100],
    ];
    tile.roads.push({ edge: 'g', points: pts });
    const net = new RoadNetwork([edge('g', pts, { graded: true, decks: [[60, 140]] })]);
    const m = buildRoads(tile, net, tile.heights);
    const p = m.asphalt.positions;
    // Not draped: at x = 50 the surface is on the profile (12.5 m), not on the 10 m ground.
    for (let i = 0; i < p.length; i += 3) if (Math.abs(p[i] - 50) < 0.5) expect(p[i + 1]).toBeCloseTo(12.5, 1);
    // Structure only over the deck span (station 60-140 is x = 80-160, padded 1 m).
    const c = m.concrete.positions;
    expect(c.length).toBeGreaterThan(0);
    for (let i = 0; i < c.length; i += 3) expect(c[i] > 78 && c[i] < 162, `concrete at x=${c[i]}`).toBe(true);
    // Embankment-only: no structure at all.
    const plain = buildRoads(tile, new RoadNetwork([edge('g', pts, { graded: true })]), tile.heights);
    expect(plain.concrete.empty).toBe(true);
  });

  test('a deck blends into the draped road at its ends', () => {
    const tile = flatTile();
    const pts: [number, number, number][] = [
      [20, 10, 100],
      [60, 18, 100],
      [180, 18, 100],
      [220, 10, 100],
    ];
    tile.roads.push({ edge: 'deck', points: pts });
    const net = new RoadNetwork([edge('deck', pts, { bridge: true, layer: 1 })]);
    const m = buildRoads(tile, net, tile.heights);
    const p = m.asphalt.positions;
    let atEnd = -Infinity;
    let mid = -Infinity;
    for (let i = 0; i < p.length; i += 3) {
      if (p[i] === 20 || p[i] === 220) atEnd = Math.max(atEnd, p[i + 1]);
      if (Math.abs(p[i] - 120) < 1) mid = Math.max(mid, p[i + 1]);
    }
    expect(atEnd).toBeCloseTo(10 + ROAD_LIFT, 6);
    expect(mid).toBeCloseTo(18 + ROAD_LIFT, 6);
    expect(net.stationAt('deck', 120, 100)).toBeCloseTo(100, 6);
  });

  test('a road that runs on another shares its height, with no step between them', () => {
    const tile = flatTile();
    const pts = (y: number, z: number): [number, number, number][] => [
      [20, y, z],
      [220, y, z],
    ];
    // Two graded carriageways 6 m apart, half a metre different in height, each 14 m wide.
    const net = new RoadNetwork([
      edge('low', pts(10, 100), { graded: true, lanesForward: 2, lanesBackward: 2 }),
      edge('high', pts(10.5, 106), { graded: true, lanesForward: 2, lanesBackward: 2 }),
    ]);
    const overlap = (roadWidth(net.edge('low')!) + roadWidth(net.edge('high')!)) / 2 - 6;
    expect(overlap).toBeGreaterThan(0);
    for (const id of ['low', 'high']) tile.roads.push({ edge: id, points: net.edge(id)!.points });
    const p = buildRoads(tile, net, tile.heights).asphalt.positions;
    // Where both cover the ground, every point is at the higher one's height.
    const [from, to] = [106 - roadWidth(net.edge('high')!) / 2, 100 + roadWidth(net.edge('low')!) / 2];
    let seen = 0;
    for (let i = 0; i < p.length; i += 3)
      if (p[i + 2] > from + 0.01 && p[i + 2] < to - 0.01 && p[i] > 21 && p[i] < 219) {
        expect(p[i + 1]).toBeCloseTo(10.5 + ROAD_LIFT, 3);
        seen++;
      }
    expect(seen).toBeGreaterThan(0);
  });

  test('the ground and the buildings of a tile make way for its roads', () => {
    const tile = flatTile();
    const pts: [number, number, number][] = [
      [20, 8, 100],
      [220, 8, 100],
    ];
    const net = new RoadNetwork([edge('cut', pts, { graded: true })]);
    const half = roadWidth(net.edge('cut')!) / 2;
    const house = (id: string, x: number, z: number, r: number) => ({
      id,
      kind: 'house',
      base: 10,
      height: 5,
      outline: [
        [x - r, z - r],
        [x + r, z - r],
        [x + r, z + r],
        [x - r, z + r],
      ] as [number, number][],
    });
    tile.buildings.push(
      house('clear', 60, 130, 5),
      house('corner', 100, 100 + half + 4.5, 5),
      house('across', 160, 100, 5),
    );
    const fit = fitTile(tile, net);
    expect(tileHeightAt(fit.heights, 0, 0, 100, 100)).toBeLessThan(8);
    expect(tileHeightAt(fit.heights, 0, 0, 100, 140)).toBe(10);
    expect(fit.buildings.map((b) => b.id)).toEqual(['clear', 'corner']);
    expect(fit.buildings[0]).toBe(tile.buildings[0]);
    for (const [, z] of fit.buildings[1].outline) expect(z).toBeGreaterThan(100 + half - 0.2);
    // The data itself is left alone.
    expect(tile.heights[0]).toBe(10);
    expect(tile.buildings).toHaveLength(3);
  });

  /** A street along z through a freeway's 7 m bank, where the map has a tunnel, with a ramp beside it. */
  const underpass = (length = 60) => {
    const [z0, z1] = [128 - length / 2, 128 + length / 2];
    const across = (x0: number, x1: number, y: number, z: number): [number, number, number][] => [
      [x0, y, z],
      [x1, y, z],
    ];
    const street = { layer: 0, roadClass: 'residential' };
    const net = new RoadNetwork([
      edge('south', [[128, 10, 20] as [number, number, number], [128, 10, z0]], { ...street, to: 'S' }),
      edge('tunnel', [[128, 10, z0] as [number, number, number], [128, 10, z1]], {
        ...street,
        tunnel: true,
        layer: -1,
        from: 'S',
        to: 'N',
      }),
      edge('north', [[128, 10, z1] as [number, number, number], [128, 10, 236]], { ...street, from: 'N' }),
      edge('freeway', across(0, 256, 14, 128), { graded: true, roadClass: 'motorway' }),
      edge('ramp', across(0, 256, 10, 108), { roadClass: 'motorway', lanesBackward: 0 }),
    ]);
    net.solveClearance();
    const tile = flatTile();
    tile.heights = tile.heights.map((_, i) => (Math.abs(Math.floor(i / HEIGHT_RES) * 4 - 128) < 14 ? 13.9 : 10));
    for (const e of net.all()) tile.roads.push({ edge: e.id, points: [e.points[0], e.points.at(-1)!] });
    return { net, tile };
  };

  test('a short tunnel under a freeway is an open street, with the roads above it on decks', () => {
    const { net, tile } = underpass();
    const street = net.edge('tunnel')!;
    expect(street.tunnel).toBe(false);
    // Dug down under the freeway, which stays where it was; the ramp goes up over the street.
    expect(net.heightAt('freeway', 128, 128, 0)).toBe(14);
    expect(14 - DECK_THICKNESS - net.heightAt('tunnel', 128, 128, 0)).toBeGreaterThan(4.2);
    expect(net.heightAt('ramp', 128, 108, 0) - net.heightAt('tunnel', 128, 108, 0)).toBeGreaterThan(
      CLEARANCE + DECK_THICKNESS - 0.1,
    );
    expect(onDeck(net.edge('freeway')!.decks, 128)).toBe(true);
    expect(onDeck(net.edge('freeway')!.decks, 40)).toBe(false);
    // Its ends still meet the streets it joins, and the ground is under it all along.
    expect(net.edge('south')!.points.at(-1)![1]).toBeCloseTo(street.points[0][1], 6);
    expect(net.edge('north')!.points[0][1]).toBeCloseTo(street.points.at(-1)![1], 6);
    const fit = fitTile(tile, net);
    for (let z = 100; z <= 156; z += 2)
      expect(tileHeightAt(fit.heights, 0, 0, 128, z)).toBeLessThan(net.heightAt('tunnel', 128, z, 0));
    const zs = buildRoads(fit, net, fit.heights).asphalt.positions.filter((_, i, all) => {
      const k = i - (i % 3);
      return i % 3 === 2 && Math.abs(all[k] - 128) < 4 && all[k + 1] < 11;
    });
    for (let z = 100; z <= 156; z += 8) expect(zs.some((v) => Math.abs(v - z) <= 4)).toBe(true);
    // Solving again changes nothing.
    const before = JSON.stringify([...net.all()]);
    net.solveClearance();
    expect(JSON.stringify([...net.all()])).toBe(before);
  });

  test('a long tunnel stays closed', () => {
    expect(underpass(200).net.edge('tunnel')!.tunnel).toBe(true);
  });

  test('a building the map lists as lower than a person gets one storey, unless the editor added it', () => {
    const outline: [number, number][] = [
      [20, 20],
      [40, 20],
      [40, 40],
      [20, 40],
    ];
    const tile = flatTile();
    tile.buildings = [
      { id: 'w1', outline, height: 0.7, base: 10, kind: 'yes' },
      { id: 'w2', outline, height: 2.6, base: 10, kind: 'yes' },
      { id: 'x:1', outline, height: 0.7, base: 10, kind: 'yes' },
    ];
    expect(fitTile(tile, new RoadNetwork([])).buildings.map((b) => b.height)).toEqual([3, 2.6, 0.7]);
  });

  test('ground that sticks up through the asphalt is lowered, except on the border of the tile', () => {
    const tile = flatTile();
    const asphalt = new MeshBuilder();
    asphalt.quad([0, 10.1, 110], [60, 10.1, 110], [60, 10.1, 100], [0, 10.1, 100]);
    // A ridge between two of the road's samples, and one at the border.
    tile.heights[26 * HEIGHT_RES + 8] = 10.6;
    tile.heights[26 * HEIGHT_RES] = 10.6;
    const heights = clearAsphalt(tile, asphalt);
    expect(tileHeightAt(heights, 0, 0, 32, 104)).toBeLessThan(10.1);
    expect(heights[26 * HEIGHT_RES]).toBe(10.6);
    expect(tileHeightAt(heights, 0, 0, 32, 140)).toBe(10);
    expect(tile.heights[26 * HEIGHT_RES + 8]).toBe(10.6);
    expect(buildTileContent(tile, new RoadNetwork([])).heights).toEqual(tile.heights);
  });

  /** A road along x = 128 on its own heights at 10.3 m (`ROAD_LIFT` on top), over the given ground. */
  const raisedRoad = (ground: (x: number) => number, extra: Edge[] = []) => {
    const pts: [number, number, number][] = [
      [128, 10.3, 0],
      [128, 10.3, 256],
    ];
    const tile = {
      ...flatTile(),
      heights: Array.from({ length: HEIGHT_RES * HEIGHT_RES }, (_, k) => ground((k % HEIGHT_RES) * 4)),
      roads: [{ edge: 'r', points: pts }],
    };
    return buildTileContent(tile, new RoadNetwork([edge('r', pts, { graded: true }), ...extra]));
  };
  const verts = (m: MeshBuilder) =>
    Array.from({ length: m.vertexCount }, (_, i) => m.positions.slice(3 * i, 3 * i + 3) as [number, number, number]);

  test('a road edge above the ground gets a gentle verge down to it, solid for the cars', () => {
    const { verges, colliders } = raisedRoad(() => 10);
    const all = verts(verges);
    // On both sides, from the asphalt's edge out to just under the ground.
    for (const side of [-1, 1]) {
      const mine = all.filter(([x]) => Math.sign(x - 128) === side);
      const top = mine.filter(([x]) => Math.abs(Math.abs(x - 128) - 3.5) < 1e-6);
      const foot = mine.filter((v) => !top.includes(v));
      expect(top.length).toBeGreaterThan(50);
      for (const [, y] of top) expect(y).toBeCloseTo(10.3 + ROAD_LIFT);
      for (const [x, y] of foot) {
        expect(y).toBeLessThan(10);
        expect((10.36 - y) / (Math.abs(x - 128) - 3.5)).toBeLessThan(0.15);
      }
    }
    for (let i = 1; i < verges.normals.length; i += 3) expect(verges.normals[i]).toBeGreaterThan(0.9);
    expect(colliders.some((c) => c.surface === 4 && c.indices.length === verges.indices.length)).toBe(true);
  });

  test('the ditch between a road and a bank beside it is filled level', () => {
    // The ground is 0.3 m under the road, and rises 1 in 2 from 5 m past its right-hand side.
    const { verges } = raisedRoad((x) => 10 + Math.max(0, x - 132) / 2);
    const foot = verts(verges).filter(([x]) => x > 131.6);
    expect(foot.length).toBeGreaterThan(50);
    for (const [, y] of foot) expect(y).toBeGreaterThan(10.36 - 0.1);
  });

  test('no verge where the road meets the ground, on a high bank, or over another road', () => {
    expect(raisedRoad(() => 10.3).verges.empty).toBe(true);
    expect(raisedRoad(() => 6).verges.empty).toBe(true);
    const beside = edge('b', [
      [136, 10, 0],
      [136, 10, 256],
    ]);
    const xs = verts(raisedRoad(() => 10, [beside]).verges).map(([x]) => x);
    expect(Math.max(...xs)).toBeLessThan(128);
  });

  /** The height of the asphalt at (x, z), the highest there; undefined where there is none. */
  const surfaceAt = (m: MeshBuilder, x: number, z: number): number | undefined => {
    let top: number | undefined;
    for (let k = 0; k < m.indices.length; k += 3) {
      const [a, b, c] = [0, 1, 2].map((n) => m.positions.slice(3 * m.indices[k + n], 3 * m.indices[k + n] + 3));
      const den = (b[2] - c[2]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[2] - c[2]);
      if (Math.abs(den) < 1e-9) continue;
      const u = ((b[2] - c[2]) * (x - c[0]) + (c[0] - b[0]) * (z - c[2])) / den;
      const v = ((c[2] - a[2]) * (x - c[0]) + (a[0] - c[0]) * (z - c[2])) / den;
      if (Math.min(u, v, 1 - u - v) < -1e-6) continue;
      top = Math.max(top ?? -Infinity, u * a[1] + v * b[1] + (1 - u - v) * c[1]);
    }
    return top;
  };

  test('a road goes on into the next tile without a gap or a step', () => {
    // Slantwise over the border at x = 256, on ground that rises to the south.
    const net = new RoadNetwork([
      edge('r', [
        [200, 0, 60],
        [320, 0, 180],
      ]),
    ]);
    const [west, east] = [0, 1].map((tx) => {
      const tile = flatTile(tx);
      tile.heights = tile.heights.map((_, k) => 10 + Math.floor(k / HEIGHT_RES) * 0.8);
      return buildRoads(tile, net, tile.heights).asphalt;
    });
    const xs = (m: MeshBuilder) => m.positions.filter((_, i) => i % 3 === 0);
    expect(Math.max(...xs(west))).toBeCloseTo(256);
    expect(Math.min(...xs(east))).toBeCloseTo(256);
    for (let z = 112; z <= 120; z += 0.5) {
      const [a, b] = [surfaceAt(west, 256, z), surfaceAt(east, 256, z)];
      expect(a).toBeCloseTo(10 + z * 0.2 + ROAD_LIFT, 3);
      expect(b).toBeCloseTo(a!, 5);
    }
  });

  test('two roads that go on into each other in a bend leave no gap on its outside', () => {
    const [south, east]: [number, number, number][][] = [
      [
        [100, 10, 40],
        [100, 10, 100],
      ],
      [
        [100, 10, 100],
        [160, 10, 100],
      ],
    ];
    const tile = flatTile();
    const joined = new RoadNetwork([edge('a', south, { to: 'j' }), edge('b', east, { from: 'j' })]);
    const m = buildRoads(tile, joined, tile.heights).asphalt;
    // The outside of the bend, just short of the roads' half width from the junction.
    const out = Math.SQRT1_2 * 3.4;
    expect(surfaceAt(m, 100 - out, 100 + out)).toBeCloseTo(10 + ROAD_LIFT);
    for (let i = 1; i < m.normals.length; i += 3) expect(m.normals[i]).toBeGreaterThan(0.9);
    // Roads that don't meet end square.
    const apart = new RoadNetwork([edge('a', south), edge('b', east)]);
    expect(surfaceAt(buildRoads(tile, apart, tile.heights).asphalt, 100 - out, 100 + out)).toBeUndefined();
  });

  test('elevated roads get decks, barriers and pillars; tunnels are skipped', () => {
    const tile = flatTile();
    tile.roads.push({
      edge: 'deck',
      points: [
        [20, 30, 100],
        [220, 30, 100],
      ],
    });
    tile.roads.push({
      edge: 'tunnel',
      points: [
        [20, 0, 160],
        [220, 0, 160],
      ],
    });
    const net = new RoadNetwork([
      edge(
        'deck',
        [
          [20, 30, 100],
          [220, 30, 100],
        ],
        { bridge: true, layer: 1 },
      ),
      edge(
        'tunnel',
        [
          [20, 0, 160],
          [220, 0, 160],
        ],
        { tunnel: true, layer: -1 },
      ),
    ]);
    const m = buildRoads(tile, net, tile.heights);
    expect(m.concrete.empty).toBe(false);
    const ys = m.concrete.positions.filter((_, i) => i % 3 === 1);
    // Barriers above the deck, pillars down to (below) the ground.
    expect(Math.max(...ys)).toBeGreaterThan(30 + ROAD_LIFT + 0.5);
    expect(Math.min(...ys)).toBeLessThan(10);
    const zs = m.asphalt.positions.filter((_, i) => i % 3 === 2);
    expect(zs.every((z) => z < 130)).toBe(true);
  });
});

describe('buildings', () => {
  test('triangulates a concave footprint into its area', () => {
    // An L shape, clockwise in XZ seen from above (negative signed area).
    const l: [number, number][] = [
      [0, 0],
      [0, 20],
      [10, 20],
      [10, 10],
      [20, 10],
      [20, 0],
    ];
    expect(signedArea2(l)).toBeLessThan(0);
    const tris = triangulate(l);
    expect(tris).toHaveLength(12);
    let area = 0;
    for (let t = 0; t < tris.length; t += 3) {
      const [a, b, c] = [l[tris[t]], l[tris[t + 1]], l[tris[t + 2]]];
      area += Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
    }
    expect(area).toBeCloseTo(300, 6);
  });

  test('extrudes walls and a roof, with a stable material per building', () => {
    const tile = flatTile();
    tile.buildings.push({
      id: 'w1',
      kind: 'house',
      base: 10,
      height: 6,
      outline: [
        [10, 10],
        [20, 10],
        [20, 20],
        [10, 20],
        [10, 10],
      ],
    });
    const b = buildBuildings(tile);
    // The collider has the roof too: on a hillside a car can drive onto it.
    expect(b.solid.indices).toHaveLength(4 * 6 + 2 * 3);
    const mesh = b.byMaterial[materialFor('w1', 'house')];
    expect(mesh.indices).toHaveLength(4 * 6 + 2 * 3);
    const ys = mesh.positions.filter((_, i) => i % 3 === 1);
    expect(Math.max(...ys)).toBe(16);
    expect(Math.min(...ys)).toBeLessThan(10);
    expect(materialFor('w1', 'house')).toBe(materialFor('w1', 'house'));
    // Roof normals face up.
    const roofNormals = mesh.normals.slice(-4 * 3).filter((_, i) => i % 3 === 1);
    expect(roofNormals).toEqual([1, 1, 1, 1]);
  });
});

describe('ground', () => {
  test('heights follow the physics triangles', () => {
    const h = Array.from({ length: HEIGHT_RES * HEIGHT_RES }, () => 0);
    h[1] = 4; // (i 1, j 0)
    const step = TILE_SIZE / (HEIGHT_RES - 1);
    expect(tileHeightAt(h, 0, 0, step, 0)).toBeCloseTo(4);
    expect(tileHeightAt(h, 0, 0, step / 2, step / 2)).toBeCloseTo(2);
    expect(tileHeightAt(h, 0, 0, step * 0.9, step * 0.9)).toBeCloseTo(4 * 0.1);
  });

  test('colour map: steep ground is browner than flat, areas paint over it', () => {
    const tile = flatTile();
    // A steep ramp in the tile's last quarter (x).
    for (let j = 0; j < HEIGHT_RES; j++)
      for (let i = 48; i < HEIGHT_RES; i++) tile.heights[j * HEIGHT_RES + i] = 10 + (i - 48) * 4;
    tile.areas.push({
      id: 'p',
      kind: 'water',
      outline: [
        [0, 0],
        [60, 0],
        [60, 60],
        [0, 60],
      ],
    });
    const c = terrainColours(tile, tile.heights);
    expect(c).toHaveLength(TEXTURE_SIZE * TEXTURE_SIZE * 4);
    const at = (col: number, row: number) =>
      Array.from(c.slice((row * TEXTURE_SIZE + col) * 4, (row * TEXTURE_SIZE + col) * 4 + 3));
    const water = at(2, 2);
    expect(water[2]).toBeGreaterThan(water[0]);
    const steep = at(60, 40);
    const flat = at(30, 40);
    expect(steep[0] - steep[1]).toBeGreaterThanOrEqual(flat[0] - flat[1] - 2);
    expect(valueNoise(3, 4, 10)).toBe(valueNoise(3, 4, 10));
  });

  test('surfaces: land cover sets what the tyres feel, open ground is grass or dirt where steep', () => {
    const tile = flatTile();
    for (let j = 0; j < HEIGHT_RES; j++)
      for (let i = 48; i < HEIGHT_RES; i++) tile.heights[j * HEIGHT_RES + i] = 10 + (i - 48) * 4;
    const square = (id: string, kind: string, x0: number, z0: number) => ({
      id,
      kind: kind as TileData['areas'][number]['kind'],
      outline: [
        [x0, z0],
        [x0 + 60, z0],
        [x0 + 60, z0 + 60],
        [x0, z0 + 60],
      ] as [number, number][],
    });
    tile.areas.push(square('d', 'desert', 0, 0), square('f', 'forest', 0, 100), square('c', 'cropfield', 100, 0));
    const s = terrainSurfaces(tile, tile.heights);
    expect(s).toHaveLength(SURFACE_RES * SURFACE_RES);
    const at = (x: number, z: number) => s[Math.floor(z / 8) * SURFACE_RES + Math.floor(x / 8)];
    expect(at(20, 20)).toBe(6); // sand
    expect(at(20, 120)).toBe(10); // forest floor
    expect(at(120, 20)).toBe(4); // dirt (field)
    expect(at(120, 120)).toBe(5); // open, flat: grass
    expect(at(240, 120)).toBe(4); // open, steep: dirt
    for (const kind of ['park', 'grass', 'water', 'parking', 'plaza', 'forest', 'sports'])
      expect(AREA_SURFACES[kind]).toBeTypeOf('number');
  });
});

describe('tile content', () => {
  test('mesh builder offsets primitives to the tile origin', () => {
    const m = new MeshBuilder();
    m.quad([256, 0, 0], [257, 0, 0], [257, 0, 1], [256, 0, 1]);
    expect(Array.from(m.primitive(0, [256, 0, 0]).positions.slice(0, 3))).toEqual([0, 0, 0]);
  });
});
