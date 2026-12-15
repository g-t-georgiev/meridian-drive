/**
 * glTF 2.0 loader (.glb and .gltf with embedded or external buffers). Pure data: no GPU
 * calls, so it runs in workers, tools and tests. Handles node rotation and scale, matrices,
 * byte strides, normalised integer attributes and 32-bit indices.
 */
import { fromTRS, identity, mat4, multiply, type Mat4, type Quat, type Vec3 } from './math.ts';

export interface Material {
  name: string;
  baseColor: [number, number, number, number];
  metallic: number;
  roughness: number;
  emissive: Vec3;
  /** KHR_materials_clearcoat: car paint's lacquer layer. */
  clearcoat: number;
  clearcoatRoughness: number;
}

export interface Primitive {
  positions: Float32Array;
  normals: Float32Array;
  uvs?: Float32Array;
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

export interface GltfAsset {
  meshes: Mesh[];
  nodes: Node[];
  materials: Material[];
  /** Root nodes of the default scene. */
  roots: number[];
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

  const materials: Material[] = (json.materials ?? []).map((m: Json, i: number) => {
    const pbr = m.pbrMetallicRoughness ?? {};
    const cc = m.extensions?.KHR_materials_clearcoat;
    return {
      name: m.name ?? `material ${i}`,
      baseColor: pbr.baseColorFactor ?? [1, 1, 1, 1],
      metallic: pbr.metallicFactor ?? 1,
      roughness: pbr.roughnessFactor ?? 1,
      emissive: m.emissiveFactor ?? [0, 0, 0],
      clearcoat: cc?.clearcoatFactor ?? 0,
      clearcoatRoughness: cc?.clearcoatRoughnessFactor ?? 0,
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
            : undefined;
        return { positions, normals, uvs, indices, material: p.material ?? defaultMaterial };
      }),
  }));

  const nodes: Node[] = (json.nodes ?? []).map((n: Json, i: number) => ({
    name: n.name ?? `node ${i}`,
    mesh: n.mesh,
    children: n.children ?? [],
    translation: n.translation ?? [0, 0, 0],
    rotation: n.rotation ?? [0, 0, 0, 1],
    scale: n.scale ?? [1, 1, 1],
    matrix: n.matrix ? Float32Array.from(n.matrix) : undefined,
    parent: -1,
  }));
  nodes.forEach((n, i) => n.children.forEach((c) => (nodes[c].parent = i)));
  const scene = json.scenes?.[json.scene ?? 0];
  const roots: number[] = scene?.nodes ?? nodes.map((_, i) => i).filter((i) => nodes[i].parent === -1);
  return { meshes, nodes, materials, roots };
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
