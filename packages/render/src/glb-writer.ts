/**
 * Writes a minimal .glb (triangle meshes, PBR materials with clearcoat, a node tree).
 * Used for the placeholder car and tests; real assets come from Blender.
 */
import type { Material, Quat, Vec3 } from './index.ts';

export interface WriterPrimitive {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint16Array | Uint32Array;
  material: number;
}

export interface WriterNode {
  name: string;
  mesh?: { name: string; primitives: WriterPrimitive[] };
  translation?: Vec3;
  rotation?: Quat;
  children?: WriterNode[];
}

export function writeGlb(root: WriterNode, materials: Material[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  const bufferViews: object[] = [];
  const accessors: object[] = [];
  const meshes: object[] = [];
  const nodes: object[] = [];

  const addView = (data: ArrayBufferView, target: number): number => {
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const pad = (4 - (byteLength % 4)) % 4;
    if (pad) {
      chunks.push(new Uint8Array(pad));
      byteLength += pad;
    }
    bufferViews.push({ buffer: 0, byteOffset: byteLength, byteLength: bytes.byteLength, target });
    chunks.push(bytes);
    byteLength += bytes.byteLength;
    return bufferViews.length - 1;
  };

  const addAccessor = (data: Float32Array | Uint16Array | Uint32Array, type: string, target: number): number => {
    const view = addView(data, target);
    const acc: Record<string, unknown> = {
      bufferView: view,
      componentType: data instanceof Float32Array ? 5126 : data instanceof Uint16Array ? 5123 : 5125,
      count: type === 'VEC3' ? data.length / 3 : data.length,
      type,
    };
    if (type === 'VEC3') {
      const min = [Infinity, Infinity, Infinity];
      const max = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < data.length; i++) {
        min[i % 3] = Math.min(min[i % 3], data[i]);
        max[i % 3] = Math.max(max[i % 3], data[i]);
      }
      Object.assign(acc, { min, max });
    }
    accessors.push(acc);
    return accessors.length - 1;
  };

  const addNode = (n: WriterNode): number => {
    const index = nodes.length;
    const out: Record<string, unknown> = { name: n.name };
    nodes.push(out);
    if (n.translation) out.translation = n.translation;
    if (n.rotation) out.rotation = n.rotation;
    if (n.mesh) {
      meshes.push({
        name: n.mesh.name,
        primitives: n.mesh.primitives.map((p) => ({
          attributes: {
            POSITION: addAccessor(p.positions, 'VEC3', 34962),
            NORMAL: addAccessor(p.normals, 'VEC3', 34962),
          },
          indices: addAccessor(p.indices, 'SCALAR', 34963),
          material: p.material,
        })),
      });
      out.mesh = meshes.length - 1;
    }
    if (n.children?.length) out.children = n.children.map(addNode);
    return index;
  };

  addNode(root);
  const json = {
    asset: { version: '2.0', generator: 'meridian-drive glb-writer' },
    extensionsUsed: materials.some((m) => m.clearcoat > 0) ? ['KHR_materials_clearcoat'] : undefined,
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes,
    meshes,
    materials: materials.map((m) => ({
      name: m.name,
      pbrMetallicRoughness: { baseColorFactor: m.baseColor, metallicFactor: m.metallic, roughnessFactor: m.roughness },
      emissiveFactor: m.emissive,
      extensions:
        m.clearcoat > 0
          ? {
              KHR_materials_clearcoat: { clearcoatFactor: m.clearcoat, clearcoatRoughnessFactor: m.clearcoatRoughness },
            }
          : undefined,
    })),
    accessors,
    bufferViews,
    buffers: [{ byteLength: align4(byteLength) }],
  };

  let jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonPadded = new Uint8Array(align4(jsonBytes.length)).fill(0x20);
  jsonPadded.set(jsonBytes);
  jsonBytes = jsonPadded;
  const binLength = align4(byteLength);
  const total = 12 + 8 + jsonBytes.length + 8 + binLength;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonBytes.length, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(jsonBytes, 20);
  let o = 20 + jsonBytes.length;
  dv.setUint32(o, binLength, true);
  dv.setUint32(o + 4, 0x004e4942, true);
  o += 8;
  for (const c of chunks) {
    out.set(c, o);
    o += c.byteLength;
  }
  return out;
}

const align4 = (n: number) => (n + 3) & ~3;
