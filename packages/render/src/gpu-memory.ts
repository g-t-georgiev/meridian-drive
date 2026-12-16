/**
 * GPU memory estimates for the performance overlay. WebGPU doesn't report memory, so this
 * counts what the app asked for: buffer sizes and texture sizes from their descriptors
 * (mip chains, layers and MSAA included). Drivers pad and compress, so it's an estimate.
 */

/** Bytes per texel (per sample) of the formats the renderer uses; 4 for anything else. */
const TEXEL_BYTES: Partial<Record<GPUTextureFormat, number>> = {
  r8unorm: 1,
  rg8unorm: 2,
  rgba8unorm: 4,
  'rgba8unorm-srgb': 4,
  bgra8unorm: 4,
  'bgra8unorm-srgb': 4,
  r16float: 2,
  rg16float: 4,
  rgba16float: 8,
  r32float: 4,
  rg32float: 8,
  rgba32float: 16,
  depth16unorm: 2,
  depth24plus: 4,
  'depth24plus-stencil8': 4,
  depth32float: 4,
};

/** Estimated bytes of a texture with this descriptor. */
export function textureBytes(desc: GPUTextureDescriptor): number {
  const size = desc.size as number[] | GPUExtent3DDict;
  const [w, h = 1, d = 1] = Array.isArray(size) ? size : [size.width, size.height ?? 1, size.depthOrArrayLayers ?? 1];
  const texel = TEXEL_BYTES[desc.format] ?? 4;
  const is3d = desc.dimension === '3d';
  let total = 0;
  for (let mip = 0; mip < (desc.mipLevelCount ?? 1); mip++) {
    const mw = Math.max(1, w >> mip);
    const mh = Math.max(1, h >> mip);
    const md = is3d ? Math.max(1, d >> mip) : d;
    total += mw * mh * md * texel;
  }
  return total * (desc.sampleCount ?? 1);
}

export interface GpuMemory {
  buffers: number;
  textures: number;
}

/**
 * Counts the device's buffer and texture allocations from now on (by wrapping its create
 * calls and each object's destroy). Returns the live totals, updated as things come and go.
 */
export function trackGpuMemory(device: GPUDevice): GpuMemory {
  const live: GpuMemory = { buffers: 0, textures: 0 };
  const track = <T extends { destroy(): void }>(obj: T, kind: keyof GpuMemory, bytes: number): T => {
    live[kind] += bytes;
    const destroy = obj.destroy.bind(obj);
    let gone = false;
    obj.destroy = () => {
      if (!gone) live[kind] -= bytes;
      gone = true;
      destroy();
    };
    return obj;
  };
  const createBuffer = device.createBuffer.bind(device);
  const createTexture = device.createTexture.bind(device);
  device.createBuffer = (desc) => track(createBuffer(desc), 'buffers', desc.size);
  device.createTexture = (desc) => track(createTexture(desc), 'textures', textureBytes(desc));
  return live;
}
