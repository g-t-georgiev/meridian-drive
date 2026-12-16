import { loadGltf } from '@meridian/render';
import { COVER_CLASSES, COVER_RES, GRID_RES, type OverviewNode } from '@meridian/world-import/browser';
import { describe, expect, test } from 'vite-plus/test';
import {
  children,
  nodeHeightAt,
  overviewGlb,
  projectedCell,
  selectLod,
  type LodPiece,
  type LodSource,
} from '../src/index.ts';

/** A world of 8 x 8 tiles (-4..3) with levels 1 and 2 above it. */
function world(loadedLevels: number[], except: string[] = []): LodSource & { roots: LodPiece[] } {
  const has = (level: number, key: string) => {
    const [x, z] = key.split('_').map(Number);
    const n = 8 / 2 ** level;
    return x >= -n / 2 && x < n / 2 && z >= -n / 2 && z < n / 2;
  };
  const roots = ['-1_-1', '0_-1', '-1_0', '0_0'].map((key) => {
    const [x, z] = key.split('_').map(Number);
    return { level: 2, x, z, key };
  });
  return {
    maxLevel: 2,
    has,
    loaded: (level, key) => loadedLevels.includes(level) && !except.includes(`${level}/${key}`),
    roots,
  };
}
const view = (eye: [number, number, number]) => ({ eye, fovY: Math.PI / 4, viewportHeight: 800, pixelError: 40 });

describe('level of detail', () => {
  test('far away the top level is enough', () => {
    const w = world([0, 1, 2]);
    const s = selectLod(w.roots, w, view([0, 20000, 0]));
    expect(s.draw.map((p) => p.level)).toEqual([2, 2, 2, 2]);
    expect(s.want).toEqual([]);
  });

  test('close to the ground the tiles under the eye are full tiles, the rest coarser', () => {
    const w = world([0, 1, 2]);
    const s = selectLod(w.roots, w, view([10, 30, 10]));
    const levels = new Map(s.draw.map((p) => [`${p.level}/${p.key}`, p]));
    expect(levels.has('0/0_0')).toBe(true);
    expect(s.draw.some((p) => p.level === 1)).toBe(true);
    // Coarse first, and the pieces don't overlap: their areas add up to the world's.
    expect(s.draw.map((p) => p.level)).toEqual(s.draw.map((p) => p.level).sort((a, b) => b - a));
    const area = s.draw.reduce((sum, p) => sum + 4 ** p.level, 0);
    expect(area).toBe(64);
  });

  test('a piece still loading is covered by its parent, and asked for', () => {
    const w = world([1, 2], []);
    const s = selectLod(w.roots, w, view([10, 30, 10]));
    expect(s.draw.some((p) => p.level === 1 && p.key === '0_0')).toBe(true);
    expect(s.want.some((p) => p.level === 0 && p.key === '0_0')).toBe(true);
    const area = s.draw.reduce((sum, p) => sum + 4 ** p.level, 0);
    expect(area).toBe(64);
  });

  test('nothing loaded: nothing drawn, the roots are wanted', () => {
    const w = world([]);
    const s = selectLod(w.roots, w, view([0, 20000, 0]));
    expect(s.draw).toEqual([]);
    expect(s.want.map((p) => p.key)).toEqual(['-1_-1', '0_-1', '-1_0', '0_0']);
  });

  test('projected cell size and children', () => {
    // A 16 m level-1 cell, 1000 m away, 800 px tall view at 45°: about 15 px.
    expect(projectedCell(1, 1000, { fovY: Math.PI / 4, viewportHeight: 800 })).toBeCloseTo(15.45, 1);
    expect(children({ level: 1, x: -1, z: 0, key: '-1_0' }).map((c) => c.key)).toEqual([
      '-2_0',
      '-1_0',
      '-2_1',
      '-1_1',
    ]);
  });
});

describe('far meshes', () => {
  const node: OverviewNode = {
    schemaVersion: 1,
    level: 1,
    nx: 0,
    nz: 0,
    origin: [0, 0],
    size: 512,
    heights: Array.from({ length: GRID_RES * GRID_RES }, (_, i) => (i % GRID_RES < 16 ? 100 + (i % GRID_RES) : null)),
    cover: btoa(String.fromCharCode(...new Uint8Array(COVER_RES * COVER_RES).fill(COVER_CLASSES.indexOf('park')))),
    roads: [
      {
        edge: 'w1:0',
        roadClass: 'primary',
        points: [
          [10, 10],
          [200, 10],
        ],
      },
    ],
    buildings: [
      {
        id: 'w2',
        height: 20,
        outline: [
          [50, 50],
          [90, 50],
          [90, 90],
          [50, 90],
          [50, 50],
        ],
      },
    ],
  };

  test('heights interpolate and skip the missing corners', () => {
    expect(nodeHeightAt(node, 0, 0)).toBe(100);
    expect(nodeHeightAt(node, 24, 0)).toBeCloseTo(101.5);
    // Past the known columns: the nearest known height.
    expect(nodeHeightAt(node, 400, 0)).toBeCloseTo(115);
  });

  test('a node becomes ground, road and building primitives at its world place', async () => {
    const asset = await loadGltf(overviewGlb(node)!);
    const prims = asset.meshes[0].primitives;
    expect(prims.length).toBe(3);
    expect(asset.nodes[0].translation).toEqual([0, 0, 0]);
    // The ground leaves out the half of the grid with no heights.
    expect(prims[0].indices.length).toBe(16 * 32 * 6);
    expect(asset.images.length).toBe(1);
  });
});

describe('culling', () => {
  test('pieces the view rejects are skipped, and their children never asked for', () => {
    const src = { maxLevel: 1, has: () => true, loaded: () => true };
    const roots = [
      { level: 1, x: 0, z: 0, key: '0_0' },
      { level: 1, x: 5, z: 5, key: '5_5' },
    ];
    const view = {
      eye: [10, 30, 10] as [number, number, number],
      fovY: 0.8,
      viewportHeight: 800,
      visible: (p: { x: number }) => p.x < 5,
    };
    const { draw } = selectLod(roots, src, view);
    expect(draw.length).toBeGreaterThan(0);
    expect(draw.every((p) => p.x < 5)).toBe(true);
  });
});
