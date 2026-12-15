/**
 * Clustered forward lighting, CPU side: the light format, the froxel grid (screen tiles x
 * exponential depth slices), cluster bounds, the light-vs-cluster tests and a reference
 * implementation of the assignment that the compute shader in light-pass.ts mirrors. The
 * constants here are interpolated into the WGSL, so both sides agree by construction.
 */
import type { Mat4, Vec3 } from './math.ts';

export const CLUSTER_X = 16;
export const CLUSTER_Y = 9;
export const CLUSTER_Z = 24;
export const CLUSTER_COUNT = CLUSTER_X * CLUSTER_Y * CLUSTER_Z;
/** Lights a cluster can hold; the rest are dropped and counted as overflow. */
export const MAX_LIGHTS_PER_CLUSTER = 64;
/** Floats per light in the storage buffer (4 x vec4). */
export const LIGHT_FLOATS = 16;

export interface PointLight {
  kind: 'point';
  position: Vec3;
  /** Linear RGB. */
  color: Vec3;
  /** Luminous intensity scale: radiance at 1 m is color * intensity. */
  intensity: number;
  /** Distance where the light fades to zero (smooth window). */
  range: number;
}

export interface SpotLight extends Omit<PointLight, 'kind'> {
  kind: 'spot';
  /** Unit direction the spot points in. */
  direction: Vec3;
  /** Half-angles in radians: full intensity inside `inner`, none outside `outer`. */
  innerAngle: number;
  outerAngle: number;
}

export type Light = PointLight | SpotLight;

/**
 * Packs lights for the GPU: position + range, colour * intensity + kind (0 point, 1 spot),
 * direction + cos(outer), cos(inner).
 */
export function packLights(
  lights: readonly Light[],
  out = new Float32Array(lights.length * LIGHT_FLOATS),
): Float32Array {
  lights.forEach((l, i) => {
    const o = i * LIGHT_FLOATS;
    out.set([...l.position, l.range], o);
    out.set(
      [l.color[0] * l.intensity, l.color[1] * l.intensity, l.color[2] * l.intensity, l.kind === 'spot' ? 1 : 0],
      o + 4,
    );
    if (l.kind === 'spot') {
      out.set([...l.direction, Math.cos(l.outerAngle)], o + 8);
      out.set([Math.cos(l.innerAngle), 0, 0, 0], o + 12);
    } else {
      out.set([0, 0, -1, -1, -1, 0, 0, 0], o + 8);
    }
  });
  return out;
}

/** What the grid needs from the camera. */
export interface ClusterFrustum {
  tanX: number;
  tanY: number;
  near: number;
  /** Lights beyond this view depth are not clustered. */
  far: number;
}

/** Depth slice of a view depth (exponential slicing); -1 outside [near, far]. */
export function depthSlice(depth: number, near: number, far: number): number {
  if (depth < near || depth > far) return -1;
  return Math.min(CLUSTER_Z - 1, Math.floor((Math.log(depth / near) / Math.log(far / near)) * CLUSTER_Z));
}

/** View depth where slice `k` starts (k = CLUSTER_Z gives `far`). */
export function sliceDepth(k: number, near: number, far: number): number {
  return near * (far / near) ** (k / CLUSTER_Z);
}

/** Linear cluster index; tile y counts from the top of the screen. */
export function clusterIndex(x: number, y: number, z: number): number {
  return x + y * CLUSTER_X + z * CLUSTER_X * CLUSTER_Y;
}

/** The cluster a pixel at normalised screen position (0..1, y down) and view depth falls in. */
export function clusterAt(u: number, v: number, depth: number, f: ClusterFrustum): number {
  const z = depthSlice(depth, f.near, f.far);
  if (z < 0) return -1;
  const x = Math.min(CLUSTER_X - 1, Math.max(0, Math.floor(u * CLUSTER_X)));
  const y = Math.min(CLUSTER_Y - 1, Math.max(0, Math.floor(v * CLUSTER_Y)));
  return clusterIndex(x, y, z);
}

export interface Aabb {
  min: Vec3;
  max: Vec3;
}

/** View-space bounds (camera looks down -Z) of a cluster. */
export function clusterAabb(x: number, y: number, z: number, f: ClusterFrustum): Aabb {
  const d0 = sliceDepth(z, f.near, f.far);
  const d1 = sliceDepth(z + 1, f.near, f.far);
  const nx0 = -1 + (2 * x) / CLUSTER_X,
    nx1 = -1 + (2 * (x + 1)) / CLUSTER_X;
  const ny0 = 1 - (2 * y) / CLUSTER_Y,
    ny1 = 1 - (2 * (y + 1)) / CLUSTER_Y;
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const d of [d0, d1])
    for (const nx of [nx0, nx1])
      for (const ny of [ny0, ny1]) {
        const p = [nx * d * f.tanX, ny * d * f.tanY, -d];
        for (let k = 0; k < 3; k++) {
          min[k] = Math.min(min[k], p[k]);
          max[k] = Math.max(max[k], p[k]);
        }
      }
  return { min, max };
}

export function sphereIntersectsAabb(center: Vec3, radius: number, box: Aabb): boolean {
  let d2 = 0;
  for (let k = 0; k < 3; k++) {
    const v = Math.max(box.min[k] - center[k], 0, center[k] - box.max[k]);
    d2 += v * v;
  }
  return d2 <= radius * radius;
}

/**
 * Cone vs sphere (Wronski): is any of the sphere inside the cone of `angle` and length
 * `range` from `apex` along unit `dir`?
 */
export function coneIntersectsSphere(
  apex: Vec3,
  dir: Vec3,
  range: number,
  angle: number,
  center: Vec3,
  radius: number,
): boolean {
  const v: Vec3 = [center[0] - apex[0], center[1] - apex[1], center[2] - apex[2]];
  const lenSq = v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
  const along = v[0] * dir[0] + v[1] * dir[1] + v[2] * dir[2];
  const closest = Math.cos(angle) * Math.sqrt(Math.max(lenSq - along * along, 0)) - along * Math.sin(angle);
  return !(closest > radius || along > radius + range || along < -radius);
}

/** A light against a cluster's bounds, both in view space. */
export function lightIntersectsAabb(light: Light, box: Aabb): boolean {
  if (!sphereIntersectsAabb(light.position, light.range, box)) return false;
  if (light.kind !== 'spot') return true;
  const center: Vec3 = [0, 1, 2].map((k) => (box.min[k] + box.max[k]) / 2) as Vec3;
  const radius = Math.hypot(box.max[0] - center[0], box.max[1] - center[1], box.max[2] - center[2]);
  return coneIntersectsSphere(light.position, light.direction, light.range, light.outerAngle, center, radius);
}

/** Moves a world-space light into view space. */
export function lightToView(light: Light, view: Mat4): Light {
  const p = light.position;
  const position: Vec3 = [0, 1, 2].map(
    (r) => view[r] * p[0] + view[4 + r] * p[1] + view[8 + r] * p[2] + view[12 + r],
  ) as Vec3;
  if (light.kind !== 'spot') return { ...light, position };
  const d = light.direction;
  const direction = [0, 1, 2].map((r) => view[r] * d[0] + view[4 + r] * d[1] + view[8 + r] * d[2]) as Vec3;
  return { ...light, position, direction };
}

export interface ClusterAssignment {
  /** Per cluster: offset into `indices` and count. */
  grid: Uint32Array;
  indices: Uint32Array;
  /** Light-cluster pairs dropped because a cluster was full. */
  overflow: number;
}

/**
 * Reference assignment of view-space lights to clusters, identical to the compute shader:
 * each cluster owns `MAX_LIGHTS_PER_CLUSTER` index slots at offset cluster * max.
 */
export function assignLights(viewLights: readonly Light[], f: ClusterFrustum): ClusterAssignment {
  const grid = new Uint32Array(CLUSTER_COUNT * 2);
  const indices = new Uint32Array(CLUSTER_COUNT * MAX_LIGHTS_PER_CLUSTER);
  let overflow = 0;
  for (let z = 0; z < CLUSTER_Z; z++)
    for (let y = 0; y < CLUSTER_Y; y++)
      for (let x = 0; x < CLUSTER_X; x++) {
        const c = clusterIndex(x, y, z);
        const box = clusterAabb(x, y, z, f);
        const offset = c * MAX_LIGHTS_PER_CLUSTER;
        let count = 0;
        viewLights.forEach((l, i) => {
          if (!lightIntersectsAabb(l, box)) return;
          if (count < MAX_LIGHTS_PER_CLUSTER) indices[offset + count++] = i;
          else overflow++;
        });
        grid[c * 2] = offset;
        grid[c * 2 + 1] = count;
      }
  return { grid, indices, overflow };
}

/** Frame-graph name of the imported light-grid resource (cluster offsets/counts + indices). */
export const LIGHT_GRID = 'light-grid';

interface GraphLike {
  addPass(pass: { name: string; writes: string[]; execute(ctx: { encoder: GPUCommandEncoder }): void }): unknown;
}

/** Declares the light-culling compute pass; passes reading `LIGHT_GRID` run after it. */
export function addLightCullPass(graph: GraphLike, cull: (encoder: GPUCommandEncoder) => void): void {
  graph.addPass({ name: 'light-cull', writes: [LIGHT_GRID], execute: (ctx) => cull(ctx.encoder) });
}
