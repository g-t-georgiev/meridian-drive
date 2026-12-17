/**
 * GPU side of GPU-driven rendering: the instance storage buffer, one visible-index list per
 * view, and the drawIndexedIndirect args the `cull` compute pass fills. One thread per
 * (instance, view) tests the instance's bounding sphere against the view's frustum planes and
 * appends it to its batch's list, bumping that batch's instance count. Views are the camera
 * and the shadow cascades; a sixth, CPU-written list serves probe captures (no culling).
 */
import {
  ARGS_U32,
  CULL_TEST_WGSL,
  CULL_VIEWS,
  CULL_WORKGROUP,
  frustumPlanes,
  INSTANCE_FLOATS,
  INSTANCE_WGSL,
} from './culling.ts';
import type { Mat4 } from './math.ts';

const BATCH_STRIDE = 256;
/** The capture list, after the culled views. */
export const CAPTURE_VIEW = CULL_VIEWS;

const CULL_WGSL = /* wgsl */ `
${INSTANCE_WGSL}
${CULL_TEST_WGSL}
struct Cull {
  planes: array<array<vec4f, 6>, ${CULL_VIEWS}>,
  counts: vec4u,  // instances, batches, list capacity
};
@group(0) @binding(0) var<uniform> cull: Cull;
@group(0) @binding(1) var<storage, read> instances: array<Instance>;
@group(0) @binding(2) var<storage, read> batchOffsets: array<u32>;
@group(0) @binding(3) var<storage, read_write> visible: array<u32>;
@group(0) @binding(4) var<storage, read_write> args: array<atomic<u32>>;

@compute @workgroup_size(${CULL_WORKGROUP})
fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let view = id.y;
  if (i >= cull.counts.x) { return; }
  let inst = instances[i];
  // Views after the camera are shadow cascades: no-shadow instances stay out of them.
  if (view > 0u && inst.info.y != 0u) { return; }
  if (!sphereVisible(cull.planes[view], inst.sphere.xyz, inst.sphere.w)) { return; }
  let b = inst.info.x;
  let slot = atomicAdd(&args[(view * cull.counts.y + b) * ARGS_U32 + 1u], 1u);
  visible[view * cull.counts.z + batchOffsets[b] + slot] = i;
}
`;

/** Bindings the vertex and fragment shaders use to reach their instance (group 1). */
export const DRAW_LIST_WGSL = /* wgsl */ `
${INSTANCE_WGSL}
@group(1) @binding(0) var<uniform> drawBatch: DrawBatch;
@group(1) @binding(1) var<storage, read> instances: array<Instance>;
@group(1) @binding(2) var<storage, read> visible: array<u32>;
`;

export interface BatchInput {
  indexCount: number;
  /** Instances in the batch. */
  count: number;
  /** Offset of the batch in each culled list. */
  offset: number;
  /** Instances drawn into probe captures, packed from `captureOffset` in the capture list. */
  captureOffset: number;
}

export class GpuCuller {
  private readonly device: GPUDevice;
  readonly layout: GPUBindGroupLayout;
  private readonly pipeline: GPUComputePipeline;
  private readonly cullBuffer: GPUBuffer;
  private readonly cullData = new ArrayBuffer(CULL_VIEWS * 96 + 16);
  private instanceCapacity = 0;
  private batchCapacity = 0;
  instanceBuffer!: GPUBuffer;
  private visibleBuffer!: GPUBuffer;
  argsBuffer!: GPUBuffer;
  private batchOffsetBuffer!: GPUBuffer;
  private batchBuffer!: GPUBuffer;
  private cullGroup!: GPUBindGroup;
  /** Group 1 of the PBR and shadow pipelines. */
  drawGroup!: GPUBindGroup;
  instanceCount = 0;
  /** False when the last `prepare` uploaded full lists instead. */
  private culling = true;
  batchCount = 0;
  private args = new Uint32Array(0);

  constructor(device: GPUDevice) {
    this.device = device;
    this.layout = device.createBindGroupLayout({
      label: 'draw-lists',
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 16 },
        },
        {
          binding: 1,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'read-only-storage' },
        },
        { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      ],
    });
    this.cullBuffer = device.createBuffer({
      label: 'cull',
      size: this.cullData.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const module = device.createShaderModule({ label: 'cull', code: CULL_WGSL });
    this.pipeline = device.createComputePipeline({
      label: 'cull',
      layout: 'auto',
      compute: { module, entryPoint: 'main' },
    });
    this.allocate(64, 16);
  }

  private allocate(instances: number, batches: number): void {
    for (const b of [
      this.instanceBuffer,
      this.visibleBuffer,
      this.argsBuffer,
      this.batchOffsetBuffer,
      this.batchBuffer,
    ])
      b?.destroy();
    this.instanceCapacity = instances;
    this.batchCapacity = batches;
    const d = this.device;
    const buffer = (label: string, size: number, usage: number) =>
      d.createBuffer({ label, size, usage: usage | GPUBufferUsage.COPY_DST });
    this.instanceBuffer = buffer('instances', instances * INSTANCE_FLOATS * 4, GPUBufferUsage.STORAGE);
    this.visibleBuffer = buffer('visible', (CULL_VIEWS + 1) * instances * 4, GPUBufferUsage.STORAGE);
    this.argsBuffer = buffer(
      'draw-args',
      CULL_VIEWS * batches * ARGS_U32 * 4,
      GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_SRC,
    );
    this.batchOffsetBuffer = buffer('batch-offsets', batches * 4, GPUBufferUsage.STORAGE);
    this.batchBuffer = buffer('draw-batches', (CULL_VIEWS + 1) * batches * BATCH_STRIDE, GPUBufferUsage.UNIFORM);
    this.cullGroup = d.createBindGroup({
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.cullBuffer } },
        { binding: 1, resource: { buffer: this.instanceBuffer } },
        { binding: 2, resource: { buffer: this.batchOffsetBuffer } },
        { binding: 3, resource: { buffer: this.visibleBuffer } },
        { binding: 4, resource: { buffer: this.argsBuffer } },
      ],
    });
    this.drawGroup = d.createBindGroup({
      layout: this.layout,
      entries: [
        { binding: 0, resource: { buffer: this.batchBuffer, size: 16 } },
        { binding: 1, resource: { buffer: this.instanceBuffer } },
        { binding: 2, resource: { buffer: this.visibleBuffer } },
      ],
    });
  }

  /**
   * Uploads this frame's instances (INSTANCE_FLOATS each, batch in `info.x`), batches, the
   * capture list and the view-projection of each culled view (camera first). With `all`
   * culling is skipped: the camera's list holds `every` instance (in batch order) and each
   * cascade's the batch's shadow `casters`.
   */
  prepare(
    instances: Float32Array<ArrayBuffer>,
    count: number,
    batches: readonly BatchInput[],
    captureList: Uint32Array<ArrayBuffer>,
    viewProjs: readonly Mat4[],
    all?: { every: Uint32Array<ArrayBuffer>; casters: readonly (readonly number[])[] },
  ): void {
    if (count > this.instanceCapacity || batches.length > this.batchCapacity) {
      let ic = this.instanceCapacity;
      while (ic < count) ic *= 2;
      let bc = this.batchCapacity;
      while (bc < batches.length) bc *= 2;
      this.allocate(ic, bc);
    }
    this.instanceCount = count;
    this.batchCount = batches.length;
    const q = this.device.queue;
    if (count) q.writeBuffer(this.instanceBuffer, 0, instances, 0, count * INSTANCE_FLOATS);
    if (captureList.length) q.writeBuffer(this.visibleBuffer, CAPTURE_VIEW * this.instanceCapacity * 4, captureList);
    if (!batches.length) return;
    // Args: index count per batch and view, instance counts zeroed for the atomics.
    const B = batches.length;
    this.args = new Uint32Array(CULL_VIEWS * B * ARGS_U32);
    const offsets = new Uint32Array(B);
    const entries = new Uint32Array(((CULL_VIEWS + 1) * B * BATCH_STRIDE) / 4);
    batches.forEach((b, i) => {
      offsets[i] = b.offset;
      for (let v = 0; v < CULL_VIEWS; v++) {
        this.args[(v * B + i) * ARGS_U32] = b.indexCount;
        if (all) this.args[(v * B + i) * ARGS_U32 + 1] = v === 0 ? b.count : all.casters[i].length;
        entries[((v * B + i) * BATCH_STRIDE) / 4] = v * this.instanceCapacity + b.offset;
      }
      entries[((CULL_VIEWS * B + i) * BATCH_STRIDE) / 4] = CAPTURE_VIEW * this.instanceCapacity + b.captureOffset;
    });
    q.writeBuffer(this.argsBuffer, 0, this.args);
    this.culling = !all;
    if (all) {
      const casters = new Uint32Array(all.every.length);
      batches.forEach((b, i) => casters.set(all.casters[i], b.offset));
      q.writeBuffer(this.visibleBuffer, 0, all.every);
      for (let v = 1; v < CULL_VIEWS; v++) q.writeBuffer(this.visibleBuffer, v * this.instanceCapacity * 4, casters);
    }
    q.writeBuffer(this.batchOffsetBuffer, 0, offsets);
    q.writeBuffer(this.batchBuffer, 0, entries);
    viewProjs.forEach((m, v) => new Float32Array(this.cullData, v * 96, 24).set(frustumPlanes(m).flat()));
    new Uint32Array(this.cullData, CULL_VIEWS * 96, 4).set([count, B, this.instanceCapacity, 0]);
    q.writeBuffer(this.cullBuffer, 0, this.cullData);
  }

  /** Records the cull dispatch for every view. */
  encode(encoder: GPUCommandEncoder): void {
    if (!this.culling || !this.instanceCount || !this.batchCount) return;
    const pass = encoder.beginComputePass({ label: 'cull' });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.cullGroup);
    pass.dispatchWorkgroups(Math.ceil(this.instanceCount / CULL_WORKGROUP), CULL_VIEWS);
    pass.end();
  }

  /** Dynamic offset of batch `batch`'s entry for `view` (CAPTURE_VIEW for captures). */
  batchOffset(view: number, batch: number): number {
    return (view * this.batchCount + batch) * BATCH_STRIDE;
  }

  /** Byte offset of the indirect args of `batch` in `view`. */
  argsOffset(view: number, batch: number): number {
    return (view * this.batchCount + batch) * ARGS_U32 * 4;
  }

  /** Reads back how many instances each view drew last frame (per batch), for stats. */
  async readVisible(): Promise<number[][]> {
    const B = this.batchCount;
    if (!B) return Array.from({ length: CULL_VIEWS }, () => []);
    const size = CULL_VIEWS * B * ARGS_U32 * 4;
    const read = this.device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const encoder = this.device.createCommandEncoder();
    encoder.copyBufferToBuffer(this.argsBuffer, 0, read, 0, size);
    this.device.queue.submit([encoder.finish()]);
    await read.mapAsync(GPUMapMode.READ);
    const a = new Uint32Array(read.getMappedRange().slice(0));
    read.destroy();
    return Array.from({ length: CULL_VIEWS }, (_, v) =>
      Array.from({ length: B }, (_, b) => a[(v * B + b) * ARGS_U32 + 1]),
    );
  }

  destroy(): void {
    for (const b of [
      this.instanceBuffer,
      this.visibleBuffer,
      this.argsBuffer,
      this.batchOffsetBuffer,
      this.batchBuffer,
      this.cullBuffer,
    ])
      b.destroy();
  }
}
