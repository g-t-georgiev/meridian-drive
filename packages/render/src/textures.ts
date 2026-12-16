/**
 * Texture data that needs no GPU: glTF sampler mapping, mip counts, default texels, tangent
 * generation and the hook for compressed formats (KTX2/Basis). The GPU side is in
 * texture-gpu.ts.
 */

/** A material's reference to a glTF texture. Only TEXCOORD_0 is supported for now. */
export interface TextureRef {
  /** Index into `GltfAsset.textures`. */
  index: number;
  texCoord?: number;
}

/** WebGPU sampler settings, as plain data. */
export interface SamplerDesc {
  magFilter: GPUFilterMode;
  minFilter: GPUFilterMode;
  mipmapFilter: GPUMipmapFilterMode;
  addressModeU: GPUAddressMode;
  addressModeV: GPUAddressMode;
  /** False when the glTF min filter asks for no mipmapping (sampled with lodMaxClamp 0). */
  mipmaps: boolean;
  maxAnisotropy: number;
}

const NEAREST = 9728;
const LINEAR = 9729;
const NEAREST_MIPMAP_NEAREST = 9984;
const LINEAR_MIPMAP_NEAREST = 9985;
const NEAREST_MIPMAP_LINEAR = 9986;
const LINEAR_MIPMAP_LINEAR = 9987;
const WRAP: Record<number, GPUAddressMode> = { 33071: 'clamp-to-edge', 33648: 'mirror-repeat', 10497: 'repeat' };

/** The glTF default: trilinear, repeating, with anisotropy where it is allowed. */
export const DEFAULT_SAMPLER: SamplerDesc = {
  magFilter: 'linear',
  minFilter: 'linear',
  mipmapFilter: 'linear',
  addressModeU: 'repeat',
  addressModeV: 'repeat',
  mipmaps: true,
  maxAnisotropy: 8,
};

/** Maps a glTF sampler object to WebGPU settings. Undefined filters use the defaults above. */
export function gltfSampler(
  s: { magFilter?: number; minFilter?: number; wrapS?: number; wrapT?: number } = {},
): SamplerDesc {
  const out: SamplerDesc = { ...DEFAULT_SAMPLER };
  if (s.magFilter === NEAREST) out.magFilter = 'nearest';
  else if (s.magFilter === LINEAR) out.magFilter = 'linear';
  switch (s.minFilter) {
    case NEAREST:
    case LINEAR:
      out.minFilter = s.minFilter === NEAREST ? 'nearest' : 'linear';
      out.mipmapFilter = 'nearest';
      out.mipmaps = false;
      break;
    case NEAREST_MIPMAP_NEAREST:
    case LINEAR_MIPMAP_NEAREST:
      out.minFilter = s.minFilter === NEAREST_MIPMAP_NEAREST ? 'nearest' : 'linear';
      out.mipmapFilter = 'nearest';
      break;
    case NEAREST_MIPMAP_LINEAR:
    case LINEAR_MIPMAP_LINEAR:
      out.minFilter = s.minFilter === NEAREST_MIPMAP_LINEAR ? 'nearest' : 'linear';
      out.mipmapFilter = 'linear';
      break;
  }
  out.addressModeU = WRAP[s.wrapS ?? 10497] ?? 'repeat';
  out.addressModeV = WRAP[s.wrapT ?? 10497] ?? 'repeat';
  // WebGPU allows anisotropy only with linear filtering everywhere.
  const allLinear = out.magFilter === 'linear' && out.minFilter === 'linear' && out.mipmapFilter === 'linear';
  out.maxAnisotropy = allLinear && out.mipmaps ? DEFAULT_SAMPLER.maxAnisotropy : 1;
  return out;
}

export function samplerKey(s: SamplerDesc): string {
  return `${s.magFilter}${s.minFilter}${s.mipmapFilter}${s.addressModeU}${s.addressModeV}${s.mipmaps}${s.maxAnisotropy}`;
}

/** Number of mip levels down to 1x1. */
export function mipLevelCount(width: number, height: number): number {
  return Math.floor(Math.log2(Math.max(1, width, height))) + 1;
}

/** Material texture slots. */
export type TextureSlot = 'baseColor' | 'metallicRoughness' | 'normal' | 'occlusion' | 'emissive';
export const TEXTURE_SLOTS: readonly TextureSlot[] = [
  'baseColor',
  'metallicRoughness',
  'normal',
  'occlusion',
  'emissive',
];

/** Colour slots are stored in sRGB and decoded by the sampler; data slots are linear. */
export function isSrgbSlot(slot: TextureSlot): boolean {
  return slot === 'baseColor' || slot === 'emissive';
}

/** 1x1 RGBA8 texels. */
export const DEFAULT_TEXELS = {
  white: [255, 255, 255, 255],
  black: [0, 0, 0, 255],
  /** Tangent-space +Z: leaves the vertex normal unchanged. */
  flatNormal: [128, 128, 255, 255],
} as const;
export type DefaultTexture = keyof typeof DEFAULT_TEXELS;

/**
 * The texture an empty slot samples. glTF multiplies textures by factors (base colour,
 * metallic/roughness, emissive) or lerps by strength (occlusion), so white is neutral for
 * all of them; the normal slot needs a flat normal.
 */
export function defaultTextureFor(slot: TextureSlot): DefaultTexture {
  return slot === 'normal' ? 'flatNormal' : 'white';
}

/** Recognises image formats by their magic bytes. */
export function sniffMimeType(bytes: Uint8Array): string | undefined {
  const b = bytes;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b[0] === 0xab && b[1] === 0x4b && b[2] === 0x54 && b[3] === 0x58) return 'image/ktx2';
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45)
    return 'image/webp';
  return undefined;
}

/**
 * Hook for image formats the browser can't decode, such as KTX2/Basis (KHR_texture_basisu).
 * A decoder returns a finished GPU texture, mips included.
 *
 * TODO(render): a KTX2 decoder that transcodes Basis to BC7/ASTC/ETC2 by device features.
 */
export interface TextureDecoder {
  readonly mimeTypes: readonly string[];
  decode(device: GPUDevice, bytes: Uint8Array, srgb: boolean): Promise<GPUTexture>;
}

const decoders: TextureDecoder[] = [];

export function registerTextureDecoder(decoder: TextureDecoder): void {
  decoders.push(decoder);
}

export function textureDecoderFor(mimeType: string): TextureDecoder | undefined {
  return decoders.find((d) => d.mimeTypes.includes(mimeType));
}

/**
 * Per-vertex tangents (xyz, w = handedness) from positions, normals and UVs: per-triangle
 * UV gradients summed at each vertex, then made orthogonal to the normal (the approach
 * MikkTSpace refines). glTF's bitangent is cross(normal, tangent) * w and points towards
 * decreasing V (image up). Vertices without a usable UV gradient get any tangent
 * perpendicular to the normal.
 */
export function generateTangents(
  positions: Float32Array,
  normals: Float32Array,
  uvs: Float32Array,
  indices: ArrayLike<number>,
): Float32Array {
  const n = positions.length / 3;
  const tan = new Float32Array(n * 3);
  const bit = new Float32Array(n * 3);
  for (let t = 0; t < indices.length; t += 3) {
    const i0 = indices[t],
      i1 = indices[t + 1],
      i2 = indices[t + 2];
    const e1x = positions[i1 * 3] - positions[i0 * 3],
      e1y = positions[i1 * 3 + 1] - positions[i0 * 3 + 1],
      e1z = positions[i1 * 3 + 2] - positions[i0 * 3 + 2];
    const e2x = positions[i2 * 3] - positions[i0 * 3],
      e2y = positions[i2 * 3 + 1] - positions[i0 * 3 + 1],
      e2z = positions[i2 * 3 + 2] - positions[i0 * 3 + 2];
    // V flipped so the bitangent follows image up.
    const du1 = uvs[i1 * 2] - uvs[i0 * 2],
      dv1 = -(uvs[i1 * 2 + 1] - uvs[i0 * 2 + 1]);
    const du2 = uvs[i2 * 2] - uvs[i0 * 2],
      dv2 = -(uvs[i2 * 2 + 1] - uvs[i0 * 2 + 1]);
    const det = du1 * dv2 - du2 * dv1;
    if (Math.abs(det) < 1e-12) continue;
    const r = 1 / det;
    const tx = (e1x * dv2 - e2x * dv1) * r,
      ty = (e1y * dv2 - e2y * dv1) * r,
      tz = (e1z * dv2 - e2z * dv1) * r;
    const bx = (e2x * du1 - e1x * du2) * r,
      by = (e2y * du1 - e1y * du2) * r,
      bz = (e2z * du1 - e1z * du2) * r;
    for (const v of [i0, i1, i2]) {
      tan[v * 3] += tx;
      tan[v * 3 + 1] += ty;
      tan[v * 3 + 2] += tz;
      bit[v * 3] += bx;
      bit[v * 3 + 1] += by;
      bit[v * 3 + 2] += bz;
    }
  }
  const out = new Float32Array(n * 4);
  for (let v = 0; v < n; v++) {
    const nx = normals[v * 3],
      ny = normals[v * 3 + 1],
      nz = normals[v * 3 + 2];
    let tx = tan[v * 3],
      ty = tan[v * 3 + 1],
      tz = tan[v * 3 + 2];
    // Gram-Schmidt against the normal.
    let d = nx * tx + ny * ty + nz * tz;
    tx -= nx * d;
    ty -= ny * d;
    tz -= nz * d;
    let len = Math.hypot(tx, ty, tz);
    if (len < 1e-8) {
      const [ax, ay, az] = Math.abs(nx) < 0.9 ? [1, 0, 0] : [0, 1, 0];
      d = nx * ax + ny * ay + nz * az;
      tx = ax - nx * d;
      ty = ay - ny * d;
      tz = az - nz * d;
      len = Math.hypot(tx, ty, tz) || 1;
    }
    tx /= len;
    ty /= len;
    tz /= len;
    // Handedness: does cross(n, t) agree with the accumulated bitangent?
    const cx = ny * tz - nz * ty,
      cy = nz * tx - nx * tz,
      cz = nx * ty - ny * tx;
    const w = cx * bit[v * 3] + cy * bit[v * 3 + 1] + cz * bit[v * 3 + 2] < 0 ? -1 : 1;
    out.set([tx, ty, tz, w], v * 4);
  }
  return out;
}
