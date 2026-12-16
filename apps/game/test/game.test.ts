import { describe, expect, test } from 'vite-plus/test';
import { ChaseCamera } from '../src/chase-camera.ts';
import { DriverControls, type InputSource } from '../src/input.ts';
import { headingOf } from '../src/systems.ts';
import { buildTileContent, COARSE_STEP, lodHeights, terrainPrimitive } from '@meridian/world-render';
import { HEIGHT_RES, nearestOnRoads, SyntheticWorld, TILE_SIZE } from '../src/world-source.ts';

class FakeInput implements InputSource {
  keys = new Set<string>();
  pads: (Gamepad | null)[] = [];
  isDown(code: string): boolean {
    return this.keys.has(code);
  }
  gamepads(): readonly (Gamepad | null)[] {
    return this.pads;
  }
}

const pad = (axes: number[], values: Record<number, number>, pressed: number[] = []): Gamepad =>
  ({
    connected: true,
    mapping: 'standard',
    axes,
    buttons: Array.from({ length: 16 }, (_, i) => ({
      value: values[i] ?? 0,
      pressed: pressed.includes(i),
      touched: false,
    })),
  }) as unknown as Gamepad;

describe('driver controls', () => {
  const dt = 1 / 120;

  test('keyboard throttle and steering ramp in and steering recentres', () => {
    const src = new FakeInput();
    const c = new DriverControls(src);
    src.keys.add('KeyW').add('KeyA');
    const first = { ...c.sample(dt) };
    expect(first.throttle).toBeGreaterThan(0);
    expect(first.throttle).toBeLessThan(0.1);
    for (let i = 0; i < 120; i++) c.sample(dt);
    const held = { ...c.sample(dt) };
    expect(held.throttle).toBe(1);
    expect(held.steer).toBe(1); // left is positive
    src.keys.clear();
    for (let i = 0; i < 60; i++) c.sample(dt);
    expect(c.sample(dt).steer).toBe(0);
  });

  test('a shift is one tick per press', () => {
    const src = new FakeInput();
    const c = new DriverControls(src);
    src.keys.add('KeyE');
    const shifts = Array.from({ length: 10 }, () => c.sample(dt).shift);
    expect(shifts).toEqual([1, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    src.keys.clear();
    c.sample(dt);
    src.keys.add('KeyQ');
    expect(c.sample(dt).shift).toBe(-1);
  });

  test('gamepad triggers and stick pass straight through, with a dead zone', () => {
    const src = new FakeInput();
    const c = new DriverControls(src);
    src.pads = [pad([0.05, 0], { 7: 0.6, 6: 0.2 })];
    let s = c.sample(dt);
    expect(s.throttle).toBeCloseTo(0.6);
    expect(s.brake).toBeCloseTo(0.2);
    expect(s.steer).toBe(0);
    src.pads = [pad([1, 0], {}, [0])];
    s = c.sample(dt);
    expect(s.steer).toBeCloseTo(-1); // stick right steers right (negative)
    expect(s.handbrake).toBe(1);
  });
});

describe('terrain meshes', () => {
  const heights = Array.from(
    { length: HEIGHT_RES * HEIGHT_RES },
    (_, k) => (k % HEIGHT_RES) * 0.5 + Math.floor(k / HEIGHT_RES),
  );

  test('coarse tiles keep every 4th sample, borders included', () => {
    const { heights: h, res } = lodHeights(heights, true);
    expect(res).toBe(17);
    expect(h[0]).toBe(heights[0]);
    expect(h[16]).toBe(heights[64]);
    expect(h[16 * 17 + 16]).toBe(heights[64 * 65 + 64]);
    expect(h[17 + 1]).toBe(heights[COARSE_STEP * 65 + COARSE_STEP]);
  });

  test('the mesh spans the tile, faces up and splits cells like the physics heightfield', () => {
    const { heights: h, res } = lodHeights(heights, false);
    const prim = terrainPrimitive(h, res);
    expect(prim.positions.length).toBe(65 * 65 * 3);
    const last = (65 * 65 - 1) * 3;
    expect([prim.positions[last], prim.positions[last + 2]]).toEqual([TILE_SIZE, TILE_SIZE]);
    // Cell 0: triangles (a, c, b) and (b, c, d) with a = 0, b = 1, c = 65, d = 66.
    expect(Array.from(prim.indices.slice(0, 6))).toEqual([0, 65, 1, 1, 65, 66]);
    // Every triangle faces up (+Y).
    const p = prim.positions;
    for (let t = 0; t < prim.indices.length; t += 3) {
      const [a, b, c] = [prim.indices[t] * 3, prim.indices[t + 1] * 3, prim.indices[t + 2] * 3];
      const u = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]];
      const v = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
      expect(u[2] * v[0] - u[0] * v[2]).toBeGreaterThan(0);
    }
  });
});

describe('synthetic world', () => {
  test('tiles share their border samples', async () => {
    const w = new SyntheticWorld();
    const [a, b] = await Promise.all([w.tile(0, 0), w.tile(1, 0)]);
    for (let j = 0; j < HEIGHT_RES; j++)
      expect(a!.heights[j * HEIGHT_RES + 64]).toBeCloseTo(b!.heights[j * HEIGHT_RES], 9);
    expect(await w.tile(40, 0)).toBeNull();
  });

  test('the road is flat across and the spawn is on it', () => {
    expect(SyntheticWorld.height(-3, 100) - SyntheticWorld.height(3, 100)).toBeCloseTo(0, 1);
    expect(new SyntheticWorld().spawn().position).toEqual([0, 0, 0]);
  });
});

describe('camera', () => {
  test('heading of a yaw rotation', () => {
    for (const yaw of [0, 0.5, -2, 3]) {
      expect(headingOf([0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)])).toBeCloseTo(yaw);
    }
  });

  test('the chase camera sits behind the car and above the ground', () => {
    const cam = new ChaseCamera();
    cam.ground = () => 100;
    cam.follow([10, 0, 20], 0, 0, 1 / 60, 16 / 9);
    expect(cam.position[2]).toBeLessThan(20); // behind a car facing +Z
    expect(cam.position[0]).toBeCloseTo(10);
    expect(cam.position[1]).toBeCloseTo(100.6); // lifted over the hill behind
  });
});

test("the editor's drive-here start lands on the nearest road, facing along it", () => {
  const edges = [
    {
      tunnel: false,
      points: [
        [0, 10, 0],
        [100, 12, 0],
      ] as [number, number, number][],
    },
    {
      tunnel: true,
      points: [
        [0, 0, 5],
        [100, 0, 5],
      ] as [number, number, number][],
    },
  ];
  const s = nearestOnRoads(edges, [50, 4]);
  expect(s.position).toEqual([50, 11, 0]);
  expect(s.yaw).toBeCloseTo(Math.PI / 2);
});

test('the synthetic world builds a road model and colliders on tile 0 only', () => {
  const world = new SyntheticWorld();
  return Promise.all([world.tile(0, 0), world.tile(1, 0)]).then(([t0, t1]) => {
    const c0 = buildTileContent(t0!, world.roads);
    expect(c0.glb).toBeDefined();
    expect(c0.colliders.length).toBeGreaterThan(0);
    expect(c0.colliders[0].surface).toBe(0);
    const c1 = buildTileContent(t1!, world.roads);
    expect(c1.glb).toBeUndefined();
    expect(c1.groundPng.subarray(1, 4)).toEqual(new Uint8Array([80, 78, 71]));
  });
});
