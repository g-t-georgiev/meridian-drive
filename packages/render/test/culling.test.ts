import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import {
  addCullPass,
  addLightCullPass,
  addShadowPasses,
  ARGS_U32,
  boundingSphere,
  batchesInView,
  buildBatches,
  cullReference,
  CULL_VIEWS,
  DRAW_LISTS,
  FrameGraph,
  frustumPlanes,
  INSTANCE_FLOATS,
  LIGHT_GRID,
  lookAt,
  mat4,
  multiply,
  perspective,
  SHADOW_MAP,
  sphereVsFrustum,
  transformSphere,
  writeArgs,
  type TextureFactory,
  type Vec3,
} from '../src/index.ts';

const close = (a: number, b: number, eps = 1e-6, msg = '') => assert.ok(Math.abs(a - b) <= eps, `${msg} ${a} vs ${b}`);

// A camera at the origin looking down -Z: 90 degree vertical fov, square, near 1, far 100.
const proj = perspective(mat4(), Math.PI / 2, 1, 1, 100);
const view = lookAt(mat4(), [0, 0, 0], [0, 0, -1], [0, 1, 0]);
const viewProj = multiply(mat4(), proj, view);

test('frustum planes from a known view-projection', () => {
  const planes = frustumPlanes(viewProj);
  assert.equal(planes.length, 6);
  const s = Math.SQRT1_2;
  const expected = [
    [s, 0, -s, 0], // left: x >= z (z negative ahead)
    [-s, 0, -s, 0], // right
    [0, s, -s, 0], // bottom
    [0, -s, -s, 0], // top
    [0, 0, -1, -1], // near: -z >= 1
    [0, 0, 1, 100], // far: -z <= 100
  ];
  planes.forEach((p, i) => p.forEach((v, k) => close(v, expected[i][k], 1e-3, `plane ${i}[${k}]`)));
  for (const p of planes) close(Math.hypot(p[0], p[1], p[2]), 1, 1e-9, 'unit normal');
});

test('spheres inside, outside and across the frustum', () => {
  const planes = frustumPlanes(viewProj);
  assert.equal(sphereVsFrustum(planes, [0, 0, -10], 1), 'inside');
  assert.equal(sphereVsFrustum(planes, [0, 0, 10], 1), 'outside', 'behind');
  assert.equal(sphereVsFrustum(planes, [0, 0, -0.5], 0.2), 'outside', 'before the near plane');
  assert.equal(sphereVsFrustum(planes, [0, 0, -150], 10), 'outside', 'past the far plane');
  assert.equal(sphereVsFrustum(planes, [0, 0, -105], 10), 'intersecting', 'across the far plane');
  // At depth 10 the frustum spans x in -10..10.
  assert.equal(sphereVsFrustum(planes, [12, 0, -10], 1), 'outside');
  assert.equal(sphereVsFrustum(planes, [10.5, 0, -10], 1), 'intersecting');
  assert.equal(sphereVsFrustum(planes, [0, -9.5, -10], 1), 'intersecting');
  // Just outside a corner region but within radius of both side planes: conservatively kept.
  assert.notEqual(sphereVsFrustum(planes, [10.6, 10.6, -10], 1), 'outside');
});

test('bounding spheres and their world transform', () => {
  const [c, r] = boundingSphere([-1, 0, -1, 1, 2, 1, 1, 0, -1]);
  assert.deepEqual(c, [0, 1, 0]);
  close(r, Math.sqrt(3));
  const world = mat4();
  world.set([0, 0, -2, 0, 0, 2, 0, 0, 2, 0, 0, 0, 5, 0, 0, 1]); // rotate 90 about Y, scale 2, move +X
  const [wc, wr] = transformSphere(world, [1, 0, 0], 1);
  [5, 0, -2].forEach((v, k) => close(wc[k], v));
  close(wr, 2);
  assert.deepEqual(boundingSphere([]), [[0, 0, 0], 0]);
});

test('draws group into instanced batches packed back to back', () => {
  const batches = buildBatches(['crate', 'car', 'crate', 'lamp', 'crate', 'car']);
  assert.deepEqual(
    batches.map((b) => [b.key, b.instances, b.offset]),
    [
      ['crate', [0, 2, 4], 0],
      ['car', [1, 5], 3],
      ['lamp', [3], 5],
    ],
  );
  // The CPU reference keeps what touches the frustum, per batch.
  const spheres: { center: Vec3; radius: number }[] = [
    { center: [0, 0, -10], radius: 1 },
    { center: [0, 0, 10], radius: 1 },
    { center: [50, 0, -10], radius: 1 },
    { center: [0, 0, -50], radius: 1 },
    { center: [10.5, 0, -10], radius: 1 },
    { center: [0, 0, -200], radius: 1 },
  ];
  assert.deepEqual(cullReference(batches, spheres, frustumPlanes(viewProj)), [[0, 4], [], [3]]);
  // A cascade leaves out what casts no shadow (a see-through ghost car, instance 4).
  const casts = [true, true, true, true, false, true];
  assert.deepEqual(cullReference(batches, spheres, frustumPlanes(viewProj), casts), [[0], [], [3]]);
});

test('indirect args: 5 u32 per draw, instance count zeroed for the cull atomics', () => {
  assert.equal(ARGS_U32, 5);
  const args = new Uint32Array(3 * ARGS_U32).fill(9);
  writeArgs(args, 1, 36);
  assert.deepEqual(Array.from(args.subarray(5, 10)), [36, 0, 0, 0, 0]);
  assert.deepEqual(Array.from(args.subarray(0, 5)), [9, 9, 9, 9, 9]);
  // Instance layout: 2 matrices + 4 material vec4s + sphere + info, 16-byte aligned.
  // model, normal matrix, four vec4s, sphere, info, last frame's model (TAA motion)
  assert.equal(INSTANCE_FLOATS, 16 * 2 + 4 * 4 + 4 + 4 + 16);
  assert.equal((INSTANCE_FLOATS * 4) % 16, 0);
  assert.equal(CULL_VIEWS, 5, 'the camera and four cascades');
});

test('cull runs before the shadow cascades and opaque', () => {
  const device: TextureFactory = {
    createTexture: (desc) => ({ desc, createView: () => ({}), destroy() {} }) as unknown as GPUTexture,
  };
  const output = { width: 4, height: 4, createView: () => ({}) as GPUTextureView };
  let culled = 0;
  const graph = new FrameGraph(device)
    .importTexture('output', output)
    .importTexture(SHADOW_MAP, output)
    .importBuffer(LIGHT_GRID)
    .importBuffer(DRAW_LISTS)
    .createTexture('hdr', { format: 'rgba16float' })
    .addPass({ name: 'opaque', reads: [SHADOW_MAP, LIGHT_GRID, DRAW_LISTS], writes: ['hdr'], execute: () => {} })
    .addPass({ name: 'tonemap', reads: ['hdr'], writes: ['output'], execute: () => {} });
  addShadowPasses(graph, 2, () => {}, [DRAW_LISTS]);
  addLightCullPass(graph, () => {});
  addCullPass(graph, () => culled++);
  const { order } = graph.compile();
  for (const pass of ['shadow-0', 'shadow-1', 'opaque'])
    assert.ok(order.indexOf('cull') < order.indexOf(pass), `cull before ${pass}`);
  graph.setSize(4, 4).execute({} as GPUCommandEncoder);
  assert.equal(culled, 1);
});

test('a batch none of whose instances is in a view is skipped there; one that is in it is kept', () => {
  const proj = perspective(mat4(), Math.PI / 2, 1, 0.1, 100);
  const view = lookAt(mat4(), [0, 0, 0], [0, 0, -1], [0, 1, 0]);
  const planes = frustumPlanes(multiply(mat4(), proj, view));
  const spheres = [
    { center: [0, 0, -10] as [number, number, number], radius: 1 }, // ahead
    { center: [0, 0, 10] as [number, number, number], radius: 1 }, // behind
    { center: [11, 0, -10] as [number, number, number], radius: 1.5 }, // just outside the side plane, its sphere reaches in
    { center: [0, 0, -150] as [number, number, number], radius: 1 }, // past the far plane
  ];
  const batches = [
    { instances: [1, 0] },
    { instances: [1] },
    { instances: [2] },
    { instances: [3] },
    { instances: [] },
  ];
  assert.deepEqual([...batchesInView(planes, spheres, batches)], [1, 0, 1, 0, 0]);
  // A shadow view counts only casters: the first batch's visible instance casts none.
  assert.deepEqual([...batchesInView(planes, spheres, batches, [false, true, true, true])], [0, 0, 1, 0, 0]);
  // Never drops a batch the GPU's reference cull would draw.
  const gpu = cullReference(
    batches.map((b) => ({ key: 0, offset: 0, ...b })),
    spheres,
    planes,
  );
  gpu.forEach((visible, b) => visible.length && assert.equal(batchesInView(planes, spheres, batches)[b], 1));
});
