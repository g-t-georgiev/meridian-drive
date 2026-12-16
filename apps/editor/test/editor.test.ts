import { describe, expect, test } from 'vite-plus/test';
import { CLEARANCE, type GraphFile, type OverviewIndex, type WorldManifest } from '@meridian/world-import/browser';
import { EditStore } from '../src/edits.ts';
import { insertIndex, nearestOnPolyline, pointInPolygon, steepestGrade } from '../src/geometry.ts';
import { editedHeights } from '../src/profile.ts';
import { centrelineOf, EditorSession } from '../src/session.ts';
import { MapView } from '../src/view.ts';
import { WorldStore, type Fetcher } from '../src/world-store.ts';

type P3 = [number, number, number];
type Edge = GraphFile['edges'][number];

function edge(id: string, points: P3[], extra: Partial<Edge> = {}): Edge {
  return {
    id,
    wayId: 1,
    from: `${id}:a`,
    to: `${id}:b`,
    roadClass: 'residential',
    lanesForward: 1,
    lanesBackward: 1,
    laneWidth: 3.5,
    oneway: false,
    bridge: false,
    tunnel: false,
    layer: 0,
    surface: 'asphalt',
    length: 0,
    points,
    ...extra,
  } as unknown as Edge;
}

describe('map view', () => {
  test('screen and world round-trip; zoom keeps the point under the cursor', () => {
    const v = new MapView();
    [v.width, v.height, v.cx, v.cz, v.mpp] = [800, 600, 100, -50, 2];
    expect(v.toWorld(...v.toScreen(130, 20))).toEqual([130, 20]);
    const before = v.toWorld(200, 150);
    v.zoomAt(200, 150, 4);
    expect(v.mpp).toBe(0.5);
    const after = v.toWorld(200, 150);
    expect(after[0]).toBeCloseTo(before[0]);
    expect(after[1]).toBeCloseTo(before[1]);
  });

  test('fit frames a rectangle', () => {
    const v = new MapView();
    v.fit({ minX: -1000, minZ: -500, maxX: 1000, maxZ: 500 }, 0);
    expect(v.mpp).toBe(2.5);
    const b = v.bounds();
    expect(b.minX).toBeCloseTo(-1000);
    expect(b.maxX).toBeCloseTo(1000);
  });
});

describe('edit store', () => {
  test('edits undo and redo, ids are unique, the overlay round-trips', () => {
    const s = new EditStore();
    s.add({ op: 'removeBuilding', id: s.nextId('remove'), target: 'w1' });
    s.add({ op: 'removeBuilding', id: s.nextId('remove'), target: 'w2' });
    expect(s.list.map((e) => e.id)).toEqual(['remove-1', 'remove-2']);
    expect([...s.preview().removedBuildings]).toEqual(['w1', 'w2']);
    s.undo();
    expect(s.list).toHaveLength(1);
    s.redo();
    expect(s.list).toHaveLength(2);
    s.remove('remove-1');
    expect(s.nextId('remove')).toBe('remove-1');
    expect(new EditStore(s.toOverlay()).list).toEqual(s.list);
    expect(s.dirty).toBe(true);
  });

  test('a road keeps one edit for its curve', () => {
    const s = new EditStore();
    s.setRoadCurve('w5:0', {
      plan: [
        [0, 0],
        [10, 0],
        [20, 0],
      ],
    });
    s.setRoadCurve('w5:0', {
      plan: [
        [0, 0],
        [10, 5],
        [20, 0],
      ],
      profile: [[10, 3]],
    });
    expect(s.list).toHaveLength(1);
    const c = s.preview().curves.get('w5:0')!;
    expect(c.handles).toEqual([
      [0, 0],
      [10, 5],
      [20, 0],
    ]);
    // Sampled at ≤ 2 m and through the handles.
    expect(c.points.length).toBeGreaterThan(10);
    expect(c.points.some(([x, z]) => Math.hypot(x - 10, z - 5) < 1e-6)).toBe(true);
  });
});

describe('geometry', () => {
  test('hit-testing', () => {
    expect(
      nearestOnPolyline(
        [5, 2],
        [
          [0, 0],
          [10, 0],
          [10, 10],
        ],
      ),
    ).toEqual({ d: 2, i: 0, t: 0.5 });
    expect(
      pointInPolygon(
        [1, 1],
        [
          [0, 0],
          [2, 0],
          [2, 2],
          [0, 2],
        ],
      ),
    ).toBe(true);
    expect(
      pointInPolygon(
        [3, 1],
        [
          [0, 0],
          [2, 0],
          [2, 2],
          [0, 2],
        ],
      ),
    ).toBe(false);
    expect(
      steepestGrade([
        [0, 0],
        [10, 1],
        [20, 3],
      ]),
    ).toBeCloseTo(0.2);
  });

  test('a new handle goes in order along the road', () => {
    const handles: [number, number][] = [
      [0, 0],
      [50, 0],
      [100, 0],
    ];
    const curve = centrelineOf(handles);
    expect(insertIndex([20, 1], handles, curve)).toBe(1);
    expect(insertIndex([80, -1], handles, curve)).toBe(2);
  });
});

describe('editor session', () => {
  // A bridge crossing a street with only 3 m of room; the steep approaches leave the
  // clearance solver unable to fix it within the residential grade limit.
  const graph = {
    schemaVersion: 4,
    junctions: [],
    edges: [
      edge('street', [
        [-100, 0, 0],
        [100, 0, 0],
      ]),
      edge(
        'bridge',
        [
          [0, 3, -12],
          [0, 3, 12],
        ],
        { bridge: true, layer: 1 },
      ),
    ],
  } as unknown as GraphFile;

  test('reports clearance clashes, and a raised profile clears them', () => {
    const s = new EditorSession(graph, new EditStore());
    expect(s.clashes.map((c) => [c.upper, c.lower])).toEqual([['bridge', 'street']]);
    s.selected = 'bridge';
    const p = s.profile()!;
    expect(p.length).toBeCloseTo(24);
    expect(p.needs).toHaveLength(1);
    expect(p.needs[0].y).toBeGreaterThan(3);
    // Raise the middle of the bridge well above the street.
    s.setProfile([[12, CLEARANCE + 2]]);
    expect(s.clashes).toEqual([]);
    expect(s.edits.list).toHaveLength(1);
    s.edits.undo();
    expect(s.clashes).toHaveLength(1);
  });

  test('handles: ends stay on their junctions; insert, move and delete in between', () => {
    const s = new EditorSession(graph, new EditStore());
    s.selected = 'street';
    expect(s.handles()).toEqual([
      [-100, 0],
      [100, 0],
    ]);
    expect(s.moveHandle(0, [-90, 5])).toBe(false);
    expect(s.insertHandle([0, 0])).toBe(1);
    expect(s.moveHandle(1, [0, 20])).toBe(true);
    expect(s.handles()).toEqual([
      [-100, 0],
      [0, 20],
      [100, 0],
    ]);
    expect(s.centreline().some(([x, z]) => x === 0 && z === 20)).toBe(true);
    expect(s.deleteHandle(1)).toBe(true);
    expect(s.handles()).toEqual([
      [-100, 0],
      [100, 0],
    ]);
    // Still one edit for the road.
    expect(s.edits.list).toHaveLength(1);
  });
});

test('edited heights pass through the control points and keep the road ends', () => {
  const data = {
    roadClass: 'residential',
    length: 100,
    built: [
      [0, 10],
      [100, 20],
    ] as [number, number][],
    control: [[50, 30]] as [number, number][],
    needs: [],
  };
  const [a, m, b] = editedHeights(data, [0, 50, 100]);
  expect([a, m, b]).toEqual([10, 30, 20]);
});

describe('world store', () => {
  const manifest = {
    name: 'T',
    bounds: { minX: -1024, minZ: -1024, maxX: 1024, maxZ: 1024 },
    tiles: [-4, -3, -2, -1, 0, 1, 2, 3].flatMap((tz) =>
      [-4, -3, -2, -1, 0, 1, 2, 3].map((tx) => ({ key: `${tx}_${tz}`, tx, tz })),
    ),
  } as unknown as WorldManifest;
  const overview: OverviewIndex = {
    schemaVersion: 1,
    coverClasses: [],
    levels: [
      {
        level: 1,
        nodes: [
          '-2_-2',
          '-2_-1',
          '-2_0',
          '-2_1',
          '-1_-2',
          '-1_-1',
          '-1_0',
          '-1_1',
          '0_-2',
          '0_-1',
          '0_0',
          '0_1',
          '1_-2',
          '1_-1',
          '1_0',
          '1_1',
        ],
      },
      { level: 2, nodes: ['-1_-1', '-1_0', '0_-1', '0_0'] },
    ],
  } as unknown as OverviewIndex;

  function store(): Promise<{ w: WorldStore; asked: string[]; release: () => Promise<void> }> {
    const asked: string[] = [];
    const pending: (() => void)[] = [];
    const fetch: Fetcher = (path) => {
      if (path === 'manifest.json') return Promise.resolve(manifest);
      if (path === 'graph.json') return Promise.resolve({ schemaVersion: 4, junctions: [], edges: [] });
      if (path === 'overview/index.json') return Promise.resolve(overview);
      asked.push(path);
      return new Promise((resolve) => pending.push(() => resolve({ path, buildings: [], roads: [], areas: [] })));
    };
    return WorldStore.load(fetch).then((w) => ({
      w,
      asked,
      release: async () => {
        for (const p of pending.splice(0)) p();
        await new Promise((r) => setTimeout(r, 0));
      },
    }));
  }

  test('zoomed out it asks only for the whole-map level, and only what is in view', async () => {
    const { w, asked } = await store();
    expect(w.maxLevel).toBe(2);
    expect(w.levelFor(50)).toBe(2);
    w.piecesFor({ minX: -2000, minZ: -2000, maxX: 2000, maxZ: 2000 }, 50);
    expect(asked.sort()).toEqual([
      'overview/2/-1_-1.json',
      'overview/2/-1_0.json',
      'overview/2/0_-1.json',
      'overview/2/0_0.json',
    ]);
  });

  test('zoomed in, coarser pieces stand in until the full tiles arrive', async () => {
    const { w, asked, release } = await store();
    w.piecesFor({ minX: 0, minZ: 0, maxX: 100, maxZ: 100 }, 20);
    await release();
    expect(w.piecesFor({ minX: 0, minZ: 0, maxX: 100, maxZ: 100 }, 0.5).map((p) => `${p.level}/${p.key}`)).toEqual([
      '2/0_0',
    ]);
    expect(asked).toContain('tiles/0_0.json');
    await release();
    expect(w.piecesFor({ minX: 0, minZ: 0, maxX: 100, maxZ: 100 }, 0.5).map((p) => `${p.level}/${p.key}`)).toEqual([
      '0/0_0',
    ]);
    // Asked once each.
    expect(new Set(asked).size).toBe(asked.length);
  });
});
