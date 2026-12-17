import { describe, expect, test } from 'vite-plus/test';
import {
  CLEARANCE,
  HEIGHT_RES,
  parseCourse,
  splitPieces,
  RoadNetwork,
  stringifyCourse,
  type GraphFile,
  type OverviewIndex,
  type TileData,
  type WorldManifest,
} from '@meridian/world-import/browser';
import { selectLod } from '@meridian/world-render';
import { EditStore } from '../src/edits.ts';
import { CourseStore } from '../src/races.ts';
import { insertIndex, nearestOnPolyline, pointInPolygon, steepestGrade } from '../src/geometry.ts';
import { editedHeights } from '../src/profile.ts';
import { centrelineOf, EditorSession } from '../src/session.ts';
import { EditorCamera, MAX_PITCH } from '../src/camera.ts';
import { editTile } from '../src/edited-tile.ts';
import { at, pickBuilding, rayBuilding, rayGround, raySegment, RoadIndex } from '../src/picking.ts';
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

  test('a short freeway bridge is fixed with one profile across its run', () => {
    const fwy = { roadClass: 'motorway' as const, lanesForward: 3, lanesBackward: 0 };
    const g = {
      schemaVersion: 4,
      junctions: [],
      edges: [
        edge('street', [
          [-100, 0, 0],
          [100, 0, 0],
        ]),
        edge(
          'south',
          [
            [0, 0, -400],
            [0, 0, -20],
          ],
          { ...fwy, from: 'a', to: 'b' },
        ),
        edge(
          'deck',
          [
            [0, 0, -20],
            [0, 0, 20],
          ],
          { ...fwy, from: 'b', to: 'c', bridge: true, layer: 1 },
        ),
        edge(
          'north',
          [
            [0, 0, 20],
            [0, 0, 400],
          ],
          { ...fwy, from: 'c', to: 'd' },
        ),
      ],
    } as unknown as GraphFile;
    const s = new EditorSession(g, new EditStore());
    expect(s.clashes.map((c) => c.upper)).toEqual(['deck']);
    const id = s.fixClash(s.clashes[0]);
    expect(id).toBe('run-1');
    expect(s.run!.map((r) => r.id)).toEqual(['south', 'deck', 'north']);
    expect(s.clashes).toEqual([]);
    expect([...s.edited].sort()).toEqual(['deck', 'north', 'south']);
    // The approaches rise on embankments (graded roads), within the motorway grade.
    const south = s.network.edge('south')!;
    expect(south.graded).toBe(true);
    for (let k = 1; k < south.points.length; k++) {
      const ds = south.stations[k] - south.stations[k - 1];
      if (ds > 0.5) expect(Math.abs(south.points[k][1] - south.points[k - 1][1]) / ds).toBeLessThan(0.061);
    }
    const p = s.profile()!;
    expect(p.length).toBeCloseTo(800, 0);
    // Alone, the deck shows its slice of the run's profile.
    s.select('deck');
    expect(s.profile()!.control.length).toBeGreaterThan(1);
    expect(s.roadsNear(0, 1)).toEqual(['deck', 'street']);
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

describe('camera', () => {
  const cam = () => {
    const c = new EditorCamera();
    [c.width, c.height] = [800, 600];
    c.target = [100, 50, -40];
    c.distance = 500;
    c.pitch = 0.6;
    c.yaw = 0.3;
    return c.update();
  };

  test('the ray through the centre hits the target; projection inverts it', () => {
    const c = cam();
    const r = c.ray(400, 300);
    const p = at(r, 500);
    p.forEach((v, i) => expect(v).toBeCloseTo(c.target[i], 3));
    const s = c.project([120, 60, -20]);
    const back = c.ray(s.x, s.y);
    const t = Math.hypot(120 - c.position[0], 60 - c.position[1], -20 - c.position[2]);
    at(back, t).forEach((v, i) => expect(v).toBeCloseTo([120, 60, -20][i], 2));
  });

  test('zoom eases towards the point under the cursor, keeping it in place', () => {
    const c = cam();
    const towards: [number, number, number] = [200, 50, 0];
    const before = c.project(towards);
    c.zoom(2, towards);
    for (let i = 0; i < 200 && c.step(1 / 60); i++);
    expect(c.distance).toBeCloseTo(250);
    const after = c.project(towards);
    expect(after.x).toBeCloseTo(before.x, 0);
    expect(after.y).toBeCloseTo(before.y, 0);
  });

  test('looking straight down at the whole map; pitch and distance stay in range', () => {
    const c = new EditorCamera();
    [c.width, c.height] = [800, 600];
    c.fit(-1000, -1000, 1000, 1000);
    expect(c.pitch).toBe(MAX_PITCH);
    const corner = c.project([1000, 0, 1000]);
    expect(corner.x).toBeGreaterThan(0);
    expect(corner.x).toBeLessThan(800);
    c.orbit(0, 1e6);
    expect(c.pitch).toBe(MAX_PITCH);
    c.orbit(0, -1e6);
    expect(c.pitch).toBeGreaterThan(0.05);
  });
});

describe('picking', () => {
  const ray = { origin: [0, 100, 0] as [number, number, number], dir: [0.6, -0.8, 0] as [number, number, number] };

  test('the ray meets sloping ground where it should', () => {
    const g = rayGround(ray, (x) => x * 0.1)!;
    // y = 100 - 0.8t, x = 0.6t, ground 0.06t: t = 100 / 0.86.
    expect(g[0]).toBeCloseTo((0.6 * 100) / 0.86, 2);
    expect(rayGround({ origin: [0, 10, 0], dir: [0, 1, 0] }, () => 0)).toBeUndefined();
  });

  test('segments, roads and buildings', () => {
    expect(raySegment(ray, [75, 0, -10], [75, 0, 10]).d).toBeCloseTo(0, 6);
    const net = new RoadNetwork([
      {
        id: 'a',
        roadClass: 'residential',
        lanesForward: 1,
        lanesBackward: 1,
        laneWidth: 3.5,
        bridge: false,
        tunnel: false,
        layer: 0,
        from: 'x',
        to: 'y',
        points: [
          [75, 0, -50],
          [75, 0, 50],
        ],
      },
      {
        id: 'b',
        roadClass: 'residential',
        lanesForward: 1,
        lanesBackward: 1,
        laneWidth: 3.5,
        bridge: false,
        tunnel: false,
        layer: 0,
        from: 'p',
        to: 'q',
        points: [
          [300, 0, -50],
          [300, 0, 50],
        ],
      },
    ]);
    const idx = new RoadIndex(net, ['a', 'b']);
    expect(idx.pick(ray, [75, 0, 0], 1)).toBe('a');
    expect(idx.pick({ origin: [0, 100, 0], dir: [0, -1, 0] }, [0, 0, 0], 1)).toBeUndefined();
    const block = {
      base: 0,
      height: 30,
      outline: [
        [40, -5],
        [50, -5],
        [50, 5],
        [40, 5],
      ] as [number, number][],
    };
    // Hits the wall at x = 40 (t = 66.7, y = 46.7 > 30?) no: misses over the roof; lower block is hit.
    expect(rayBuilding(ray, block)).toBeUndefined();
    expect(rayBuilding(ray, { ...block, height: 60 })).toBeCloseTo(40 / 0.6, 4);
    const tile = { buildings: [{ id: 'w1', kind: 'yes', ...block, height: 60 }] } as unknown as TileData;
    expect(pickBuilding(ray, [tile], () => false)).toBe('w1');
    expect(pickBuilding(ray, [tile], () => true)).toBeUndefined();
  });
});

describe('edited tiles', () => {
  const tile = {
    schemaVersion: 4,
    tx: 0,
    tz: 0,
    heights: Array.from({ length: HEIGHT_RES * HEIGHT_RES }, () => 10),
    roads: [
      {
        edge: 'street',
        points: [
          [-100, 0, 20],
          [300, 0, 20],
        ],
      },
    ],
    footpaths: [],
    buildings: [
      {
        id: 'w1',
        kind: 'house',
        base: 10,
        height: 6,
        outline: [
          [100, 100],
          [110, 100],
          [110, 110],
          [100, 110],
        ],
      },
      {
        id: 'w2',
        kind: 'house',
        base: 10,
        height: 6,
        outline: [
          [200, 200],
          [210, 200],
          [210, 210],
          [200, 210],
        ],
      },
    ],
    areas: [],
  } as unknown as TileData;
  const graph = {
    schemaVersion: 4,
    junctions: [],
    edges: [
      edge('street', [
        [-100, 0, 20],
        [300, 0, 20],
      ]),
    ],
  } as unknown as GraphFile;

  test('removed, cleared and added buildings; painted cover; a reshaped road', () => {
    const s = new EditorSession(graph, new EditStore());
    s.edits.add({ op: 'removeBuilding', id: 'r', target: 'w1' });
    s.edits.add({
      op: 'landcover',
      id: 'c',
      kind: 'cornfield',
      outline: [
        [190, 190],
        [230, 190],
        [230, 230],
        [190, 230],
      ],
    });
    s.edits.add({
      op: 'addBuilding',
      id: 'b',
      kind: 'yes',
      height: 12,
      outline: [
        [50, 50],
        [60, 50],
        [60, 60],
        [50, 60],
      ],
    });
    s.selected = 'street';
    s.insertHandle([100, 20]);
    s.moveHandle(1, [100, 60]);
    const t = editTile(tile, s.edits.preview(), s.edited, s.network);
    expect(t.buildings.map((b) => b.id)).toEqual(['x:b']);
    expect(t.buildings[0].base).toBe(10);
    expect(t.areas.map((a) => a.kind)).toEqual(['cornfield']);
    expect(t.roads).toHaveLength(1);
    // Cut at the tile's edge (x = 0 .. 256) and through the moved handle.
    const xs = t.roads[0].points.map((p) => p[0]);
    expect(Math.min(...xs)).toBeCloseTo(0, 0);
    expect(Math.max(...xs)).toBeCloseTo(256, 0);
    expect(t.roads[0].points.some((p) => Math.abs(p[0] - 100) < 1e-6 && Math.abs(p[2] - 60) < 1e-6)).toBe(true);
    // The original tile is untouched.
    expect(tile.buildings).toHaveLength(2);
  });

  test('raising a handle sets the road height there', () => {
    const s = new EditorSession(graph, new EditStore());
    s.selected = 'street';
    s.insertHandle([100, 20]);
    expect(s.setHandleHeight(0, 5)).toBe(false);
    expect(s.setHandleHeight(1, 7)).toBe(true);
    expect(s.edits.roadEdit('street')!.curve!.profile).toEqual([[200, 7]]);
    const h = s.handles3d();
    expect(h[1][1]).toBeCloseTo(7, 1);
    // Again near the same place replaces the point.
    s.setHandleHeight(1, 9);
    expect(s.edits.roadEdit('street')!.curve!.profile).toEqual([[200, 9]]);
  });
});

describe('world store', () => {
  const manifest = {
    name: 'T',
    bounds: { minX: -1024, minZ: -1024, maxX: 1024, maxZ: 1024 },
    tiles: [-4, -3, -2, -1, 0, 1, 2, 3].flatMap((tz) =>
      [-4, -3, -2, -1, 0, 1, 2, 3].map((tx) => ({ key: `${tx}_${tz}`, tx, tz })),
    ),
  } as unknown as WorldManifest;
  const overview = {
    schemaVersion: 1,
    levels: [
      { level: 1, nodes: [-2, -1, 0, 1].flatMap((z) => [-2, -1, 0, 1].map((x) => `${x}_${z}`)) },
      { level: 2, nodes: ['-1_-1', '-1_0', '0_-1', '0_0'] },
    ],
  } as unknown as OverviewIndex;

  async function store() {
    const asked: string[] = [];
    const pending: (() => void)[] = [];
    const fetch: Fetcher = (path) => {
      if (path === 'manifest.json') return Promise.resolve(manifest);
      if (path === 'graph.json') return Promise.resolve({ schemaVersion: 4, junctions: [], edges: [] });
      if (path === 'overview/index.json') return Promise.resolve(overview);
      asked.push(path);
      return new Promise((resolve) =>
        pending.push(() => resolve({ buildings: [], roads: [], areas: [], heights: [] })),
      );
    };
    const w = await WorldStore.load(fetch);
    const release = async () => {
      for (const p of pending.splice(0)) p();
      await new Promise((r) => setTimeout(r, 0));
    };
    return { w, asked, release };
  }

  test('the walk asks for the top of the pyramid first, then finer pieces near the eye', async () => {
    const { w, asked, release } = await store();
    expect(w.maxLevel).toBe(2);
    expect(
      w
        .roots()
        .map((r) => r.key)
        .sort(),
    ).toEqual(['-1_-1', '-1_0', '0_-1', '0_0']);
    const view = { eye: [10, 40, 10] as [number, number, number], fovY: 0.8, viewportHeight: 800, pixelError: 40 };
    const want = () => selectLod(w.roots(), w, view).want;
    for (const p of want()) w.request(p.level, p.key);
    expect(asked.every((a) => a.startsWith('overview/2/'))).toBe(true);
    await release();
    for (let i = 0; i < 3; i++) {
      for (const p of want()) w.request(p.level, p.key);
      await release();
    }
    expect(asked).toContain('tiles/0_0.json');
    expect(w.loaded(0, '0_0')).toBe(true);
    // Each piece asked for once.
    expect(new Set(asked).size).toBe(asked.length);
    const near = selectLod(w.roots(), w, view).draw;
    expect(near.some((p) => p.level === 0 && p.key === '0_0')).toBe(true);
  });
});

describe('frustum', () => {
  test('boxes in front are visible, boxes behind are not', () => {
    const c = new EditorCamera();
    [c.width, c.height] = [800, 600];
    c.target = [0, 0, 0];
    c.distance = 100;
    c.pitch = 0.5;
    c.yaw = 0;
    c.update();
    expect(c.boxVisible([-5, -5, -5], [5, 5, 5])).toBe(true);
    const back: [number, number, number] = [c.position[0] * 3, 0, c.position[2] * 3];
    expect(c.boxVisible([back[0] - 5, -5, back[2] - 5], [back[0] + 5, 5, back[2] + 5])).toBe(false);
    expect(c.boxVisible([5000, -5, -5], [5010, 5, 5])).toBe(false);
  });
});

describe('race courses', () => {
  // A road along x (drawn westwards, to show gates follow the way driven, not the drawing).
  const roadAt = (_x: number, z: number) =>
    Math.abs(z) < 10 ? { dir: [-1, 0] as [number, number], width: 8 } : undefined;

  test('gates line up with the road, the way driven; start faces the first gate', () => {
    const s = new CourseStore('w', [], roadAt);
    const c = s.create('Harbour Run');
    expect(c.id).toBe('harbour-run');
    s.setStart([0, 0]);
    s.addGate([100, 2]);
    s.addGate([200, 0]);
    const course = s.checked();
    expect(course.start.at).toEqual([0, 0]);
    // Heading pi/2 is +x: towards the gates.
    expect(course.start.yaw).toBeCloseTo(Math.PI / 2, 3);
    expect(course.gates.map((g) => g.heading)).toEqual([1.5708, 1.5708]);
    expect(course.gates[0].width).toBe(14);
    // Off the road: towards the next stop, default width.
    s.selected = 0;
    s.addGate([150, 60]);
    expect(s.course!.gates.map((g) => g.at)).toEqual([
      [100, 2],
      [150, 60],
      [200, 0],
    ]);
    expect(s.course!.gates[1].width).toBe(24);
    expect(s.selected).toBe(1);
  });

  test('move, turn, widen, delete, undo; pick finds the nearest stop', () => {
    const s = new CourseStore('w', [], roadAt);
    s.create('Loop');
    s.setStart([0, 0]);
    s.addGate([100, 0]);
    s.addGate([200, 0]);
    s.addGate([300, 0]);
    s.move(1, [210, 3]);
    expect(s.course!.gates[1].at).toEqual([210, 3]);
    s.turn(1, Math.PI);
    expect(s.course!.gates[1].heading).toBeCloseTo(-Math.PI / 2, 3);
    s.widen(1, -20);
    expect(s.course!.gates[1].width).toBe(4);
    s.deleteGate(2);
    expect(s.course!.gates).toHaveLength(2);
    s.undo();
    expect(s.course!.gates).toHaveLength(3);
    s.redo();
    expect(s.course!.gates).toHaveLength(2);
    expect(s.pick(1, 1, 5)).toBe(-1);
    expect(s.pick(208, 2, 5)).toBe(1);
    expect(s.pick(500, 0, 5)).toBeUndefined();
    s.setInfo({ kind: 'circuit', laps: 3 });
    expect(() => s.checked()).toThrow(/at least 3 gates/);
    s.undo();
    expect(s.checked().kind).toBe('sprint');
  });

  test('saved courses round-trip in the content layout and stay in the list', () => {
    const s = new CourseStore('w', [], roadAt);
    s.create('Sprint');
    s.setStart([0, 0]);
    s.addGate([50, 0]);
    expect(s.dirty).toBe(true);
    const text = stringifyCourse(s.checked());
    expect(text).toContain('"at": [50, 0]');
    expect(parseCourse(JSON.parse(text))).toEqual(s.checked());
    s.saved();
    expect(s.dirty).toBe(false);
    expect(s.courses.map((c) => c.id)).toEqual(['sprint']);
    s.open('sprint');
    expect(s.course).toEqual(s.courses[0]);
    expect(s.course).not.toBe(s.courses[0]);
  });
  test('gate kinds bring what they need; the countdown comes and goes', () => {
    const s = new CourseStore('w', [], roadAt);
    s.create('Kinds');
    s.setStart([0, 0]);
    s.addGate([100, 0]);
    s.addGate([200, 0]);
    s.setKind(0, 'bonus');
    expect(s.course!.gates[0]).toMatchObject({ kind: 'bonus', bonus: 5, width: 14 });
    s.setGate(0, { bonus: 7.5 });
    s.setKind(0, 'slalom');
    expect(s.course!.gates[0]).toMatchObject({ kind: 'slalom', side: 'left', width: 6 });
    expect(s.course!.gates[0].bonus).toBeUndefined();
    s.setGate(0, { side: 'right' });
    s.setKind(0, 'checkpoint');
    expect(s.course!.gates[0]).toEqual({ at: [100, 0], heading: 1.5708, width: 14 });
    s.setInfo({ countdown: 45 });
    expect(s.checked().countdown).toBe(45);
    s.setInfo({ countdown: undefined });
    expect('countdown' in s.course!).toBe(false);
    s.setInfo({ traffic: 'light' });
    expect(s.checked().traffic).toBe('light');
    s.setInfo({ traffic: undefined });
    expect('traffic' in s.course!).toBe(false);
    s.setKind(1, 'sector');
    expect(() => s.checked()).toThrow(/finish gate/);
  });

  test('a route picked road by road (the shortest way between picks), then gates along it', () => {
    const edge = (id: string, from: string, to: string, x0: number, x1: number, z0 = 0, z1 = 0) => ({
      id,
      roadClass: 'residential',
      lanesForward: 1,
      lanesBackward: 1,
      laneWidth: 3.5,
      bridge: false,
      tunnel: false,
      layer: 0,
      from,
      to,
      points: [
        [x0, 0, z0],
        [x1, 0, z1],
      ] as [number, number, number][],
    });
    const network = new RoadNetwork([
      edge('a', 'A', 'B', 0, 300),
      edge('b', 'B', 'C', 300, 600),
      edge('c', 'C', 'D', 600, 900),
      edge('side', 'B', 'S', 300, 300, 0, 200),
    ]);
    const s = new CourseStore('w', [], roadAt, () => network);
    s.create('Route');
    expect(s.addToRoute('a')).toBe(true);
    // Not joined to a's end: the shortest way (b) comes with it.
    expect(s.addToRoute('c')).toBe(true);
    expect(s.course!.route).toEqual(['a', 'b', 'c']);
    expect(s.routePath()!.length).toBeCloseTo(900, 3);
    s.undoRouteStep();
    expect(s.course!.route).toEqual(['a', 'b']);
    s.addToRoute('c');
    expect(s.autoGates({ every: 400 })).toBe(true);
    const c = s.checked();
    expect(c.kind).toBe('sprint');
    expect(c.gates.length).toBeGreaterThanOrEqual(3);
    expect(c.gates[c.gates.length - 1].at[0]).toBeGreaterThan(880);
    s.undo();
    expect(s.course!.gates).toEqual([]);
    s.clearRoute();
    expect(s.course!.route).toBeUndefined();
  });

  test('routes over a road cut in two follow its pieces, in the list and the open course', () => {
    const edge = (id: string, from: string, to: string, x0: number, x1: number) => ({
      id,
      roadClass: 'residential',
      lanesForward: 1,
      lanesBackward: 1,
      laneWidth: 3.5,
      bridge: false,
      tunnel: false,
      layer: 0,
      from,
      to,
      points: [
        [x0, 0, 0],
        [x1, 0, 0],
      ] as [number, number, number][],
    });
    // b (B -> C) was split at x = 450 by edit s1.
    const network = new RoadNetwork([
      edge('a', 'A', 'B', 0, 300),
      edge('x:s1:a', 'B', 'x:s1', 300, 450),
      edge('x:s1:b', 'x:s1', 'C', 450, 600),
      edge('c', 'C', 'D', 600, 900),
    ]);
    const course = (id: string, route: string[], at: [number, number]) =>
      parseCourse({
        schemaVersion: 2,
        id,
        name: id,
        world: 'w',
        kind: 'sprint',
        laps: 1,
        start: { at, yaw: 0 },
        gates: [{ at: [800, 0], heading: 1.57, width: 12 }],
        route,
      });
    const s = new CourseStore(
      'w',
      [
        course('east', ['a', 'b', 'c'], [5, 0]),
        course('west', ['c', 'b', 'a'], [895, 0]),
        course('other', ['a'], [5, 0]),
      ],
      roadAt,
      () => network,
    );
    s.open('west');
    const changed = s.remapRoutes(splitPieces([{ op: 'splitRoad', id: 's1', target: 'b', at: [450, 0] }]));
    expect(changed.map((c) => c.id)).toEqual(['east', 'west']);
    expect(s.courses.find((c) => c.id === 'east')!.route).toEqual(['a', 'x:s1:a', 'x:s1:b', 'c']);
    expect(s.courses.find((c) => c.id === 'west')!.route).toEqual(['c', 'x:s1:b', 'x:s1:a', 'a']);
    expect(s.course!.route).toEqual(['c', 'x:s1:b', 'x:s1:a', 'a']);
    expect(s.routePath()!.length).toBeCloseTo(900, 3);
    // Nothing more to follow the second time.
    expect(s.remapRoutes(splitPieces([{ op: 'splitRoad', id: 's1', target: 'b', at: [450, 0] }]))).toEqual([]);
  });
});
