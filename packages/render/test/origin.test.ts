import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import {
  cameraFrustum,
  CascadeCache,
  cullReference,
  frustumPlanes,
  fromTRS,
  lookAt,
  mat4,
  perspective,
  quatFromAxisAngle,
  relativeCamera,
  relativeModel,
  relativeView,
  toF32,
  transformSphere,
  viewProjection,
  type Camera,
  type Mat4,
  type Vec3,
} from '../src/index.ts';

const f = Math.fround;
/** m * (p, 1) in doubles. */
const apply = (m: Mat4, p: Vec3, w = 1): [number, number, number, number] =>
  [0, 1, 2, 3].map((r) => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r] * w) as never;
/** The same in f32, as a vertex shader does it: f32 inputs, f32 rounding after every step. */
const applyF32 = (m: Mat4, p: Vec3): [number, number, number, number] =>
  [0, 1, 2, 3].map((r) =>
    f(f(f(f(m[r] * f(p[0])) + f(m[4 + r] * f(p[1]))) + f(m[8 + r] * f(p[2]))) + m[12 + r]),
  ) as never;

const far: Vec3 = [40000.37, 12.5, -39999.81];
const camera = (position: Vec3, target: Vec3): Camera => ({
  position,
  view: lookAt(mat4(), position, target, [0, 1, 0]),
  proj: perspective(mat4(), Math.PI / 3, 16 / 9, 0.1, 2000),
});

test('a vertex 40 km out keeps sub-millimetre precision relative to the camera', () => {
  const cam = camera(far, [far[0] + 5, far[1] - 1, far[2] - 8]);
  const model = fromTRS(mat4(), [40003.2101, 11.75, -40001.0553], quatFromAxisAngle([0, 1, 0], 0.7), [1, 1, 1]);
  let worst = 0;
  let naive = 0;
  for (const v of [
    [0.41, 0.2, -0.33],
    [-0.9, 1.1, 2.05],
    [1.7, -0.25, 0.6],
  ] as Vec3[]) {
    const exact = apply(model, v)
      .slice(0, 3)
      .map((x, i) => x - far[i]);
    // Camera-relative: the model matrix loses the origin in doubles, then becomes f32.
    const gpu = applyF32(toF32(relativeModel(mat4(), model, far)), v);
    for (let i = 0; i < 3; i++) worst = Math.max(worst, Math.abs(gpu[i] - exact[i]));
    // What the GPU used to get: world positions in f32.
    const world = applyF32(toF32(model), v);
    for (let i = 0; i < 3; i++) naive = Math.max(naive, Math.abs(world[i] - f(far[i]) - exact[i]));
  }
  assert.ok(worst < 1e-5, `camera-relative error ${worst} m`);
  assert.ok(naive > 1e-3, `the f32 world path really loses millimetres (${naive} m)`);

  // The camera itself: at the origin, the view keeps only its rotation.
  const rel = relativeCamera(cam, far);
  assert.deepEqual(rel.position, [0, 0, 0]);
  for (const i of [12, 13, 14]) assert.ok(Math.abs(rel.view[i]) < 1e-9);
  // Clip space through the f32 matrices matches the exact double chain.
  const vp = toF32(viewProjection(rel));
  const v: Vec3 = [0.41, 0.2, -0.33];
  const exact = apply(viewProjection(cam), apply(model, v).slice(0, 3) as Vec3);
  const local = applyF32(toF32(relativeModel(mat4(), model, far)), v);
  const clip = applyF32(vp, local.slice(0, 3) as Vec3);
  for (let i = 0; i < 2; i++) assert.ok(Math.abs(clip[i] / clip[3] - exact[i] / exact[3]) < 1e-5, `ndc ${i}`);
});

test('culling far from the origin matches the same scene at the origin', () => {
  const offset: Vec3 = [40000, 0, -40000];
  const spheres: { model: Mat4; center: Vec3; radius: number }[] = [];
  for (let i = 0; i < 400; i++) {
    const t: Vec3 = [((i * 37) % 200) - 100, (i % 7) * 0.5, ((i * 53) % 200) - 100];
    spheres.push({ model: fromTRS(mat4(), t, [0, 0, 0, 1], [1, 1, 1]), center: [0, 0.5, 0], radius: 0.9 });
  }
  const shift = (m: Mat4) => relativeModel(mat4(), m, offset.map((x) => -x) as Vec3);
  const near = camera([3, 2, 10], [0, 1, -20]);
  const farCam = camera([3 + offset[0], 2, 10 + offset[2]], [offset[0], 1, -20 + offset[2]]);
  const batches = [{ key: 0, instances: spheres.map((_, i) => i), offset: 0 }];

  const reference = cullReference(
    batches,
    spheres.map((s) => {
      const [center, radius] = transformSphere(s.model, s.center, s.radius);
      return { center, radius };
    }),
    frustumPlanes(viewProjection(near)),
  );
  // As the renderer does it: models and view relative to the far camera, then f32.
  const origin = farCam.position;
  const relative = cullReference(
    batches,
    spheres.map((s) => {
      const [center, radius] = transformSphere(
        toF32(relativeModel(mat4(), shift(s.model), origin)),
        s.center,
        s.radius,
      );
      return { center, radius };
    }),
    frustumPlanes(toF32(viewProjection(relativeCamera(farCam, origin)))),
  );
  assert.ok(reference[0].length > 20 && reference[0].length < 400, `visible ${reference[0].length}`);
  assert.deepEqual(relative, reference);
});

test('shadow cascades fitted in world space map camera-relative points exactly', () => {
  const cam = camera(far, [far[0] + 30, 0, far[2] - 40]);
  const cascades = new CascadeCache().update(cameraFrustum(cam), [0.3, 0.8, 0.2]).cascades;
  assert.ok(cascades.length > 1);
  for (const c of cascades) {
    const rel = toF32(relativeView(mat4(), c.viewProj, far));
    for (const p of [[far[0] + 4.2, 1.3, far[2] - 7.9], c.sphere.center] as Vec3[]) {
      const exact = apply(c.viewProj, p);
      const gpu = applyF32(rel, p.map((x, i) => x - far[i]) as Vec3);
      // Light clip x, y in -1..1 across 2 * radius metres; depth 0..1. 1e-5 is well under a texel.
      for (let i = 0; i < 3; i++)
        assert.ok(Math.abs(gpu[i] - exact[i]) < 1e-5, `cascade axis ${i}: ${gpu[i]} vs ${exact[i]}`);
    }
  }
});
