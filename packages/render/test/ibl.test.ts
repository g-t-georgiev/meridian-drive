import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import {
  addEnvironmentPass,
  addLightCullPass,
  blendProbes,
  boxProject,
  cubeDir,
  cubeFaceView,
  ENV_MAPS,
  envBrdfApprox,
  FrameGraph,
  integrateBrdf,
  LIGHT_GRID,
  mipToRoughness,
  normalize,
  prefilterSourceMip,
  PREFILTER_MIPS,
  probeWeight,
  projectSH,
  roughnessToMip,
  SHADOW_MAP,
  shIrradiance,
  transformPoint,
  type ReflectionProbe,
  type TextureFactory,
  type Vec3,
} from '../src/index.ts';

const close = (a: number, b: number, eps: number, msg?: string) =>
  assert.ok(Math.abs(a - b) <= eps, `${msg ?? ''} ${a} vs ${b} (±${eps})`);

test('cube faces: centre directions and the face camera looks through them', () => {
  const axes: Vec3[] = [
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
    [0, 0, 1],
    [0, 0, -1],
  ];
  for (let face = 0; face < 6; face++) {
    assert.deepEqual(
      cubeDir(face, 0, 0).map((v) => v + 0),
      axes[face],
    );
    const eye: Vec3 = [1, 2, 3];
    const view = cubeFaceView(face, eye);
    // The face centre lies straight ahead (-Z in view space); +u is view +x, +v is view -y.
    const ahead = transformPoint(view, [eye[0] + axes[face][0], eye[1] + axes[face][1], eye[2] + axes[face][2]]);
    [0, 0, -1].forEach((v, k) => close(ahead[k], v, 1e-6, `face ${face} ahead`));
    const d = cubeDir(face, 0.5, 0.25);
    const p = transformPoint(view, [eye[0] + d[0], eye[1] + d[1], eye[2] + d[2]]);
    close(p[0], 0.5, 1e-6, 'u');
    close(p[1], -0.25, 1e-6, 'v');
  }
});

test('SH9 of a constant environment gives irradiance pi * L in every direction', () => {
  const c = projectSH(() => [0.5, 1, 2], 16);
  close(c[0][1], 1 * 2 * Math.sqrt(Math.PI), 1e-3, 'DC term = L * sqrt(4 pi)');
  for (let k = 1; k < 9; k++) close(c[k][1], 0, 1e-6, `band ${k}`);
  for (const n of [[0, 1, 0], [1, 0, 0], normalize([1, -2, 0.5])] as Vec3[]) {
    const e = shIrradiance(c, n);
    [0.5, 1, 2].forEach((l, ch) => close(e[ch], Math.PI * l, 1e-3, 'irradiance'));
  }
});

test('SH9 of a directional environment: clamped-cosine irradiance', () => {
  // Radiance 1 from the upper hemisphere, 0 below: E(up) = pi, E(down) = 0, E(side) = pi/2.
  const c = projectSH((d) => (d[1] > 0 ? [1, 1, 1] : [0, 0, 0]), 48);
  const e = (n: Vec3) => shIrradiance(c, n)[0];
  close(e([0, 1, 0]), Math.PI, 0.1, 'up');
  close(e([0, -1, 0]), 0, 0.1, 'down');
  close(e([1, 0, 0]), Math.PI / 2, 0.05, 'side');
  // A single bright direction projects onto the linear band along that axis.
  const z = projectSH((d) => [Math.max(d[2], 0) ** 8, 0, 0], 32);
  assert.ok(z[2][0] > 0 && Math.abs(z[1][0]) < 1e-3 && Math.abs(z[3][0]) < 1e-3, 'linear band points at +Z');
});

test('split-sum BRDF matches known values and the analytic fit', () => {
  // Smooth, head-on: all energy in the scale term.
  const [a0, b0] = integrateBrdf(1, 0.0, 256);
  close(a0, 1, 0.01);
  close(b0, 0, 0.01);
  // Rough surfaces at grazing angles lose energy; scale + bias stays at most 1.
  for (const [nv, r] of [
    [0.1, 0.2],
    [0.5, 0.5],
    [0.9, 0.3],
    [0.3, 0.9],
    [0.8, 1],
  ]) {
    const [a, b] = integrateBrdf(nv, r, 1024);
    const [fa, fb] = envBrdfApprox(nv, r);
    assert.ok(a + b <= 1.01, `energy at ${nv}, ${r}`);
    // Karis' mobile fit is a loose one (it undershoots smooth, head-on surfaces).
    const eps = 0.15;
    close(a, fa, eps, `scale at ${nv}, ${r}`);
    close(b, fb, eps, `bias at ${nv}, ${r}`);
  }
  // A mirror reduces exactly to Schlick's Fresnel: A = 1 - (1 - N.V)^5, B = (1 - N.V)^5.
  for (const nv of [0.2, 0.5, 0.8]) {
    const [a, b] = integrateBrdf(nv, 0, 64);
    close(a, 1 - (1 - nv) ** 5, 1e-6, `mirror scale at ${nv}`);
    close(b, (1 - nv) ** 5, 1e-6, `mirror bias at ${nv}`);
  }
});

test('roughness maps linearly onto prefiltered mips; source mips grow with roughness', () => {
  assert.equal(roughnessToMip(0), 0);
  assert.equal(roughnessToMip(1), PREFILTER_MIPS - 1);
  assert.equal(roughnessToMip(2), PREFILTER_MIPS - 1);
  for (let m = 0; m < PREFILTER_MIPS; m++) close(roughnessToMip(mipToRoughness(m)), m, 1e-9);
  // A sharp lobe (high pdf) reads the top mip; a wide one (low pdf) reads a blurrier one.
  assert.equal(prefilterSourceMip(1e6, 128, 128), 0);
  const wide = prefilterSourceMip(0.2, 128, 128);
  const wider = prefilterSourceMip(0.05, 128, 128);
  assert.ok(wide > 1 && wider > wide);
  close(wider - wide, 1, 1e-3, 'a 4x lower pdf is one mip down');
});

const probe: ReflectionProbe = { position: [0, 2, 0], boxMin: [-10, 0, -5], boxMax: [10, 6, 5], fade: 2 };

test('box projection hits the probe box and turns into a direction from the capture point', () => {
  // Looking along +X from the centre line: the wall at x = 10.
  assert.deepEqual(boxProject([4, 2, 0], [1, 0, 0], probe), [10, 0, 0]);
  // Down at 45 degrees from 3 m up: the floor, 3 m further along.
  const d = boxProject([0, 3, 0], normalize([1, -1, 0]), probe);
  [3, -2, 0].forEach((v, k) => close(d[k], v, 1e-9));
  // From the capture point itself the direction is unchanged.
  const dir = normalize([0.3, 0.2, -0.9]);
  const fromCentre = normalize(boxProject(probe.position, dir, probe));
  dir.forEach((v, k) => close(fromCentre[k], v, 1e-9));
});

test('probe weights fade out beyond the box; up to two blend, the rest is sky', () => {
  assert.equal(probeWeight([0, 1, 0], probe), 1);
  assert.equal(probeWeight([0, 0, 0], probe), 1, 'on the floor');
  close(probeWeight([11, 1, 0], probe), 0.5, 1e-9);
  assert.equal(probeWeight([13, 1, 0], probe), 0);

  assert.deepEqual(blendProbes([30, 1, 0], [probe]), { probes: [], sky: 1 });
  const half = blendProbes([11, 1, 0], [probe]);
  close(half.sky, 0.5, 1e-9);
  // Overlapping probes: the two strongest share the weight; a third is dropped.
  const right: ReflectionProbe = { ...probe, position: [15, 2, 0], boxMin: [10, 0, -5], boxMax: [20, 6, 5] };
  const far: ReflectionProbe = { ...probe, boxMin: [9, 0, -5], boxMax: [12, 6, 5], fade: 0.5 };
  const b = blendProbes([10, 1, 0], [probe, right, far]);
  assert.equal(b.probes.length, 2);
  close(b.probes[0].weight + b.probes[1].weight, 1, 1e-9);
  assert.equal(b.sky, 0);
});

test('the environment pass runs after the shadows and before opaque', () => {
  const device: TextureFactory = {
    createTexture: (desc) => ({ desc, createView: () => ({}), destroy() {} }) as unknown as GPUTexture,
  };
  const output = { width: 4, height: 4, createView: () => ({}) as GPUTextureView };
  let baked = 0;
  const graph = new FrameGraph(device)
    .importTexture('output', output)
    .importTexture(SHADOW_MAP, output)
    .importBuffer(LIGHT_GRID)
    .importBuffer(ENV_MAPS)
    .createTexture('hdr', { format: 'rgba16float' })
    .addPass({ name: 'opaque', reads: [SHADOW_MAP, LIGHT_GRID, ENV_MAPS], writes: ['hdr'], execute: () => {} })
    .addPass({ name: 'tonemap', reads: ['hdr'], writes: ['output'], execute: () => {} });
  addEnvironmentPass(graph, () => baked++);
  addLightCullPass(graph, () => {});
  graph.addPass({ name: 'shadow-0', writes: [SHADOW_MAP], execute: () => {} });
  const { order } = graph.compile();
  assert.ok(order.indexOf('shadow-0') < order.indexOf('environment'));
  assert.ok(order.indexOf('environment') < order.indexOf('opaque'));
  graph.setSize(4, 4).execute({} as GPUCommandEncoder);
  assert.equal(baked, 1);
});

test('inCubeFace: a sphere is in the faces whose 90° frustum it reaches', async () => {
  const { inCubeFace } = await import('../src/index.ts');
  // Straight ahead along +X: face 0 only.
  const ahead: [number, number, number] = [10, 0, 0];
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5].map((f) => inCubeFace(f, ahead, 1)),
    [true, false, false, false, false, false],
  );
  // On the +X/+Y edge: both of those faces.
  const edge: [number, number, number] = [10, 10, 0];
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5].map((f) => inCubeFace(f, edge, 0.1)),
    [true, false, true, false, false, false],
  );
  // A big sphere around the capture point: every face.
  assert.ok([0, 1, 2, 3, 4, 5].every((f) => inCubeFace(f, [0.5, 0, 0], 5)));
  // Just past a face's side plane, but within the radius of it: still in.
  assert.ok(inCubeFace(0, [10, 10.5, 0], 1));
  assert.ok(!inCubeFace(0, [10, 12, 0], 1));
});
