import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import {
  addLightCullPass,
  assignLights,
  CLUSTER_COUNT,
  CLUSTER_X,
  CLUSTER_Y,
  CLUSTER_Z,
  clusterAabb,
  clusterAt,
  clusterIndex,
  coneIntersectsSphere,
  depthSlice,
  FrameGraph,
  LIGHT_FLOATS,
  LIGHT_GRID,
  lightIntersectsAabb,
  lightToView,
  loadGltf,
  lookAt,
  mat4,
  MAX_LIGHTS_PER_CLUSTER,
  packLights,
  placeholderCarGlb,
  SHADOW_MAP,
  sliceDepth,
  sphereIntersectsAabb,
  vehicleLights,
  worldMatrices,
  type ClusterFrustum,
  type Light,
  type TextureFactory,
} from '../src/index.ts';

const frustum: ClusterFrustum = { tanX: Math.tan(0.4) * (16 / 9), tanY: Math.tan(0.4), near: 0.1, far: 300 };

test('depth slices are exponential and cover near..far', () => {
  assert.equal(depthSlice(0.1, 0.1, 300), 0);
  assert.equal(depthSlice(299.99, 0.1, 300), CLUSTER_Z - 1);
  assert.equal(depthSlice(0.05, 0.1, 300), -1);
  assert.equal(depthSlice(301, 0.1, 300), -1);
  for (let k = 0; k < CLUSTER_Z; k++) {
    const mid = Math.sqrt(sliceDepth(k, 0.1, 300) * sliceDepth(k + 1, 0.1, 300));
    assert.equal(depthSlice(mid, 0.1, 300), k);
  }
  // Every slice spans the same depth ratio.
  const ratio = sliceDepth(1, 0.1, 300) / sliceDepth(0, 0.1, 300);
  assert.ok(Math.abs(sliceDepth(13, 0.1, 300) / sliceDepth(12, 0.1, 300) - ratio) < 1e-9);
  assert.ok(Math.abs(sliceDepth(CLUSTER_Z, 0.1, 300) - 300) < 1e-9);
});

test('cluster indices from screen position and depth', () => {
  assert.equal(clusterIndex(0, 0, 0), 0);
  assert.equal(clusterIndex(CLUSTER_X - 1, CLUSTER_Y - 1, CLUSTER_Z - 1), CLUSTER_COUNT - 1);
  // Top-left of the screen, near: tile (0, 0).
  assert.equal(clusterAt(0, 0, 0.1, frustum), 0);
  // Bottom-right edge clamps into the last tile.
  const z = depthSlice(10, frustum.near, frustum.far);
  assert.equal(clusterAt(1, 1, 10, frustum), clusterIndex(CLUSTER_X - 1, CLUSTER_Y - 1, z));
  assert.equal(clusterAt(0.5, 0.5, 10, frustum), clusterIndex(CLUSTER_X / 2, Math.floor(CLUSTER_Y / 2), z));
  assert.equal(clusterAt(0.5, 0.5, 1000, frustum), -1);
});

test('cluster bounds hold the view-space points that map to the cluster', () => {
  for (const [x, y, z] of [
    [0, 0, 0],
    [7, 4, 12],
    [15, 8, 23],
  ]) {
    const box = clusterAabb(x, y, z, frustum);
    // Centre of the tile at the middle of the slice.
    const d = Math.sqrt(sliceDepth(z, frustum.near, frustum.far) * sliceDepth(z + 1, frustum.near, frustum.far));
    const ndcX = -1 + (2 * (x + 0.5)) / CLUSTER_X;
    const ndcY = 1 - (2 * (y + 0.5)) / CLUSTER_Y;
    const p = [ndcX * d * frustum.tanX, ndcY * d * frustum.tanY, -d];
    for (let k = 0; k < 3; k++) assert.ok(p[k] >= box.min[k] && p[k] <= box.max[k], `axis ${k}`);
    assert.ok(box.max[2] < 0, 'in front of the camera');
    const u = (ndcX + 1) / 2,
      v = (1 - ndcY) / 2;
    assert.equal(clusterAt(u, v, d, frustum), clusterIndex(x, y, z));
  }
});

test('sphere and cone tests against boxes', () => {
  const box = { min: [-1, -1, -11] as [number, number, number], max: [1, 1, -9] as [number, number, number] };
  assert.ok(sphereIntersectsAabb([0, 0, -10], 0.1, box), 'inside');
  assert.ok(sphereIntersectsAabb([2.5, 0, -10], 1.6, box), 'touching from the side');
  assert.ok(!sphereIntersectsAabb([2.5, 0, -10], 1.4, box));
  assert.ok(!sphereIntersectsAabb([2, 2, -8], 1.7, box), 'corner distance is sqrt(3)');
  assert.ok(sphereIntersectsAabb([2, 2, -8], 1.74, box));

  // Cone from the origin looking down -Z with a 20 degree half-angle.
  const apex: [number, number, number] = [0, 0, 0];
  const dir: [number, number, number] = [0, 0, -1];
  const angle = (20 * Math.PI) / 180;
  assert.ok(coneIntersectsSphere(apex, dir, 20, angle, [0, 0, -10], 1), 'on the axis');
  assert.ok(!coneIntersectsSphere(apex, dir, 20, angle, [8, 0, -10], 1), 'outside the cone');
  assert.ok(!coneIntersectsSphere(apex, dir, 20, angle, [0, 0, 10], 1), 'behind the apex');
  assert.ok(!coneIntersectsSphere(apex, dir, 5, angle, [0, 0, -10], 1), 'past the range');
  assert.ok(coneIntersectsSphere(apex, dir, 20, angle, [4, 0, -10], 1), 'grazing the edge');

  const spot: Light = {
    kind: 'spot',
    position: [0, 0, 0],
    direction: [0, 0, -1],
    color: [1, 1, 1],
    intensity: 1,
    range: 20,
    innerAngle: 0.1,
    outerAngle: angle,
  };
  assert.ok(lightIntersectsAabb(spot, box));
  assert.ok(!lightIntersectsAabb({ ...spot, direction: [0, 0, 1] }, box), 'pointing away');
  assert.ok(
    lightIntersectsAabb({ kind: 'point', position: [0, 0, 0], color: [1, 1, 1], intensity: 1, range: 20 }, box),
  );
});

test('reference assignment: lights land in the clusters they touch, capped per cluster', () => {
  // A point light 10 m ahead on the view axis.
  const center: Light = { kind: 'point', position: [0, 0, -10], color: [1, 1, 1], intensity: 1, range: 0.5 };
  const a = assignLights([center], frustum);
  const hit = clusterAt(0.5, 0.5, 10, frustum);
  assert.equal(a.grid[hit * 2], hit * MAX_LIGHTS_PER_CLUSTER, 'offset');
  assert.equal(a.grid[hit * 2 + 1], 1, 'count');
  assert.equal(a.indices[a.grid[hit * 2]], 0);
  const far = clusterAt(0.05, 0.05, 100, frustum);
  assert.equal(a.grid[far * 2 + 1], 0, 'untouched cluster');
  assert.equal(a.overflow, 0);

  // 70 big lights all covering the same clusters: 64 fit, the rest count as overflow.
  const many: Light[] = Array.from({ length: 70 }, () => ({ ...center, range: 0.3 }));
  const b = assignLights(many, frustum);
  const counts = Array.from({ length: CLUSTER_COUNT }, (_, c) => b.grid[c * 2 + 1]);
  assert.equal(Math.max(...counts), MAX_LIGHTS_PER_CLUSTER);
  const touched = counts.filter((c) => c > 0).length;
  assert.equal(b.overflow, touched * (70 - MAX_LIGHTS_PER_CLUSTER));
});

test('lights move into view space with the camera', () => {
  const view = lookAt(mat4(), [0, 0, 10], [0, 0, 0], [0, 1, 0]);
  const l = lightToView(
    {
      kind: 'spot',
      position: [0, 0, 0],
      direction: [1, 0, 0],
      color: [1, 1, 1],
      intensity: 1,
      range: 1,
      innerAngle: 0,
      outerAngle: 1,
    },
    view,
  );
  assert.deepEqual(
    l.position.map((v) => Math.round(v * 1e6) / 1e6),
    [0, 0, -10],
  );
  assert.ok(l.kind === 'spot' && Math.abs(l.direction[0] - 1) < 1e-6);
});

test('lights pack into 16 floats: position/range, colour/kind, direction/cos outer, cos inner', () => {
  const packed = packLights([
    { kind: 'point', position: [1, 2, 3], color: [1, 0.5, 0.25], intensity: 4, range: 9 },
    {
      kind: 'spot',
      position: [0, 5, 0],
      direction: [0, -1, 0],
      color: [1, 1, 1],
      intensity: 2,
      range: 10,
      innerAngle: 0,
      outerAngle: Math.PI / 3,
    },
  ]);
  assert.equal(packed.length, 2 * LIGHT_FLOATS);
  assert.deepEqual(Array.from(packed.subarray(0, 8)), [1, 2, 3, 9, 4, 2, 1, 0]);
  assert.deepEqual(Array.from(packed.subarray(16, 24)), [0, 5, 0, 10, 2, 2, 2, 1]);
  assert.ok(Math.abs(packed[27] - 0.5) < 1e-6, 'cos(60 deg)');
  assert.equal(packed[28], 1, 'cos(0)');
});

test('the placeholder car gets forward headlight spots and rear tail points', async () => {
  const car = await loadGltf(placeholderCarGlb());
  const lights = vehicleLights(car, worldMatrices(car));
  const spots = lights.filter((l) => l.kind === 'spot');
  const points = lights.filter((l) => l.kind === 'point');
  assert.equal(spots.length, 2);
  assert.equal(points.length, 2);
  for (const s of spots) {
    assert.ok(s.kind === 'spot' && s.direction[2] > 0.9, 'points forward (+Z)');
    assert.ok(s.position[2] > 2, 'at the front');
  }
  for (const p of points) assert.ok(p.position[2] < -2, 'at the rear');
  assert.equal(vehicleLights(car, worldMatrices(car), { headlights: false }).length, 2);
});

test('the light-cull pass runs before opaque, after nothing it needs', () => {
  const device: TextureFactory = {
    createTexture: (desc) => ({ desc, createView: () => ({}), destroy() {} }) as unknown as GPUTexture,
  };
  const output = { width: 4, height: 4, createView: () => ({}) as GPUTextureView };
  let culled = 0;
  const graph = new FrameGraph(device)
    .importTexture('output', output)
    .importTexture(SHADOW_MAP, output)
    .importBuffer(LIGHT_GRID)
    .createTexture('hdr', { format: 'rgba16float' })
    .addPass({ name: 'opaque', reads: [SHADOW_MAP, LIGHT_GRID], writes: ['hdr'], execute: () => {} })
    .addPass({ name: 'tonemap', reads: ['hdr'], writes: ['output'], execute: () => {} })
    .addPass({ name: 'shadow-0', writes: [SHADOW_MAP], execute: () => {} });
  addLightCullPass(graph, () => culled++);
  const { order } = graph.compile();
  assert.ok(order.indexOf('light-cull') < order.indexOf('opaque'));
  assert.ok(order.indexOf('shadow-0') < order.indexOf('opaque'));
  assert.equal(order.at(-1), 'tonemap');
  graph.setSize(4, 4).execute({} as GPUCommandEncoder);
  assert.equal(culled, 1);
});
