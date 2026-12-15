/**
 * GPU side of clustered forward lighting: the light storage buffer, the cluster grid and
 * index list, and the compute pass that builds each cluster's view-space bounds and culls
 * the lights into it. Mirrors `assignLights` in clusters.ts.
 */
import {
  CLUSTER_COUNT,
  CLUSTER_X,
  CLUSTER_Y,
  CLUSTER_Z,
  LIGHT_FLOATS,
  MAX_LIGHTS_PER_CLUSTER,
  packLights,
  type ClusterFrustum,
  type Light,
} from './clusters.ts';
import type { Mat4 } from './math.ts';

/** WGSL shared by the cull and shading shaders. */
export const CLUSTER_WGSL = /* wgsl */ `
const CLUSTER_X = ${CLUSTER_X}u;
const CLUSTER_Y = ${CLUSTER_Y}u;
const CLUSTER_Z = ${CLUSTER_Z}u;
const MAX_LIGHTS_PER_CLUSTER = ${MAX_LIGHTS_PER_CLUSTER}u;
struct Light {
  posRange: vec4f,   // xyz position, w range
  colorKind: vec4f,  // rgb colour * intensity, w: 0 point, 1 spot
  dirCos: vec4f,     // xyz direction, w cos(outer)
  extra: vec4f,      // x cos(inner)
};
`;

const CULL_WGSL = /* wgsl */ `
${CLUSTER_WGSL}
struct Cull {
  view: mat4x4f,
  frustum: vec4f,  // tanX, tanY, near, far
  count: vec4u,    // x: lights
};
@group(0) @binding(0) var<uniform> cull: Cull;
@group(0) @binding(1) var<storage, read> lights: array<Light>;
@group(0) @binding(2) var<storage, read_write> grid: array<vec2u>;
@group(0) @binding(3) var<storage, read_write> indices: array<u32>;
@group(0) @binding(4) var<storage, read_write> overflow: atomic<u32>;

fn sliceDepth(k: f32) -> f32 {
  return cull.frustum.z * pow(cull.frustum.w / cull.frustum.z, k / f32(CLUSTER_Z));
}

fn sphereAabb(c: vec3f, r: f32, lo: vec3f, hi: vec3f) -> bool {
  let d = max(max(lo - c, vec3f(0.0)), c - hi);
  return dot(d, d) <= r * r;
}

fn coneSphere(apex: vec3f, dir: vec3f, range: f32, cosA: f32, c: vec3f, r: f32) -> bool {
  let v = c - apex;
  let lenSq = dot(v, v);
  let along = dot(v, dir);
  let sinA = sqrt(max(1.0 - cosA * cosA, 0.0));
  let closest = cosA * sqrt(max(lenSq - along * along, 0.0)) - along * sinA;
  return !(closest > r || along > r + range || along < -r);
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let c = id.x;
  if (c >= CLUSTER_X * CLUSTER_Y * CLUSTER_Z) { return; }
  let x = c % CLUSTER_X;
  let y = (c / CLUSTER_X) % CLUSTER_Y;
  let z = c / (CLUSTER_X * CLUSTER_Y);

  // View-space bounds of the cluster (tile y counts from the top of the screen).
  let d0 = sliceDepth(f32(z));
  let d1 = sliceDepth(f32(z + 1u));
  let nx = vec2f(-1.0 + 2.0 * f32(x) / f32(CLUSTER_X), -1.0 + 2.0 * f32(x + 1u) / f32(CLUSTER_X));
  let ny = vec2f(1.0 - 2.0 * f32(y) / f32(CLUSTER_Y), 1.0 - 2.0 * f32(y + 1u) / f32(CLUSTER_Y));
  var lo = vec3f(1e30);
  var hi = vec3f(-1e30);
  for (var i = 0u; i < 8u; i++) {
    let d = select(d0, d1, (i & 1u) != 0u);
    let p = vec3f(nx[(i >> 1u) & 1u] * d * cull.frustum.x, ny[(i >> 2u) & 1u] * d * cull.frustum.y, -d);
    lo = min(lo, p);
    hi = max(hi, p);
  }
  let center = (lo + hi) * 0.5;
  let radius = length(hi - center);

  let offset = c * MAX_LIGHTS_PER_CLUSTER;
  var count = 0u;
  for (var i = 0u; i < cull.count.x; i++) {
    let l = lights[i];
    let p = (cull.view * vec4f(l.posRange.xyz, 1.0)).xyz;
    if (!sphereAabb(p, l.posRange.w, lo, hi)) { continue; }
    if (l.colorKind.w > 0.5) {
      let dir = (cull.view * vec4f(l.dirCos.xyz, 0.0)).xyz;
      if (!coneSphere(p, dir, l.posRange.w, l.dirCos.w, center, radius)) { continue; }
    }
    if (count < MAX_LIGHTS_PER_CLUSTER) {
      indices[offset + count] = i;
      count++;
    } else {
      atomicAdd(&overflow, 1u);
    }
  }
  grid[c] = vec2u(offset, count);
}
`;

export class ClusteredLights {
  private readonly device: GPUDevice;
  private readonly pipeline: GPUComputePipeline;
  private readonly cullBuffer: GPUBuffer;
  private readonly cullData = new ArrayBuffer(96);
  readonly gridBuffer: GPUBuffer;
  readonly indexBuffer: GPUBuffer;
  private readonly overflowBuffer: GPUBuffer;
  private readonly readback: GPUBuffer;
  private readingBack = false;
  lightBuffer: GPUBuffer;
  private capacity = 0;
  private cullGroup!: GPUBindGroup;
  /** Bind group for the shading pass (lights, grid, indices). */
  shadeGroup!: GPUBindGroup;
  readonly shadeLayout: GPUBindGroupLayout;
  count = 0;
  /** Light-cluster pairs dropped last time `readOverflow` resolved. */
  overflow = 0;

  constructor(device: GPUDevice) {
    this.device = device;
    const storage = (size: number, label: string, extra = 0) =>
      device.createBuffer({ label, size, usage: GPUBufferUsage.STORAGE | extra });
    this.cullBuffer = device.createBuffer({
      label: 'light-cull',
      size: 96,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.gridBuffer = storage(CLUSTER_COUNT * 8, 'light-grid', GPUBufferUsage.COPY_SRC);
    this.indexBuffer = storage(CLUSTER_COUNT * MAX_LIGHTS_PER_CLUSTER * 4, 'light-indices', GPUBufferUsage.COPY_SRC);
    this.overflowBuffer = storage(4, 'light-overflow', GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC);
    this.readback = device.createBuffer({
      label: 'light-overflow-readback',
      size: 4,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    this.shadeLayout = device.createBindGroupLayout({
      label: 'lights',
      entries: [0, 1, 2].map((binding) => ({
        binding,
        visibility: GPUShaderStage.FRAGMENT,
        buffer: { type: 'read-only-storage' as const },
      })),
    });
    const module = device.createShaderModule({ label: 'light-cull', code: CULL_WGSL });
    this.pipeline = device.createComputePipeline({
      label: 'light-cull',
      layout: 'auto',
      compute: { module, entryPoint: 'main' },
    });
    this.lightBuffer = this.allocate(64);
  }

  private allocate(capacity: number): GPUBuffer {
    this.capacity = capacity;
    const buffer = this.device.createBuffer({
      label: 'lights',
      size: capacity * LIGHT_FLOATS * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.cullGroup = this.device.createBindGroup({
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.cullBuffer } },
        { binding: 1, resource: { buffer } },
        { binding: 2, resource: { buffer: this.gridBuffer } },
        { binding: 3, resource: { buffer: this.indexBuffer } },
        { binding: 4, resource: { buffer: this.overflowBuffer } },
      ],
    });
    this.shadeGroup = this.device.createBindGroup({
      layout: this.shadeLayout,
      entries: [
        { binding: 0, resource: { buffer } },
        { binding: 1, resource: { buffer: this.gridBuffer } },
        { binding: 2, resource: { buffer: this.indexBuffer } },
      ],
    });
    return buffer;
  }

  /** Uploads this frame's lights (world space) and the camera the grid is built for. */
  prepare(lights: readonly Light[], view: Mat4, frustum: ClusterFrustum): void {
    if (lights.length > this.capacity) {
      this.lightBuffer.destroy();
      let cap = this.capacity;
      while (cap < lights.length) cap *= 2;
      this.lightBuffer = this.allocate(cap);
    }
    this.count = lights.length;
    if (lights.length)
      this.device.queue.writeBuffer(this.lightBuffer, 0, packLights(lights) as Float32Array<ArrayBuffer>);
    new Float32Array(this.cullData, 0, 16).set(view);
    new Float32Array(this.cullData, 64, 4).set([frustum.tanX, frustum.tanY, frustum.near, frustum.far]);
    new Uint32Array(this.cullData, 80, 4).set([lights.length, 0, 0, 0]);
    this.device.queue.writeBuffer(this.cullBuffer, 0, this.cullData);
  }

  /** Records the culling dispatch. */
  encode(encoder: GPUCommandEncoder): void {
    encoder.clearBuffer(this.overflowBuffer);
    const pass = encoder.beginComputePass({ label: 'light-cull' });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.cullGroup);
    pass.dispatchWorkgroups(Math.ceil(CLUSTER_COUNT / 64));
    pass.end();
    if (!this.readingBack) encoder.copyBufferToBuffer(this.overflowBuffer, 0, this.readback, 0, 4);
  }

  /** Reads back the overflow count of the last culled frame into `overflow` (debug, async). */
  async readOverflow(): Promise<number> {
    if (this.readingBack) return this.overflow;
    this.readingBack = true;
    try {
      await this.readback.mapAsync(GPUMapMode.READ);
      this.overflow = new Uint32Array(this.readback.getMappedRange())[0];
      this.readback.unmap();
    } finally {
      this.readingBack = false;
    }
    return this.overflow;
  }

  destroy(): void {
    for (const b of [
      this.lightBuffer,
      this.cullBuffer,
      this.gridBuffer,
      this.indexBuffer,
      this.overflowBuffer,
      this.readback,
    ])
      b.destroy();
  }
}
