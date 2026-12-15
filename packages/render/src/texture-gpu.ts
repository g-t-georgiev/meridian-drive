/**
 * GPU textures: image decode and upload, mipmap generation by successive 2x downsampling in
 * render passes, sampler cache and the 1x1 default textures for empty material slots.
 */
import {
  DEFAULT_TEXELS,
  mipLevelCount,
  samplerKey,
  textureDecoderFor,
  type DefaultTexture,
  type SamplerDesc,
} from './textures.ts';

const MIP_WGSL = /* wgsl */ `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var smp: sampler;

struct VsOut {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
};

@vertex
fn vs(@builtin(vertex_index) i: u32) -> VsOut {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var out: VsOut;
  out.position = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
  out.uv = vec2f(p.x, 1.0 - p.y);
  return out;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4f {
  // Bilinear at the centre of each 2x2 block of the level above: a box filter.
  return textureSampleLevel(src, smp, in.uv, 0.0);
}
`;

export class TextureManager {
  readonly device: GPUDevice;
  private readonly samplers = new Map<string, GPUSampler>();
  private readonly mipPipelines = new Map<GPUTextureFormat, GPURenderPipeline>();
  private mipModule?: GPUShaderModule;
  private mipSampler?: GPUSampler;
  private readonly defaults = new Map<DefaultTexture, GPUTexture>();

  constructor(device: GPUDevice) {
    this.device = device;
  }

  sampler(desc: SamplerDesc): GPUSampler {
    const key = samplerKey(desc);
    let s = this.samplers.get(key);
    if (!s) {
      s = this.device.createSampler({
        magFilter: desc.magFilter,
        minFilter: desc.minFilter,
        mipmapFilter: desc.mipmapFilter,
        addressModeU: desc.addressModeU,
        addressModeV: desc.addressModeV,
        lodMaxClamp: desc.mipmaps ? 32 : 0,
        maxAnisotropy: desc.maxAnisotropy,
      });
      this.samplers.set(key, s);
    }
    return s;
  }

  /** A shared 1x1 texture (white, black or a flat normal). Owned by the manager. */
  defaultTexture(kind: DefaultTexture): GPUTexture {
    let t = this.defaults.get(kind);
    if (!t) {
      t = this.device.createTexture({
        label: `default-${kind}`,
        size: [1, 1],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      this.device.queue.writeTexture({ texture: t }, new Uint8Array(DEFAULT_TEXELS[kind]), { bytesPerRow: 4 }, [1, 1]);
      this.defaults.set(kind, t);
    }
    return t;
  }

  /**
   * Decodes an encoded image (PNG, JPEG, WebP through the browser; other types through a
   * registered `TextureDecoder`) into a mipmapped texture. Colour data uses an sRGB format.
   */
  async fromImage(bytes: Uint8Array, mimeType: string, srgb: boolean, label?: string): Promise<GPUTexture> {
    const decoder = textureDecoderFor(mimeType);
    if (decoder) return decoder.decode(this.device, bytes, srgb);
    const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mimeType });
    const bitmap = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    const format: GPUTextureFormat = srgb ? 'rgba8unorm-srgb' : 'rgba8unorm';
    const texture = this.device.createTexture({
      label,
      size: [bitmap.width, bitmap.height],
      format,
      mipLevelCount: mipLevelCount(bitmap.width, bitmap.height),
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.device.queue.copyExternalImageToTexture({ source: bitmap }, { texture }, [bitmap.width, bitmap.height]);
    bitmap.close();
    this.generateMipmaps(texture);
    return texture;
  }

  /** Fills mip levels 1.. from level 0. The texture needs RENDER_ATTACHMENT usage. */
  generateMipmaps(texture: GPUTexture): void {
    if (texture.mipLevelCount < 2) return;
    const pipeline = this.mipPipeline(texture.format);
    const encoder = this.device.createCommandEncoder({ label: 'mipmaps' });
    for (let level = 1; level < texture.mipLevelCount; level++) {
      const group = this.device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: texture.createView({ baseMipLevel: level - 1, mipLevelCount: 1 }) },
          { binding: 1, resource: this.mipSampler! },
        ],
      });
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          { view: texture.createView({ baseMipLevel: level, mipLevelCount: 1 }), loadOp: 'clear', storeOp: 'store' },
        ],
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.draw(3);
      pass.end();
    }
    this.device.queue.submit([encoder.finish()]);
  }

  private mipPipeline(format: GPUTextureFormat): GPURenderPipeline {
    let p = this.mipPipelines.get(format);
    if (!p) {
      this.mipModule ??= this.device.createShaderModule({ label: 'mipmaps', code: MIP_WGSL });
      this.mipSampler ??= this.device.createSampler({ minFilter: 'linear', magFilter: 'linear' });
      p = this.device.createRenderPipeline({
        label: `mipmaps-${format}`,
        layout: 'auto',
        vertex: { module: this.mipModule, entryPoint: 'vs' },
        fragment: { module: this.mipModule, entryPoint: 'fs', targets: [{ format }] },
        primitive: { topology: 'triangle-list' },
      });
      this.mipPipelines.set(format, p);
    }
    return p;
  }

  destroy(): void {
    for (const t of this.defaults.values()) t.destroy();
    this.defaults.clear();
  }
}
