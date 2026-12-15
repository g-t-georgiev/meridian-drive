import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import {
  addShadowPasses,
  cameraFrustum,
  CascadeCache,
  cascadeMatrix,
  cascadeSplits,
  DEFAULT_SHADOW_SETTINGS,
  FrameGraph,
  normalize,
  OrbitCamera,
  SHADOW_MAP,
  sliceSphere,
  transformPoint,
  type CameraFrustum,
  type TextureFactory,
  type Vec3,
} from '../src/index.ts';

const near = 0.1;
const far = 150;

test('cascade splits run from near to far, uniform at lambda 0 and logarithmic at 1', () => {
  const uniform = cascadeSplits(1, 101, 4, 0);
  assert.deepEqual(uniform, [1, 26, 51, 76, 101]);
  const log = cascadeSplits(1, 10_000, 4, 1);
  log.forEach((d, i) => assert.ok(Math.abs(d - 10 ** i) < 1e-6 * 10 ** i, `${d}`));
  const practical = cascadeSplits(near, far, 4, 0.8);
  assert.equal(practical[0], near);
  assert.equal(practical[4], far);
  for (let i = 1; i < practical.length; i++) assert.ok(practical[i] > practical[i - 1]);
  // Between the two schemes.
  for (let i = 1; i < 4; i++) {
    const u = cascadeSplits(near, far, 4, 0)[i];
    const l = cascadeSplits(near, far, 4, 1)[i];
    assert.ok(practical[i] > l && practical[i] < u);
  }
});

const frustum = (forward: Vec3 = [0, 0, -1], position: Vec3 = [0, 0, 0]): CameraFrustum => ({
  position,
  forward: normalize(forward),
  tanX: Math.tan(0.5) * 1.7,
  tanY: Math.tan(0.5),
  near,
});

test('a camera frustum reads back from the camera matrices', () => {
  const cam = new OrbitCamera();
  cam.update(16 / 9);
  const f = cameraFrustum(cam);
  assert.ok(Math.abs(f.near - cam.near) < 1e-4);
  assert.ok(Math.abs(f.tanY - Math.tan(cam.fovY / 2)) < 1e-5);
  assert.ok(Math.abs(f.tanX - (Math.tan(cam.fovY / 2) * 16) / 9) < 1e-5);
  const toTarget = normalize([
    cam.target[0] - cam.position[0],
    cam.target[1] - cam.position[1],
    cam.target[2] - cam.position[2],
  ]);
  f.forward.forEach((v, i) => assert.ok(Math.abs(v - toTarget[i]) < 1e-5));
});

test('the slice sphere holds every corner of the frustum slice, tightly', () => {
  const f = frustum([0.3, -0.2, -1], [5, 2, 1]);
  const fw = f.forward;
  const right = normalize([-fw[2], 0, fw[0]]);
  const up: Vec3 = [
    right[1] * fw[2] - right[2] * fw[1],
    right[2] * fw[0] - right[0] * fw[2],
    right[0] * fw[1] - right[1] * fw[0],
  ];
  for (const [n, fa] of [
    [0.1, 4],
    [4, 20],
    [20, 150],
  ]) {
    const s = sliceSphere(f, n, fa);
    let farthest = 0;
    for (const d of [n, fa])
      for (const sx of [-1, 1])
        for (const sy of [-1, 1]) {
          const p = [0, 1, 2].map(
            (k) => f.position[k] + fw[k] * d + right[k] * sx * d * f.tanX + up[k] * sy * d * f.tanY,
          );
          const dist = Math.hypot(p[0] - s.center[0], p[1] - s.center[1], p[2] - s.center[2]);
          assert.ok(dist <= s.radius + 1e-6, `corner outside: ${dist} > ${s.radius}`);
          farthest = Math.max(farthest, dist);
        }
    assert.ok(farthest > s.radius - 1e-6, 'some corner touches the sphere');
  }
});

test('cascade matrices are texel-snapped: camera moves shift the shadow map by whole texels', () => {
  const sun = normalize([0.5, 0.55, 0.65]);
  const resolution = 1024;
  const world: Vec3 = [3, 0, -7];
  const texelCoord = (center: Vec3) => {
    const c = cascadeMatrix(sun, { center, radius: 10 }, resolution, 50);
    const p = transformPoint(c.viewProj, world);
    return [((p[0] + 1) / 2) * resolution, ((p[1] + 1) / 2) * resolution, c.texelSize];
  };
  const [x0, y0, texel] = texelCoord([0, 0, -10]);
  assert.ok(Math.abs(texel - 20 / resolution) < 1e-9);
  for (const d of [0.001, 0.37, 1.9, 5.3]) {
    const [x, y] = texelCoord([d, d * 0.5, -10 - d]);
    const fx = x - x0,
      fy = y - y0;
    assert.ok(Math.abs(fx - Math.round(fx)) < 1e-2, `x shift ${fx} is not whole texels`);
    assert.ok(Math.abs(fy - Math.round(fy)) < 1e-2, `y shift ${fy} is not whole texels`);
  }
  // The sphere maps into clip space: its centre near the middle, depth inside 0..1.
  const c = cascadeMatrix(sun, { center: [0, 0, -10], radius: 10 }, resolution, 50);
  const centre = transformPoint(c.viewProj, [0, 0, -10]);
  assert.ok(Math.abs(centre[0]) < 2 / resolution && Math.abs(centre[1]) < 2 / resolution);
  assert.ok(centre[2] > 0 && centre[2] < 1);
  const towardSun = transformPoint(c.viewProj, [sun[0] * 9, sun[1] * 9, -10 + sun[2] * 9]);
  assert.ok(towardSun[2] < centre[2], 'nearer the sun is nearer in depth');
});

test('near cascades render every frame; cached ones only when stale', () => {
  const settings = { ...DEFAULT_SHADOW_SETTINGS, cacheInterval: 4 };
  const cache = new CascadeCache(settings);
  const sun = normalize([0.5, 0.55, 0.65]);
  const f = frustum();
  assert.deepEqual(cache.update(f, sun).render, [true, true, true, true], 'first frame renders all');
  assert.deepEqual(cache.update(f, sun).render, [true, true, false, false]);
  const third = cache.update(f, sun);
  assert.deepEqual(third.render, [true, true, false, false]);
  // Skipped cascades keep the matrices their maps were rendered with.
  const first = new CascadeCache(settings).update(f, sun);
  assert.deepEqual(Array.from(third.cascades[3].viewProj), Array.from(first.cascades[3].viewProj));
  cache.update(f, sun);
  assert.deepEqual(cache.update(f, sun).render, [true, true, true, true], 'interval ran out');

  // A small camera move stays inside the margin; a big one does not.
  const moving = new CascadeCache(settings);
  moving.update(f, sun);
  assert.deepEqual(moving.update(frustum([0, 0, -1], [0.05, 0, 0]), sun).render.slice(2), [false, false]);
  assert.deepEqual(moving.update(frustum([0, 0, -1], [40, 0, 0]), sun).render.slice(2), [true, true]);

  // Turning the sun invalidates everything.
  const turning = new CascadeCache(settings);
  turning.update(f, sun);
  assert.deepEqual(turning.update(f, normalize([0.4, 0.6, 0.65])).render, [true, true, true, true]);

  // invalidate() forces a full refresh.
  const forced = new CascadeCache(settings);
  forced.update(f, sun);
  forced.invalidate();
  assert.deepEqual(forced.update(f, sun).render, [true, true, true, true]);
});

test('shadow passes run before the passes that read the shadow map and are never culled', () => {
  const device: TextureFactory = {
    createTexture: (desc) => ({ desc, createView: () => ({}), destroy() {} }) as unknown as GPUTexture,
  };
  const output = { width: 4, height: 4, createView: () => ({}) as GPUTextureView };
  const drawn: number[] = [];
  const graph = new FrameGraph(device)
    .importTexture('output', output)
    .importTexture(SHADOW_MAP, output)
    .createTexture('hdr', { format: 'rgba16float' })
    .addPass({ name: 'tonemap', reads: ['hdr'], writes: ['output'], execute: () => {} });
  addShadowPasses(graph, 4, (_, i) => drawn.push(i));
  graph.addPass({ name: 'opaque', reads: [SHADOW_MAP], writes: ['hdr'], execute: () => {} });
  const { order, culled } = graph.compile();
  assert.deepEqual(order, ['shadow-0', 'shadow-1', 'shadow-2', 'shadow-3', 'opaque', 'tonemap']);
  assert.deepEqual(culled, []);
  graph.setSize(4, 4).execute({} as GPUCommandEncoder);
  assert.deepEqual(drawn, [0, 1, 2, 3]);
});
