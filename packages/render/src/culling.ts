/**
 * GPU-driven culling, CPU side: frustum planes from a view-projection matrix, the sphere
 * test, grouping draws into instanced batches, and the indirect-args layout. The compute
 * shader in cull-pass.ts runs the same plane test from the same constants (CULL_WGSL); the
 * functions here are its reference and what the tests check.
 */
import type { Mat4, Vec3 } from './math.ts';

/** Floats per instance in the instance storage buffer (see INSTANCE_WGSL). */
export const INSTANCE_FLOATS = 72;
/** u32s per drawIndexedIndirect record: indexCount, instanceCount, firstIndex, baseVertex, firstInstance. */
export const ARGS_U32 = 5;
/** Culled views: the camera, then one per shadow cascade. */
export const CULL_VIEWS = 5;
export const CULL_WORKGROUP = 64;

/** A plane a*x + b*y + c*z + d = 0 with a unit normal pointing into the frustum. */
export type Plane = [number, number, number, number];

/**
 * The six frustum planes (left, right, bottom, top, near, far) of a column-major
 * view-projection with WebGPU's 0..1 clip depth (Gribb and Hartmann), normalised.
 */
export function frustumPlanes(m: Mat4): Plane[] {
  const row = (r: number): Plane => [m[r], m[4 + r], m[8 + r], m[12 + r]];
  const [r0, r1, r2, r3] = [row(0), row(1), row(2), row(3)];
  const add = (a: Plane, b: Plane, s: number): Plane => [
    a[0] + s * b[0],
    a[1] + s * b[1],
    a[2] + s * b[2],
    a[3] + s * b[3],
  ];
  const planes = [add(r3, r0, 1), add(r3, r0, -1), add(r3, r1, 1), add(r3, r1, -1), r2, add(r3, r2, -1)];
  return planes.map((p) => {
    const len = Math.hypot(p[0], p[1], p[2]) || 1;
    return [p[0] / len, p[1] / len, p[2] / len, p[3] / len];
  });
}

export type SphereResult = 'outside' | 'intersecting' | 'inside';

/** Classifies a sphere against the frustum. The GPU drops only 'outside'. */
export function sphereVsFrustum(planes: readonly Plane[], center: Vec3, radius: number): SphereResult {
  let inside = true;
  for (const p of planes) {
    const d = p[0] * center[0] + p[1] * center[1] + p[2] * center[2] + p[3];
    if (d < -radius) return 'outside';
    if (d < radius) inside = false;
  }
  return inside ? 'inside' : 'intersecting';
}

/** World-space bounding sphere of a local sphere under a world matrix (max axis scale). */
export function transformSphere(world: Mat4, center: Vec3, radius: number): [Vec3, number] {
  const c: Vec3 = [
    world[0] * center[0] + world[4] * center[1] + world[8] * center[2] + world[12],
    world[1] * center[0] + world[5] * center[1] + world[9] * center[2] + world[13],
    world[2] * center[0] + world[6] * center[1] + world[10] * center[2] + world[14],
  ];
  const s = Math.max(
    Math.hypot(world[0], world[1], world[2]),
    Math.hypot(world[4], world[5], world[6]),
    Math.hypot(world[8], world[9], world[10]),
  );
  return [c, radius * s];
}

/** Local bounding sphere of positions (centre of the box, radius to its farthest point). */
export function boundingSphere(positions: ArrayLike<number>): [Vec3, number] {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) {
    min[i % 3] = Math.min(min[i % 3], positions[i]);
    max[i % 3] = Math.max(max[i % 3], positions[i]);
  }
  if (!(min[0] <= max[0])) return [[0, 0, 0], 0];
  const c: Vec3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  let r2 = 0;
  for (let i = 0; i < positions.length; i += 3)
    r2 = Math.max(r2, (positions[i] - c[0]) ** 2 + (positions[i + 1] - c[1]) ** 2 + (positions[i + 2] - c[2]) ** 2);
  return [c, Math.sqrt(r2)];
}

/** Draws of one key (a mesh primitive, which carries its material) become one instanced batch. */
export interface Batch<K> {
  key: K;
  /** Instance indices, in submission order. */
  instances: number[];
  /** Index of the batch's first slot in a view's visible list. */
  offset: number;
}

/** Groups instance keys into batches in first-seen order; offsets pack the batches back to back. */
export function buildBatches<K>(keys: readonly K[]): Batch<K>[] {
  const byKey = new Map<K, Batch<K>>();
  keys.forEach((key, i) => {
    let b = byKey.get(key);
    if (!b) byKey.set(key, (b = { key, instances: [], offset: 0 }));
    b.instances.push(i);
  });
  let offset = 0;
  return [...byKey.values()].map((b) => {
    b.offset = offset;
    offset += b.instances.length;
    return b;
  });
}

/** The indirect args of a batch before culling: its index count and zero instances. */
export function writeArgs(out: Uint32Array, record: number, indexCount: number): void {
  out.set([indexCount, 0, 0, 0, 0], record * ARGS_U32);
}

/**
 * Reference cull of one view: per batch, the visible instances (the GPU appends them in an
 * arbitrary order; compare as sets). For a shadow cascade pass `casts` (per instance): the
 * instances that cast no shadow are left out, as the cull shader does for views after the camera.
 */
export function cullReference<K>(
  batches: readonly Batch<K>[],
  spheres: readonly { center: Vec3; radius: number }[],
  planes: readonly Plane[],
  casts?: readonly boolean[],
): number[][] {
  return batches.map((b) =>
    b.instances.filter(
      (i) => (!casts || casts[i]) && sphereVsFrustum(planes, spheres[i].center, spheres[i].radius) !== 'outside',
    ),
  );
}

/** Per-instance data the vertex and fragment shaders read (INSTANCE_FLOATS floats). */
export const INSTANCE_WGSL = /* wgsl */ `
struct Instance {
  model: mat4x4f,
  normalMatrix: mat4x4f,
  baseColor: vec4f,
  emissive: vec4f,
  // x metallic, y roughness, z clearcoat, w clearcoat roughness
  surface: vec4f,
  // x normal scale, y occlusion strength
  maps: vec4f,
  // xyz world-space bounding-sphere centre, w radius
  sphere: vec4f,
  // x batch, y 1 = casts no shadow
  info: vec4u,
  // Last frame's model matrix, relative to this frame's origin (motion vectors for TAA).
  prevModel: mat4x4f,
};
// Where this draw's visible instance indices start in the visible list.
struct DrawBatch { offset: u32, view: u32, _pad: vec2u };
`;

/** The plane test the cull shader runs (sphereVsFrustum, minus the 'inside' case). */
export const CULL_TEST_WGSL = /* wgsl */ `
const CULL_VIEWS = ${CULL_VIEWS}u;
const ARGS_U32 = ${ARGS_U32}u;
fn sphereVisible(planes: array<vec4f, 6>, c: vec3f, r: f32) -> bool {
  for (var i = 0u; i < 6u; i++) {
    if (dot(planes[i].xyz, c) + planes[i].w < -r) { return false; }
  }
  return true;
}
`;

/** Frame-graph name of the visible lists and indirect args the cull pass writes. */
export const DRAW_LISTS = 'draw-lists';

interface GraphLike {
  addPass(pass: { name: string; writes: string[]; execute(ctx: { encoder: GPUCommandEncoder }): void }): unknown;
}

/** Declares the cull compute pass; the shadow and opaque passes read DRAW_LISTS after it. */
export function addCullPass(graph: GraphLike, cull: (encoder: GPUCommandEncoder) => void): void {
  graph.addPass({ name: 'cull', writes: [DRAW_LISTS], execute: (ctx) => cull(ctx.encoder) });
}
