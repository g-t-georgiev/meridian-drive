/**
 * GPU side of the sun's cascaded shadows: the depth32float 2D-array map (one layer per
 * cascade), the depth-only pipeline with slope-scaled bias, per-cascade light matrices, and
 * the comparison sampler the PBR shader filters with (PCF).
 */
import { DRAW_LIST_WGSL } from './cull-pass.ts';
import { CascadeCache, DEFAULT_SHADOW_SETTINGS, type Cascade, type ShadowSettings } from './shadows.ts';
import type { CameraFrustum } from './shadows.ts';
import { mat4, type Mat4, type Vec3 } from './math.ts';
import { relativeView } from './origin.ts';

const LIGHT_STRIDE = 256;

const SHADOW_WGSL = /* wgsl */ `
@group(0) @binding(0) var<uniform> lightViewProj: mat4x4f;
${DRAW_LIST_WGSL}

@vertex
fn vs(@location(0) position: vec3f, @builtin(instance_index) i: u32) -> @builtin(position) vec4f {
  let inst = instances[visible[drawBatch.offset + i]];
  return lightViewProj * inst.model * vec4f(position, 1.0);
}
`;

export const SHADOW_FORMAT: GPUTextureFormat = 'depth32float';

export class ShadowMaps {
  readonly settings: ShadowSettings;
  readonly texture: GPUTexture;
  readonly sampler: GPUSampler;
  readonly pipeline: GPURenderPipeline;
  readonly cache: CascadeCache;
  private readonly device: GPUDevice;
  private readonly layerViews: GPUTextureView[];
  private readonly lightBuffer: GPUBuffer;
  private readonly lightGroup: GPUBindGroup;
  private readonly lightData: Float32Array<ArrayBuffer>;
  /** This frame's cascades and which of them render. */
  cascades: Cascade[] = [];
  render: boolean[] = [];
  splits: number[] = [];
  /** This frame's cascade view-projections, taking positions relative to the render origin. */
  relative: Mat4[] = [];

  constructor(device: GPUDevice, drawLayout: GPUBindGroupLayout, settings: Partial<ShadowSettings> = {}) {
    this.device = device;
    this.settings = { ...DEFAULT_SHADOW_SETTINGS, ...settings };
    const { cascades, resolution } = this.settings;
    this.cache = new CascadeCache(this.settings);
    this.texture = device.createTexture({
      label: 'shadow-map',
      size: [resolution, resolution, cascades],
      format: SHADOW_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.layerViews = Array.from({ length: cascades }, (_, i) =>
      this.texture.createView({ dimension: '2d', baseArrayLayer: i, arrayLayerCount: 1 }),
    );
    // Bilinear comparison: each tap is already a 2x2 PCF.
    this.sampler = device.createSampler({
      label: 'shadow',
      compare: 'less',
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });
    this.lightData = new Float32Array((cascades * LIGHT_STRIDE) / 4);
    this.lightBuffer = device.createBuffer({
      label: 'shadow-light',
      size: cascades * LIGHT_STRIDE,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const lightLayout = device.createBindGroupLayout({
      label: 'shadow-light',
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX,
          buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 64 },
        },
      ],
    });
    this.lightGroup = device.createBindGroup({
      layout: lightLayout,
      entries: [{ binding: 0, resource: { buffer: this.lightBuffer, size: 64 } }],
    });
    const module = device.createShaderModule({ label: 'shadow', code: SHADOW_WGSL });
    this.pipeline = device.createRenderPipeline({
      label: 'shadow',
      layout: device.createPipelineLayout({ bindGroupLayouts: [lightLayout, drawLayout] }),
      vertex: {
        module,
        entryPoint: 'vs',
        buffers: [{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] }],
      },
      // Thin, single-sided geometry (the ground, panels) must still cast: no culling.
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: {
        format: SHADOW_FORMAT,
        depthWriteEnabled: true,
        depthCompare: 'less',
        depthBias: 4,
        depthBiasSlopeScale: 2.5,
      },
    });
  }

  /**
   * Fits this frame's cascades (in world space, so texel snapping and caching follow the
   * world, not the camera) and uploads their matrices relative to `origin`.
   */
  prepare(frustum: CameraFrustum, sunDirection: Vec3, origin: Vec3 = [0, 0, 0]): void {
    const { cascades, render, splits } = this.cache.update(frustum, sunDirection);
    this.cascades = cascades;
    this.render = render;
    this.splits = splits;
    this.relative = cascades.map((c) => relativeView(mat4(), c.viewProj, origin));
    this.relative.forEach((m, i) => this.lightData.set(m, (i * LIGHT_STRIDE) / 4));
    this.device.queue.writeBuffer(this.lightBuffer, 0, this.lightData);
  }

  /** Records cascade `i` if it needs rendering this frame; `drawCasters` issues the draws. */
  encode(encoder: GPUCommandEncoder, i: number, drawCasters: (pass: GPURenderPassEncoder) => void): void {
    if (!this.render[i]) return;
    const pass = encoder.beginRenderPass({
      label: `shadow-${i}`,
      colorAttachments: [],
      depthStencilAttachment: {
        view: this.layerViews[i],
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
        depthClearValue: 1,
      },
    });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.lightGroup, [i * LIGHT_STRIDE]);
    drawCasters(pass);
    pass.end();
  }

  destroy(): void {
    this.texture.destroy();
    this.lightBuffer.destroy();
  }
}
