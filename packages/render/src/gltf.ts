/**
 * glTF 2.0 loader (.glb and .gltf with embedded or external buffers). Pure data: no GPU
 * calls, so it runs in workers, tools and tests. Handles node rotation and scale, matrices,
 * byte strides, normalised integer attributes and 32-bit indices, UVs and tangents
 * (generated when missing), material textures with their samplers, and images as raw bytes
 * plus a MIME type (decoding is the GPU side's job).
 */
import { fromTRS, identity, mat4, multiply, type Mat4, type Quat, type Vec3 } from './math.ts';
import { generateTangents, gltfSampler, sniffMimeType, type SamplerDesc, type TextureRef } from './textures.ts';

export interface Material {
  name: string;
  baseColor: [number, number, number, number];
  metallic: number;
  roughness: number;
  emissive: Vec3;
  /** KHR_materials_clearcoat: car paint's lacquer layer. */
  clearcoat: number;
  clearcoatRoughness: number;
  baseColorTexture?: TextureRef;
  /** Roughness in G, metallic in B. */
  metallicRoughnessTexture?: TextureRef;
  normalTexture?: TextureRef;
  /** Scales the normal map's X and Y (default 1). */
  normalScale?: number;
  /** Ambient occlusion in R. */
  occlusionTexture?: TextureRef;
  /** 0 ignores the occlusion texture, 1 applies it fully (default 1). */
  occlusionStrength?: number;
  emissiveTexture?: TextureRef;
  /**
   * Below 1, the surface is see-through (glTF `alphaMode: BLEND` with the base colour's alpha):
   * drawn after the opaque scene, back to front, blended over it, with its reflections kept at
   * full strength (glass). Default 1. A material swapped in per draw (`DrawItem.materials`, the
   * race ghost) is still screen-door dithered: only a primitive's own material is sorted.
   */
  opacity?: number;
  /** Both faces are drawn (glTF `doubleSided`); otherwise back faces are culled. */
  doubleSided?: boolean;
  /**
   * Metallic flake paint, 0 to 1 (glTF material `extras.flake`): sparkling flakes under the
   * clearcoat, and colour that deepens towards grazing angles (the "flop"). Default 0.
   */
  flake?: number;
}

export interface Primitive {
  positions: Float32Array;
  normals: Float32Array;
  /** TEXCOORD_0; zeros when the file has none. */
  uvs: Float32Array;
  /** TANGENT (xyz + handedness w), generated from UVs when the file has none. */
  tangents: Float32Array;
  indices: Uint16Array | Uint32Array;
  material: number;
}

export interface Mesh {
  name: string;
  primitives: Primitive[];
}

export interface Node {
  name: string;
  mesh?: number;
  children: number[];
  /** Local transform, as stored (TRS when the file used TRS, for animation). */
  translation: Vec3;
  rotation: Quat;
  scale: Vec3;
  /** Set when the file stored a matrix instead of TRS. */
  matrix?: Mat4;
  parent: number;
}

/** An image as stored: encoded bytes and their type, e.g. image/png, image/jpeg, image/ktx2. */
export interface GltfImage {
  name: string;
  mimeType: string;
  bytes: Uint8Array;
}

export interface GltfTexture {
  /** Image index (PNG/JPEG/WebP fallback when the file also has a KTX2 source). */
  source?: number;
  /** KHR_texture_basisu: a KTX2 image, used when a decoder for it is registered. */
  basisuSource?: number;
  sampler: SamplerDesc;
}

export interface GltfAsset {
  meshes: Mesh[];
  nodes: Node[];
  materials: Material[];
  textures: GltfTexture[];
  images: GltfImage[];
  /** Root nodes of the default scene. */
  roots: number[];
  /** The file's credit (glTF `asset.copyright`), if it has one. */
  copyright?: string;
}

export const DEFAULT_MATERIAL: Material = {
  name: 'default',
  baseColor: [0.8, 0.8, 0.8, 1],
  metallic: 0,
  roughness: 0.6,
  emissive: [0, 0, 0],
  clearcoat: 0,
  clearcoatRoughness: 0.05,
};

/** An emissive factor times KHR_materials_emissive_strength's strength (default 1). */
function scaleEmissive(factor: number[], strength: unknown): Vec3 {
  const k = typeof strength === 'number' && Number.isFinite(strength) && strength >= 0 ? strength : 1;
  return [factor[0] * k, factor[1] * k, factor[2] * k];
}

const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

const COMPONENTS: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
const ARRAY: Record<
  number,
  {
    ctor: { new (b: ArrayBuffer, o: number, n: number): ArrayLike<number> & { BYTES_PER_ELEMENT: number } } & {
      BYTES_PER_ELEMENT: number;
    };
    max: number;
  }
> = {
  5120: { ctor: Int8Array, max: 127 },
  5121: { ctor: Uint8Array, max: 255 },
  5122: { ctor: Int16Array, max: 32767 },
  5123: { ctor: Uint16Array, max: 65535 },
  5125: { ctor: Uint32Array, max: 4294967295 },
  5126: { ctor: Float32Array, max: 1 },
};

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;

/** Resolves an external buffer `uri` relative to the .gltf file. */
export type UriResolver = (uri: string) => Promise<ArrayBuffer>;

export async function loadGltf(data: ArrayBuffer | Uint8Array, resolve?: UriResolver): Promise<GltfAsset> {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  let json: Json;
  let bin: ArrayBuffer | undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength >= 12 && view.getUint32(0, true) === GLB_MAGIC) {
    if (view.getUint32(4, true) !== 2) throw new Error('only glTF 2.0 binaries are supported');
    let offset = 12;
    while (offset < bytes.byteLength) {
      const length = view.getUint32(offset, true);
      const type = view.getUint32(offset + 4, true);
      const chunk = bytes.subarray(offset + 8, offset + 8 + length);
      if (type === CHUNK_JSON) json = JSON.parse(new TextDecoder().decode(chunk));
      else if (type === CHUNK_BIN) bin = chunk.slice().buffer;
      offset += 8 + length;
    }
    if (!json) throw new Error('GLB has no JSON chunk');
  } else {
    json = JSON.parse(new TextDecoder().decode(bytes));
  }
  if (!String(json.asset?.version ?? '').startsWith('2')) throw new Error('not a glTF 2.0 file');

  const buffers: ArrayBuffer[] = [];
  for (const [i, b] of (json.buffers ?? []).entries()) {
    if (b.uri === undefined) {
      if (i !== 0 || !bin) throw new Error(`buffer ${i} has no data`);
      buffers.push(bin);
    } else if (b.uri.startsWith('data:')) {
      buffers.push(decodeDataUri(b.uri));
    } else {
      if (!resolve) throw new Error(`external buffer ${b.uri} needs a resolver`);
      buffers.push(await resolve(b.uri));
    }
  }

  const readAccessor = (index: number, asFloat: boolean): { data: ArrayLike<number>; count: number; size: number } => {
    const acc = json.accessors[index];
    if (acc.sparse) throw new Error('sparse accessors are not supported yet');
    const size = COMPONENTS[acc.type];
    const kind = ARRAY[acc.componentType];
    if (!size || !kind) throw new Error(`unsupported accessor ${acc.type}/${acc.componentType}`);
    const count = acc.count as number;
    const bv = json.bufferViews[acc.bufferView];
    const buffer = buffers[bv.buffer];
    const elem = kind.ctor.BYTES_PER_ELEMENT;
    const base = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
    const stride = bv.byteStride && bv.byteStride !== size * elem ? bv.byteStride : 0;
    const normalise = asFloat && acc.normalized && kind.ctor !== Float32Array;
    if (!stride && !normalise && base % elem === 0) {
      const src = new kind.ctor(buffer, base, count * size);
      return { data: asFloat && kind.ctor !== Float32Array ? Float32Array.from(src) : src, count, size };
    }
    // Interleaved or unaligned: copy element by element.
    const dv = new DataView(buffer);
    const out = asFloat ? new Float32Array(count * size) : new Uint32Array(count * size);
    const step = stride || size * elem;
    const get = (o: number): number => {
      switch (acc.componentType) {
        case 5120:
          return dv.getInt8(o);
        case 5121:
          return dv.getUint8(o);
        case 5122:
          return dv.getInt16(o, true);
        case 5123:
          return dv.getUint16(o, true);
        case 5125:
          return dv.getUint32(o, true);
        default:
          return dv.getFloat32(o, true);
      }
    };
    for (let i = 0; i < count; i++) {
      for (let c = 0; c < size; c++) {
        const v = get(base + i * step + c * elem);
        out[i * size + c] = normalise ? Math.max(v / kind.max, -1) : v;
      }
    }
    return { data: out, count, size };
  };

  const images: GltfImage[] = [];
  for (const [i, im] of (json.images ?? []).entries()) {
    let bytes: Uint8Array;
    if (im.bufferView !== undefined) {
      const bv = json.bufferViews[im.bufferView];
      bytes = new Uint8Array(buffers[bv.buffer], bv.byteOffset ?? 0, bv.byteLength);
    } else if (typeof im.uri === 'string' && im.uri.startsWith('data:')) {
      bytes = new Uint8Array(decodeDataUri(im.uri));
    } else if (typeof im.uri === 'string') {
      if (!resolve) throw new Error(`external image ${im.uri} needs a resolver`);
      bytes = new Uint8Array(await resolve(im.uri));
    } else throw new Error(`image ${i} has no data`);
    const dataUriType = typeof im.uri === 'string' ? /^data:([^;,]+)/.exec(im.uri)?.[1] : undefined;
    const mimeType = im.mimeType ?? sniffMimeType(bytes) ?? dataUriType ?? 'application/octet-stream';
    images.push({ name: im.name ?? `image ${i}`, mimeType, bytes });
  }
  const samplers = (json.samplers ?? []).map((s: Json) => gltfSampler(s));
  const textures: GltfTexture[] = (json.textures ?? []).map((t: Json) => ({
    source: t.source,
    basisuSource: t.extensions?.KHR_texture_basisu?.source,
    sampler: t.sampler !== undefined ? samplers[t.sampler] : gltfSampler(),
  }));
  const ref = (info: Json): TextureRef | undefined =>
    info && typeof info.index === 'number' ? { index: info.index, texCoord: info.texCoord ?? 0 } : undefined;

  const materials: Material[] = (json.materials ?? []).map((m: Json, i: number) => {
    const pbr = m.pbrMetallicRoughness ?? {};
    const cc = m.extensions?.KHR_materials_clearcoat;
    return {
      name: m.name ?? `material ${i}`,
      baseColor: pbr.baseColorFactor ?? [1, 1, 1, 1],
      metallic: pbr.metallicFactor ?? 1,
      roughness: pbr.roughnessFactor ?? 1,
      // KHR_materials_emissive_strength scales the factor past glTF's 0..1 (bright lamps).
      emissive: scaleEmissive(
        m.emissiveFactor ?? [0, 0, 0],
        m.extensions?.KHR_materials_emissive_strength?.emissiveStrength,
      ),
      clearcoat: cc?.clearcoatFactor ?? 0,
      clearcoatRoughness: cc?.clearcoatRoughnessFactor ?? 0,
      baseColorTexture: ref(pbr.baseColorTexture),
      metallicRoughnessTexture: ref(pbr.metallicRoughnessTexture),
      normalTexture: ref(m.normalTexture),
      normalScale: m.normalTexture?.scale ?? 1,
      occlusionTexture: ref(m.occlusionTexture),
      occlusionStrength: m.occlusionTexture?.strength ?? 1,
      emissiveTexture: ref(m.emissiveTexture),
      opacity: m.alphaMode === 'BLEND' ? (pbr.baseColorFactor?.[3] ?? 1) : undefined,
      doubleSided: m.doubleSided === true ? true : undefined,
      flake: typeof m.extras?.flake === 'number' ? m.extras.flake : undefined,
    } satisfies Material;
  });
  const defaultMaterial = materials.length;
  materials.push({ ...DEFAULT_MATERIAL });

  const meshes: Mesh[] = (json.meshes ?? []).map((m: Json, mi: number) => ({
    name: m.name ?? `mesh ${mi}`,
    primitives: m.primitives
      .filter((p: Json) => (p.mode ?? 4) === 4)
      .map((p: Json): Primitive => {
        const pos = readAccessor(p.attributes.POSITION, true);
        const positions = pos.data as Float32Array;
        let indices: Uint16Array | Uint32Array;
        if (p.indices !== undefined) {
          const idx = readAccessor(p.indices, false).data;
          indices =
            json.accessors[p.indices].componentType === 5125 || pos.count > 65535
              ? Uint32Array.from(idx)
              : Uint16Array.from(idx);
        } else {
          indices = pos.count > 65535 ? new Uint32Array(pos.count) : new Uint16Array(pos.count);
          for (let i = 0; i < pos.count; i++) indices[i] = i;
        }
        const normals =
          p.attributes.NORMAL !== undefined
            ? (readAccessor(p.attributes.NORMAL, true).data as Float32Array)
            : computeNormals(positions, indices);
        const uvs =
          p.attributes.TEXCOORD_0 !== undefined
            ? (readAccessor(p.attributes.TEXCOORD_0, true).data as Float32Array)
            : new Float32Array(pos.count * 2);
        const tangents =
          p.attributes.TANGENT !== undefined
            ? (readAccessor(p.attributes.TANGENT, true).data as Float32Array)
            : generateTangents(positions, normals, uvs, indices);
        return { positions, normals, uvs, tangents, indices, material: p.material ?? defaultMaterial };
      }),
  }));

  const nodes: Node[] = (json.nodes ?? []).map((n: Json, i: number) => ({
    name: n.name ?? `node ${i}`,
    mesh: n.mesh,
    children: n.children ?? [],
    translation: n.translation ?? [0, 0, 0],
    rotation: n.rotation ?? [0, 0, 0, 1],
    scale: n.scale ?? [1, 1, 1],
    matrix: n.matrix ? Float64Array.from(n.matrix) : undefined,
    parent: -1,
  }));
  nodes.forEach((n, i) => n.children.forEach((c) => (nodes[c].parent = i)));
  const scene = json.scenes?.[json.scene ?? 0];
  const roots: number[] = scene?.nodes ?? nodes.map((_, i) => i).filter((i) => nodes[i].parent === -1);
  const copyright =
    typeof json.asset?.copyright === 'string' && json.asset.copyright.trim() ? json.asset.copyright.trim() : undefined;
  return { meshes, nodes, materials, textures, images, roots, ...(copyright ? { copyright } : {}) };
}

export function localMatrix(node: Node, out: Mat4 = mat4()): Mat4 {
  if (node.matrix) {
    out.set(node.matrix);
    return out;
  }
  return fromTRS(out, node.translation, node.rotation, node.scale);
}

/** World matrices of every node reachable from the roots, under an optional root transform. */
export function worldMatrices(asset: GltfAsset, root?: Mat4, out: Mat4[] = []): Mat4[] {
  const local = mat4();
  const visit = (i: number, parent: Mat4) => {
    const m = (out[i] ??= mat4());
    multiply(m, parent, localMatrix(asset.nodes[i], local));
    for (const c of asset.nodes[i].children) visit(c, m);
  };
  const base = root ?? identity(mat4());
  for (const r of asset.roots) visit(r, base);
  return out;
}

export function findNode(asset: GltfAsset, name: string): number {
  return asset.nodes.findIndex((n) => n.name === name);
}

function decodeDataUri(uri: string): ArrayBuffer {
  const comma = uri.indexOf(',');
  const bin = atob(uri.slice(comma + 1));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

function computeNormals(p: Float32Array, idx: ArrayLike<number>): Float32Array {
  const n = new Float32Array(p.length);
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3,
      b = idx[t + 1] * 3,
      c = idx[t + 2] * 3;
    const e1 = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]];
    const e2 = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
    const fx = e1[1] * e2[2] - e1[2] * e2[1],
      fy = e1[2] * e2[0] - e1[0] * e2[2],
      fz = e1[0] * e2[1] - e1[1] * e2[0];
    for (const v of [a, b, c]) {
      n[v] += fx;
      n[v + 1] += fy;
      n[v + 2] += fz;
    }
  }
  for (let i = 0; i < n.length; i += 3) {
    const l = Math.hypot(n[i], n[i + 1], n[i + 2]) || 1;
    n[i] /= l;
    n[i + 1] /= l;
    n[i + 2] /= l;
  }
  return n;
}

/** The flake a car's metallic `paint` gets when its file doesn't say (`Material.flake`). */
export const PAINT_FLAKE = 0.6;

/**
 * Gives a car's `paint` material (the car kit's paint role) metallic flake when its file
 * doesn't set any and the paint is metallic (0.3 or more); solid paints stay as they are.
 */
export function paintFinish<T extends { materials: Material[] }>(asset: T): T {
  for (const m of asset.materials)
    if (m.name === 'paint' && m.flake === undefined && m.metallic >= 0.3) m.flake = PAINT_FLAKE;
  return asset;
}
