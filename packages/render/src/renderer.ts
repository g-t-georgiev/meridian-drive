/**
 * The renderer core: PBR forward shading of glTF models under a sun and an analytic sky,
 * 4x MSAA, ACES tonemapping. It renders into any texture view, so the same code draws to
 * a canvas in the browser and to an offscreen texture in headless tests.
 *
 * Next steps per the plan: frame graph, clustered lights, cascaded shadows, reflection
 * probes, GPU culling with indirect draws.
 */
import { inverseViewProjection, viewProjection, type Camera } from './camera.ts';
import type { GltfAsset, Material } from './gltf.ts';
import { invert, mat4, normalize, type Mat4, type Vec3 } from './math.ts';
import { PBR_WGSL, SKY_WGSL } from './shaders.ts';

export interface Environment {
  /** Direction towards the sun. */
  sunDirection: Vec3;
  /** Sun radiance (linear RGB). */
  sunColor: Vec3;
  skyZenith: Vec3;
  skyHorizon: Vec3;
  ground: Vec3;
  exposure: number;
}

/** Late-afternoon Los Angeles, roughly. */
export const DEFAULT_ENVIRONMENT: Environment = {
  sunDirection: normalize([0.5, 0.55, 0.65]),
  sunColor: [3.2, 2.9, 2.5],
  skyZenith: [0.18, 0.32, 0.6],
  skyHorizon: [0.65, 0.68, 0.72],
  ground: [0.12, 0.11, 0.1],
  exposure: 1.0,
};

interface GpuPrimitive {
  position: GPUBuffer;
  normal: GPUBuffer;
  index: GPUBuffer;
  indexFormat: GPUIndexFormat;
  count: number;
  material: Material;
}

/** A glTF asset uploaded to the GPU. Draw it with world matrices from `worldMatrices`. */
export interface Model {
  asset: GltfAsset;
  /** Per mesh, its primitives. */
  meshes: GpuPrimitive[][];
  destroy(): void;
}

export interface DrawItem {
  model: Model;
  /** World matrix per node (index = node index). */
  matrices: Mat4[];
}

const FRAME_FLOATS = 16 * 2 + 4 * 7;
const DRAW_FLOATS = 16 * 2 + 4 * 3;
const DRAW_STRIDE = 256;

export class Renderer {
  readonly device: GPUDevice;
  readonly format: GPUTextureFormat;
  readonly sampleCount: number;
  environment: Environment = { ...DEFAULT_ENVIRONMENT };
  private readonly pbr: GPURenderPipeline;
  private readonly sky: GPURenderPipeline;
  private readonly frameBuffer: GPUBuffer;
  private readonly frameGroup: GPUBindGroup;
  private readonly drawLayout: GPUBindGroupLayout;
  private drawBuffer: GPUBuffer;
  private drawGroup: GPUBindGroup;
  private drawCapacity = 0;
  private color?: GPUTexture;
  private depth?: GPUTexture;
  private readonly frameData = new Float32Array(FRAME_FLOATS);
  private drawData = new Float32Array(0);
  private readonly scratch = mat4();

  constructor(device: GPUDevice, format: GPUTextureFormat, options: { sampleCount?: number } = {}) {
    this.device = device;
    this.format = format;
    this.sampleCount = options.sampleCount ?? 4;

    const frameLayout = device.createBindGroupLayout({
      label: 'frame',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      ],
    });
    this.drawLayout = device.createBindGroupLayout({
      label: 'draw',
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: DRAW_FLOATS * 4 },
        },
      ],
    });
    this.frameBuffer = device.createBuffer({
      label: 'frame',
      size: FRAME_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.frameGroup = device.createBindGroup({
      layout: frameLayout,
      entries: [{ binding: 0, resource: { buffer: this.frameBuffer } }],
    });
    [this.drawBuffer, this.drawGroup] = this.allocateDraws(64);

    const multisample = { count: this.sampleCount };
    const pbrModule = device.createShaderModule({ label: 'pbr', code: PBR_WGSL });
    this.pbr = device.createRenderPipeline({
      label: 'pbr',
      layout: device.createPipelineLayout({ bindGroupLayouts: [frameLayout, this.drawLayout] }),
      vertex: {
        module: pbrModule,
        entryPoint: 'vs',
        buffers: [
          { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
          { arrayStride: 12, attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x3' }] },
        ],
      },
      fragment: { module: pbrModule, entryPoint: 'fs', targets: [{ format }] },
      primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      multisample,
    });
    const skyModule = device.createShaderModule({ label: 'sky', code: SKY_WGSL });
    this.sky = device.createRenderPipeline({
      label: 'sky',
      layout: device.createPipelineLayout({ bindGroupLayouts: [frameLayout] }),
      vertex: { module: skyModule, entryPoint: 'vs' },
      fragment: { module: skyModule, entryPoint: 'fs', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less-equal' },
      multisample,
    });
  }

  private allocateDraws(capacity: number): [GPUBuffer, GPUBindGroup] {
    this.drawCapacity = capacity;
    this.drawData = new Float32Array((capacity * DRAW_STRIDE) / 4);
    const buffer = this.device.createBuffer({
      label: 'draws',
      size: capacity * DRAW_STRIDE,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const group = this.device.createBindGroup({
      layout: this.drawLayout,
      entries: [{ binding: 0, resource: { buffer, size: DRAW_FLOATS * 4 } }],
    });
    return [buffer, group];
  }

  /** Uploads a glTF asset's meshes. */
  createModel(asset: GltfAsset): Model {
    const buffers: GPUBuffer[] = [];
    const upload = (data: ArrayBufferView, usage: number): GPUBuffer => {
      const size = Math.max(4, (data.byteLength + 3) & ~3);
      const b = this.device.createBuffer({ size, usage: usage | GPUBufferUsage.COPY_DST, mappedAtCreation: true });
      new Uint8Array(b.getMappedRange()).set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      b.unmap();
      buffers.push(b);
      return b;
    };
    const meshes = asset.meshes.map((m) =>
      m.primitives.map((p): GpuPrimitive => ({
        position: upload(p.positions, GPUBufferUsage.VERTEX),
        normal: upload(p.normals, GPUBufferUsage.VERTEX),
        index: upload(p.indices, GPUBufferUsage.INDEX),
        indexFormat: p.indices instanceof Uint32Array ? 'uint32' : 'uint16',
        count: p.indices.length,
        material: asset.materials[p.material],
      })),
    );
    return { asset, meshes, destroy: () => buffers.forEach((b) => b.destroy()) };
  }

  private targets(width: number, height: number): void {
    if (this.depth && this.depth.width === width && this.depth.height === height) return;
    this.color?.destroy();
    this.depth?.destroy();
    if (this.sampleCount > 1) {
      this.color = this.device.createTexture({
        size: [width, height],
        format: this.format,
        sampleCount: this.sampleCount,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
    }
    this.depth = this.device.createTexture({
      size: [width, height],
      format: 'depth24plus',
      sampleCount: this.sampleCount,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
  }

  /** Draws one frame into `target` (a canvas's current texture or an offscreen texture). */
  render(target: GPUTexture, camera: Camera, items: DrawItem[]): void {
    const { width, height } = target;
    this.targets(width, height);
    this.writeFrame(camera);

    let draws = 0;
    for (const item of items)
      for (const n of item.model.asset.nodes) if (n.mesh !== undefined) draws += item.model.meshes[n.mesh].length;
    if (draws > this.drawCapacity) {
      this.drawBuffer.destroy();
      [this.drawBuffer, this.drawGroup] = this.allocateDraws(Math.max(draws, this.drawCapacity * 2));
    }

    const encoder = this.device.createCommandEncoder({ label: 'frame' });
    const view = target.createView();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        this.color
          ? {
              view: this.color.createView(),
              resolveTarget: view,
              loadOp: 'clear',
              storeOp: 'discard',
              clearValue: [0, 0, 0, 1],
            }
          : { view, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] },
      ],
      depthStencilAttachment: {
        view: this.depth!.createView(),
        depthLoadOp: 'clear',
        depthStoreOp: 'discard',
        depthClearValue: 1,
      },
    });

    pass.setPipeline(this.pbr);
    pass.setBindGroup(0, this.frameGroup);
    let slot = 0;
    for (const item of items) {
      const nodes = item.model.asset.nodes;
      for (let ni = 0; ni < nodes.length; ni++) {
        const mesh = nodes[ni].mesh;
        const world = item.matrices[ni];
        if (mesh === undefined || !world) continue;
        for (const prim of item.model.meshes[mesh]) {
          this.writeDraw(slot, world, prim.material);
          pass.setBindGroup(1, this.drawGroup, [slot * DRAW_STRIDE]);
          pass.setVertexBuffer(0, prim.position);
          pass.setVertexBuffer(1, prim.normal);
          pass.setIndexBuffer(prim.index, prim.indexFormat);
          pass.drawIndexed(prim.count);
          slot++;
        }
      }
    }
    // Sky last: it only fills pixels nothing else covered (depth test at the far plane).
    pass.setPipeline(this.sky);
    pass.setBindGroup(0, this.frameGroup);
    pass.draw(3);
    pass.end();

    if (slot) this.device.queue.writeBuffer(this.drawBuffer, 0, this.drawData, 0, (slot * DRAW_STRIDE) / 4);
    this.device.queue.submit([encoder.finish()]);
  }

  private writeFrame(camera: Camera): void {
    const f = this.frameData;
    const e = this.environment;
    f.set(viewProjection(camera, this.scratch), 0);
    f.set(inverseViewProjection(camera, this.scratch), 16);
    const sun = normalize(e.sunDirection);
    const vec4 = (o: number, v: Vec3, w = 0) => f.set([v[0], v[1], v[2], w], o);
    vec4(32, camera.position, 1);
    vec4(36, sun);
    vec4(40, e.sunColor);
    vec4(44, e.skyZenith);
    vec4(48, e.skyHorizon);
    vec4(52, e.ground);
    f.set([e.exposure, 0, 0, 0], 56);
    this.device.queue.writeBuffer(this.frameBuffer, 0, f);
  }

  private writeDraw(slot: number, world: Mat4, m: Material): void {
    const o = (slot * DRAW_STRIDE) / 4;
    const d = this.drawData;
    d.set(world, o);
    // Normal matrix = inverse transpose of the model matrix.
    const inv = invert(this.scratch, world) ?? world;
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) d[o + 16 + c * 4 + r] = inv[r * 4 + c];
    d.set(m.baseColor, o + 32);
    d.set([m.emissive[0], m.emissive[1], m.emissive[2], 0], o + 36);
    d.set([m.metallic, m.roughness, m.clearcoat, m.clearcoatRoughness], o + 40);
  }

  destroy(): void {
    this.color?.destroy();
    this.depth?.destroy();
    this.frameBuffer.destroy();
    this.drawBuffer.destroy();
  }
}
