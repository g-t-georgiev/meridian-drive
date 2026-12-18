/**
 * Recompresses a car's PNG textures into KTX2 with Basis Universal UASTC payloads (glTF
 * `KHR_texture_basisu`), Zstandard-supercompressed, mips included. The game transcodes them to
 * BC7, ASTC or ETC2 as it loads (`@meridian/render/ktx2`), so each texture takes a quarter of
 * its RGBA size in GPU memory, and the file shrinks too.
 *
 * The encoder is Binomial's official WebAssembly build of Basis Universal (Apache-2.0), through
 * the `ktx2-encoder` package (MIT); see DATA_SOURCES.md.
 */
import { encodeToKTX2 } from 'ktx2-encoder';
import { PNG } from 'pngjs';

/** The Basis encoder's limit on one image: about 12 megapixels (a 4096² image is over it). */
export const MAX_ENCODER_TEXELS = 12_582_912;

interface GltfJson {
  asset: unknown;
  extensionsUsed?: string[];
  extensionsRequired?: string[];
  buffers?: { byteLength: number; uri?: string }[];
  bufferViews?: { buffer: number; byteOffset?: number; byteLength: number; byteStride?: number; target?: number }[];
  images?: { bufferView?: number; uri?: string; mimeType?: string; name?: string }[];
  textures?: { source?: number; sampler?: number; extensions?: Record<string, { source?: number }> }[];
  materials?: Record<string, unknown>[];
  [key: string]: unknown;
}

export interface Ktx2Options {
  /** Halve a texture until it's within the encoder's limit, instead of leaving it as PNG. */
  fit?: boolean;
  /** UASTC rate-distortion optimisation: smaller files, slightly lower quality (default on). */
  rdo?: boolean;
}

export interface Ktx2ImageReport {
  index: number;
  name?: string;
  /** How the texture is used: colour (sRGB), data (linear) or a normal map. */
  kind: 'color' | 'data' | 'normal';
  width: number;
  height: number;
  before: number;
  /** Bytes after, or undefined when it was left as it was (`note` says why). */
  after?: number;
  note?: string;
}

export interface Ktx2Result {
  glb: Uint8Array;
  images: Ktx2ImageReport[];
}

const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

export function readGlb(glb: Uint8Array): { json: GltfJson; bin: Uint8Array } {
  const v = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  if (glb.length < 20 || v.getUint32(0, true) !== GLB_MAGIC) throw new Error('not a .glb file');
  let json: GltfJson | undefined;
  let bin: Uint8Array = new Uint8Array(0);
  for (let o = 12; o + 8 <= glb.length;) {
    const length = v.getUint32(o, true);
    const type = v.getUint32(o + 4, true);
    const body = glb.subarray(o + 8, o + 8 + length);
    if (type === CHUNK_JSON) json = JSON.parse(new TextDecoder().decode(body)) as GltfJson;
    else if (type === CHUNK_BIN) bin = body;
    o += 8 + length;
  }
  if (!json) throw new Error('.glb file without a JSON chunk');
  return { json, bin };
}

export function writeGlb(json: GltfJson, bin: Uint8Array): Uint8Array {
  const pad = (n: number) => (n + 3) & ~3;
  const text = new TextEncoder().encode(JSON.stringify(json));
  const jsonLength = pad(text.length);
  const binLength = pad(bin.length);
  const total = 12 + 8 + jsonLength + (bin.length ? 8 + binLength : 0);
  const out = new Uint8Array(total);
  const v = new DataView(out.buffer);
  v.setUint32(0, GLB_MAGIC, true);
  v.setUint32(4, 2, true);
  v.setUint32(8, total, true);
  v.setUint32(12, jsonLength, true);
  v.setUint32(16, CHUNK_JSON, true);
  out.fill(0x20, 20, 20 + jsonLength);
  out.set(text, 20);
  if (bin.length) {
    const o = 20 + jsonLength;
    v.setUint32(o, binLength, true);
    v.setUint32(o + 4, CHUNK_BIN, true);
    out.set(bin, o + 8);
  }
  return out;
}

/** How each image is used, from the materials' texture slots (colour wins over data). */
function imageKinds(json: GltfJson): Map<number, Ktx2ImageReport['kind']> {
  const kinds = new Map<number, Ktx2ImageReport['kind']>();
  const rank = { data: 0, normal: 1, color: 2 } as const;
  const mark = (texture: unknown, kind: Ktx2ImageReport['kind']) => {
    const index = (texture as { index?: number } | undefined)?.index;
    const source = index !== undefined ? json.textures?.[index]?.source : undefined;
    if (source === undefined) return;
    const was = kinds.get(source);
    if (!was || rank[kind] > rank[was]) kinds.set(source, kind);
  };
  for (const m of json.materials ?? []) {
    const pbr = m.pbrMetallicRoughness as Record<string, unknown> | undefined;
    mark(pbr?.baseColorTexture, 'color');
    mark(m.emissiveTexture, 'color');
    mark(pbr?.metallicRoughnessTexture, 'data');
    mark(m.occlusionTexture, 'data');
    mark(m.normalTexture, 'normal');
    for (const ext of Object.values((m.extensions as Record<string, Record<string, unknown>> | undefined) ?? {}))
      for (const [key, value] of Object.entries(ext))
        if (key.endsWith('Texture')) mark(value, key.includes('Normal') ? 'normal' : 'data');
  }
  return kinds;
}

/** A 2x box-filtered copy of RGBA pixels. */
function halve(data: Uint8Array, width: number, height: number) {
  const [w, h] = [width >> 1, height >> 1];
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      for (let c = 0; c < 4; c++) {
        const at = (dx: number, dy: number) => data[((2 * y + dy) * width + 2 * x + dx) * 4 + c];
        out[(y * w + x) * 4 + c] = (at(0, 0) + at(1, 0) + at(0, 1) + at(1, 1) + 2) >> 2;
      }
  return { data: out, width: w, height: h };
}

/** Encodes RGBA pixels into a KTX2 file (UASTC, Zstandard, with mips). */
export async function encodeKtx2(
  rgba: { data: Uint8Array; width: number; height: number },
  kind: Ktx2ImageReport['kind'],
  rdo = true,
): Promise<Uint8Array> {
  return encodeToKTX2(new Uint8Array(1), {
    isUASTC: true,
    needSupercompression: true,
    generateMipmap: true,
    enableRDO: rdo,
    isNormalMap: kind === 'normal',
    isPerceptual: kind === 'color',
    isSetKTX2SRGBTransferFunc: kind === 'color',
    imageDecoder: () => Promise.resolve(rgba),
  });
}

/**
 * Rewrites a .glb with its embedded PNG textures as KTX2. JPEG and external images, sizes
 * that aren't multiples of 4 and (unless `fit`) images over the encoder's limit stay as they
 * are, with a note in the report.
 */
export async function compressGlbTextures(glb: Uint8Array, options: Ktx2Options = {}): Promise<Ktx2Result> {
  const { json, bin } = readGlb(glb);
  const kinds = imageKinds(json);
  const views = json.bufferViews ?? [];
  const replaced = new Map<number, Uint8Array>();
  const reports: Ktx2ImageReport[] = [];
  const converted = new Set<number>();

  for (const [index, image] of (json.images ?? []).entries()) {
    const kind = kinds.get(index) ?? 'color';
    const view = image.bufferView !== undefined ? views[image.bufferView] : undefined;
    const report: Ktx2ImageReport = {
      index,
      name: image.name,
      kind,
      width: 0,
      height: 0,
      before: view?.byteLength ?? 0,
    };
    reports.push(report);
    if (!view || image.bufferView === undefined) {
      report.note = 'external file: left as it is';
      continue;
    }
    if (image.mimeType !== 'image/png') {
      report.note = `${image.mimeType ?? 'unknown type'}: left as it is (export PNG to compress it)`;
      continue;
    }
    const bytes = bin.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength);
    const png = PNG.sync.read(Buffer.from(bytes));
    let rgba = {
      data: new Uint8Array(png.data.buffer, png.data.byteOffset, png.data.length),
      width: png.width,
      height: png.height,
    };
    [report.width, report.height] = [rgba.width, rgba.height];
    if (rgba.width % 4 || rgba.height % 4) {
      report.note = `${rgba.width}x${rgba.height} is not a multiple of 4: left as PNG`;
      continue;
    }
    if (rgba.width * rgba.height > MAX_ENCODER_TEXELS) {
      if (!options.fit) {
        report.note = `${rgba.width}x${rgba.height} is over the encoder's 12-megapixel limit: left as PNG (--fit halves it)`;
        continue;
      }
      while (rgba.width * rgba.height > MAX_ENCODER_TEXELS) rgba = halve(rgba.data, rgba.width, rgba.height);
      report.note = `halved to ${rgba.width}x${rgba.height} to fit the encoder`;
    }
    const ktx2 = await encodeKtx2(rgba, kind, options.rdo ?? true);
    replaced.set(image.bufferView, ktx2);
    report.after = ktx2.length;
    image.mimeType = 'image/ktx2';
    converted.add(index);
  }
  if (!converted.size) return { glb, images: reports };

  // Point the textures at the KTX2 images through the extension. No PNG fallback is kept, so
  // the extension is required.
  for (const texture of json.textures ?? []) {
    if (texture.source === undefined || !converted.has(texture.source)) continue;
    texture.extensions = { ...texture.extensions, KHR_texture_basisu: { source: texture.source } };
    delete texture.source;
  }
  const ext = 'KHR_texture_basisu';
  json.extensionsUsed = [...new Set([...(json.extensionsUsed ?? []), ext])];
  json.extensionsRequired = [...new Set([...(json.extensionsRequired ?? []), ext])];

  // Rebuild the binary chunk, every view 4-byte aligned.
  const parts: Uint8Array[] = [];
  let offset = 0;
  for (const [i, view] of views.entries()) {
    if (view.buffer !== 0) throw new Error('only .glb files with one buffer');
    const data = replaced.get(i) ?? bin.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength);
    view.byteOffset = offset;
    view.byteLength = data.length;
    parts.push(data);
    offset += data.length;
    const pad = ((offset + 3) & ~3) - offset;
    if (pad) parts.push(new Uint8Array(pad));
    offset += pad;
  }
  const out = new Uint8Array(offset);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  if (json.buffers?.[0]) json.buffers[0].byteLength = out.length;
  return { glb: writeGlb(json, out), images: reports };
}
