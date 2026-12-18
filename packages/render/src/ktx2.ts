/**
 * KTX2 textures with Basis Universal payloads (glTF `KHR_texture_basisu`): transcoded at load
 * time into the block-compressed format the GPU takes (BC7 on desktops, ASTC or ETC2 on
 * phones), with plain RGBA as the fallback. Compressed, a texture takes a quarter of its RGBA
 * size in GPU memory (ETC2 without alpha, an eighth).
 *
 * The transcoder is Binomial's own WebAssembly build (Apache-2.0), vendored in
 * `vendor/basis-universal/`; `basis-web.ts` loads it in the browser. This module only drives it, so it runs in
 * Node too (the car kit's tests transcode what its encoder wrote).
 */
import type { TextureDecoder } from './textures.ts';

/** The part of the Basis transcoder's `KTX2File` used here. */
export interface BasisKtx2File {
  isValid(): boolean;
  isUASTC(): boolean;
  isETC1S(): boolean;
  getWidth(): number;
  getHeight(): number;
  getLevels(): number;
  getFaces(): number;
  getLayers(): number;
  getHasAlpha(): boolean;
  getImageLevelInfo(level: number, layer: number, face: number): { origWidth: number; origHeight: number };
  startTranscoding(): boolean;
  getImageTranscodedSizeInBytes(level: number, layer: number, face: number, format: number): number;
  transcodeImage(
    dst: Uint8Array,
    level: number,
    layer: number,
    face: number,
    format: number,
    getAlphaForOpaqueFormats: number,
    channel0: number,
    channel1: number,
  ): number;
  close(): void;
  delete(): void;
}

/** The initialised transcoder module. */
export interface BasisModule {
  KTX2File: new (data: Uint8Array) => BasisKtx2File;
  initializeBasis(): void;
}

/** The Emscripten factory the transcoder script defines (`BASIS`). */
export type BasisFactory = (options: { wasmBinary: ArrayBuffer }) => Promise<BasisModule>;

/** Starts the transcoder from its factory and WebAssembly binary. */
export async function startBasis(factory: BasisFactory, wasm: ArrayBuffer): Promise<BasisModule> {
  const basis = await factory({ wasmBinary: wasm });
  basis.initializeBasis();
  return basis;
}

/** The transcoder's target formats used here (its `transcoder_texture_format`). */
export const TranscodeFormat = {
  ETC1_RGB: 0,
  ETC2_RGBA: 1,
  BC7_RGBA: 6,
  ASTC_4x4_RGBA: 10,
  RGBA32: 13,
} as const;

export interface TranscodeTarget {
  /** The transcoder's format number. */
  transcode: number;
  /** The GPU format, linear; `srgbFormat` is its sRGB twin. */
  format: GPUTextureFormat;
  srgbFormat: GPUTextureFormat;
  /** Bytes per 4x4 block, or 0 for uncompressed RGBA (4 bytes a pixel). */
  blockBytes: number;
}

const TARGETS = {
  astc: {
    transcode: TranscodeFormat.ASTC_4x4_RGBA,
    format: 'astc-4x4-unorm',
    srgbFormat: 'astc-4x4-unorm-srgb',
    blockBytes: 16,
  },
  bc7: {
    transcode: TranscodeFormat.BC7_RGBA,
    format: 'bc7-rgba-unorm',
    srgbFormat: 'bc7-rgba-unorm-srgb',
    blockBytes: 16,
  },
  etc2: {
    transcode: TranscodeFormat.ETC2_RGBA,
    format: 'etc2-rgba8unorm',
    srgbFormat: 'etc2-rgba8unorm-srgb',
    blockBytes: 16,
  },
  etc1: {
    transcode: TranscodeFormat.ETC1_RGB,
    format: 'etc2-rgb8unorm',
    srgbFormat: 'etc2-rgb8unorm-srgb',
    blockBytes: 8,
  },
  rgba: { transcode: TranscodeFormat.RGBA32, format: 'rgba8unorm', srgbFormat: 'rgba8unorm-srgb', blockBytes: 0 },
} as const satisfies Record<string, TranscodeTarget>;

/**
 * The format to transcode to on a device with `features`. UASTC goes best to ASTC, then BC7,
 * then ETC2 (the order of their quality from it); ETC1S goes best to ETC (no re-encoding: an
 * ETC1S texture is ETC1 blocks), then BC7, then ASTC. Without any, plain RGBA.
 */
export function transcodeTarget(
  features: { has(name: string): boolean },
  uastc: boolean,
  alpha: boolean,
): TranscodeTarget {
  const astc = features.has('texture-compression-astc');
  const bc = features.has('texture-compression-bc');
  const etc = features.has('texture-compression-etc2');
  if (uastc) {
    if (astc) return TARGETS.astc;
    if (bc) return TARGETS.bc7;
    if (etc) return TARGETS.etc2;
  } else {
    if (etc) return alpha ? TARGETS.etc2 : TARGETS.etc1;
    if (bc) return TARGETS.bc7;
    if (astc) return TARGETS.astc;
  }
  return TARGETS.rgba;
}

export interface TranscodedLevel {
  width: number;
  height: number;
  data: Uint8Array;
}

export interface TranscodedTexture {
  width: number;
  height: number;
  target: TranscodeTarget;
  levels: TranscodedLevel[];
}

/** Transcodes a 2D KTX2/Basis texture (all its mip levels) for a device with `features`. */
export function transcodeKtx2(
  basis: BasisModule,
  bytes: Uint8Array,
  features: { has(name: string): boolean },
): TranscodedTexture {
  const file = new basis.KTX2File(bytes);
  try {
    if (!file.isValid()) throw new Error('KTX2: not a valid KTX2 file');
    if (!file.isUASTC() && !file.isETC1S()) throw new Error('KTX2: only Basis Universal (ETC1S or UASTC) payloads');
    if (file.getFaces() !== 1 || file.getLayers() > 1)
      throw new Error('KTX2: only 2D textures (no cube maps or arrays)');
    const width = file.getWidth();
    const height = file.getHeight();
    const target = transcodeTarget(features, file.isUASTC(), file.getHasAlpha());
    if (target.blockBytes && (width % 4 || height % 4))
      throw new Error(`KTX2: ${width}x${height} is not a multiple of 4 (needed for block compression)`);
    if (!file.startTranscoding()) throw new Error('KTX2: the transcoder could not start');
    const levels: TranscodedLevel[] = [];
    for (let level = 0; level < file.getLevels(); level++) {
      const { origWidth, origHeight } = file.getImageLevelInfo(level, 0, 0);
      const data = new Uint8Array(file.getImageTranscodedSizeInBytes(level, 0, 0, target.transcode));
      if (!file.transcodeImage(data, level, 0, 0, target.transcode, 0, -1, -1))
        throw new Error(`KTX2: transcoding level ${level} failed`);
      levels.push({ width: origWidth, height: origHeight, data });
    }
    return { width, height, target, levels };
  } finally {
    file.close();
    file.delete();
  }
}

/** Uploads a transcoded texture with all its levels. */
export function uploadTranscoded(device: GPUDevice, t: TranscodedTexture, srgb: boolean, label?: string): GPUTexture {
  const texture = device.createTexture({
    label,
    size: [t.width, t.height],
    format: srgb ? t.target.srgbFormat : t.target.format,
    mipLevelCount: t.levels.length,
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  for (const [mipLevel, level] of t.levels.entries()) {
    // A compressed level is whole blocks, also where the level is smaller than one.
    const block = t.target.blockBytes > 0;
    const w = block ? Math.ceil(level.width / 4) * 4 : level.width;
    const h = block ? Math.ceil(level.height / 4) * 4 : level.height;
    const bytesPerRow = block ? (w / 4) * t.target.blockBytes : w * 4;
    device.queue.writeTexture(
      { texture, mipLevel },
      level.data as Uint8Array<ArrayBuffer>,
      { bytesPerRow, rowsPerImage: block ? h / 4 : h },
      [w, h],
    );
  }
  return texture;
}

/**
 * A `TextureDecoder` for `image/ktx2`. The transcoder starts on the first KTX2 texture, so a
 * game with none never downloads it.
 */
export function ktx2Decoder(load: () => Promise<BasisModule>): TextureDecoder {
  let basis: Promise<BasisModule> | undefined;
  return {
    mimeTypes: ['image/ktx2'],
    async decode(device, bytes, srgb) {
      basis ??= load();
      return uploadTranscoded(device, transcodeKtx2(await basis, bytes, device.features), srgb);
    },
  };
}
