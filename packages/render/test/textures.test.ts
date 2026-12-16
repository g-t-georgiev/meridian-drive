import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { test } from 'vite-plus/test';
import {
  box,
  DEFAULT_SAMPLER,
  DEFAULT_TEXELS,
  defaultTextureFor,
  encodePng,
  generateTangents,
  gltfSampler,
  isSrgbSlot,
  loadGltf,
  mipLevelCount,
  placeholderCarGlb,
  PLACEHOLDER_MATERIALS,
  plane,
  sniffMimeType,
  TEXTURE_SLOTS,
  treadNormalMapPng,
  writeGlb,
  type Material,
} from '../src/index.ts';

const close = (a: ArrayLike<number>, b: ArrayLike<number>, eps = 1e-5) =>
  a.length === b.length && Array.from(a).every((v, i) => Math.abs(v - b[i]) < eps);

test('generated tangents follow +U, with the bitangent towards image up (decreasing V)', () => {
  // plane(): U along +X, V along +Z, normal +Y.
  const p = plane(1, 0, 0);
  const t = generateTangents(p.positions, p.normals, p.uvs!, p.indices);
  for (let v = 0; v < 4; v++)
    assert.ok(close(t.subarray(v * 4, v * 4 + 4), [1, 0, 0, 1]), `vertex ${v}: ${Array.from(t).join(', ')}`);
  // cross(N, T) * w = cross(+Y, +X) = -Z: towards decreasing V.

  // Mirrored U flips the tangent and the handedness, keeping the bitangent.
  const mirrored = p.uvs!.map((x, i) => (i % 2 === 0 ? -x : x));
  const m = generateTangents(p.positions, p.normals, mirrored, p.indices);
  assert.ok(close(m.subarray(0, 4), [-1, 0, 0, -1]), Array.from(m.subarray(0, 4)).join(', '));
});

test('tangents are unit length and orthogonal to normals, even without usable UVs', () => {
  const b = box(0, 0, 0, 1, 2, 3, 0);
  const cases = [b.uvs!, new Float32Array(b.uvs!.length)];
  for (const uvs of cases) {
    const t = generateTangents(b.positions, b.normals, uvs, b.indices);
    for (let v = 0; v < b.positions.length / 3; v++) {
      const [x, y, z, w] = t.subarray(v * 4, v * 4 + 4);
      const n = b.normals.subarray(v * 3, v * 3 + 3);
      assert.ok(Math.abs(Math.hypot(x, y, z) - 1) < 1e-5);
      assert.ok(Math.abs(x * n[0] + y * n[1] + z * n[2]) < 1e-5);
      assert.ok(w === 1 || w === -1);
    }
  }
});

test('glTF samplers map to WebGPU filters and address modes', () => {
  assert.deepEqual(gltfSampler(), DEFAULT_SAMPLER);
  assert.deepEqual(gltfSampler({ magFilter: 9728, minFilter: 9729, wrapS: 33071, wrapT: 33648 }), {
    magFilter: 'nearest',
    minFilter: 'linear',
    mipmapFilter: 'nearest',
    addressModeU: 'clamp-to-edge',
    addressModeV: 'mirror-repeat',
    mipmaps: false,
    maxAnisotropy: 1,
  });
  const lmn = gltfSampler({ minFilter: 9985 });
  assert.equal(lmn.minFilter, 'linear');
  assert.equal(lmn.mipmapFilter, 'nearest');
  assert.equal(lmn.mipmaps, true);
  assert.equal(lmn.maxAnisotropy, 1, 'anisotropy needs linear filtering everywhere');
  const nml = gltfSampler({ minFilter: 9986 });
  assert.equal(nml.minFilter, 'nearest');
  assert.equal(nml.mipmapFilter, 'linear');
  assert.equal(gltfSampler({ minFilter: 9987, magFilter: 9729 }).maxAnisotropy, DEFAULT_SAMPLER.maxAnisotropy);
});

test('mip level counts go down to 1x1', () => {
  assert.equal(mipLevelCount(1, 1), 1);
  assert.equal(mipLevelCount(2, 1), 2);
  assert.equal(mipLevelCount(256, 256), 9);
  assert.equal(mipLevelCount(300, 17), 9);
  assert.equal(mipLevelCount(1, 1024), 11);
});

test('empty slots get neutral defaults; colour slots are sRGB', () => {
  assert.deepEqual(TEXTURE_SLOTS, ['baseColor', 'metallicRoughness', 'normal', 'occlusion', 'emissive']);
  assert.equal(defaultTextureFor('normal'), 'flatNormal');
  for (const slot of ['baseColor', 'metallicRoughness', 'occlusion', 'emissive'] as const)
    assert.equal(defaultTextureFor(slot), 'white');
  assert.deepEqual(DEFAULT_TEXELS.flatNormal, [128, 128, 255, 255]);
  assert.deepEqual(DEFAULT_TEXELS.black, [0, 0, 0, 255]);
  assert.deepEqual(
    TEXTURE_SLOTS.filter((s) => isSrgbSlot(s)),
    ['baseColor', 'emissive'],
  );
});

test('PNGs encode losslessly and are recognised by their magic bytes', () => {
  const rgba = Uint8Array.from({ length: 3 * 2 * 4 }, (_, i) => (i * 37) & 255);
  const png = encodePng(3, 2, rgba);
  assert.equal(sniffMimeType(png), 'image/png');
  const dv = new DataView(png.buffer);
  assert.equal(dv.getUint32(16), 3);
  assert.equal(dv.getUint32(20), 2);
  // IDAT follows IHDR (8 signature + 25 IHDR chunk bytes).
  const idatLength = dv.getUint32(33);
  const raw = inflateSync(png.subarray(41, 41 + idatLength));
  for (let y = 0; y < 2; y++) {
    assert.equal(raw[y * 13], 0, 'filter byte');
    assert.deepEqual(Array.from(raw.subarray(y * 13 + 1, y * 13 + 13)), Array.from(rgba.subarray(y * 12, y * 12 + 12)));
  }
  assert.equal(sniffMimeType(new Uint8Array([0xff, 0xd8, 0xff])), 'image/jpeg');
  assert.equal(sniffMimeType(new Uint8Array([0xab, 0x4b, 0x54, 0x58])), 'image/ktx2');
});

test('textured materials, images and samplers round-trip through a .glb', async () => {
  const png = encodePng(1, 1, new Uint8Array([10, 20, 30, 255]));
  const material: Material = {
    ...PLACEHOLDER_MATERIALS[0],
    baseColorTexture: { index: 0 },
    metallicRoughnessTexture: { index: 1 },
    occlusionTexture: { index: 1 },
    occlusionStrength: 0.5,
    normalTexture: { index: 2 },
    normalScale: 0.8,
    emissiveTexture: { index: 0 },
  };
  const glb = writeGlb(
    { name: 'n', mesh: { name: 'm', primitives: [plane(1, 0, 0)] } },
    [material],
    [
      { image: png, mimeType: 'image/png', sampler: { magFilter: 9728, wrapS: 33071 } },
      { image: png, mimeType: 'image/png' },
      { image: treadNormalMapPng(8), mimeType: 'image/png' },
    ],
  );
  const asset = await loadGltf(glb);
  assert.equal(asset.images.length, 3);
  assert.equal(asset.images[0].mimeType, 'image/png');
  assert.deepEqual(Array.from(asset.images[0].bytes), Array.from(png));
  assert.equal(asset.textures[0].source, 0);
  assert.equal(asset.textures[0].sampler.magFilter, 'nearest');
  assert.equal(asset.textures[0].sampler.addressModeU, 'clamp-to-edge');
  assert.deepEqual(asset.textures[1].sampler, DEFAULT_SAMPLER);
  const m = asset.materials[0];
  assert.deepEqual(m.baseColorTexture, { index: 0, texCoord: 0 });
  assert.deepEqual(m.metallicRoughnessTexture, { index: 1, texCoord: 0 });
  assert.deepEqual(m.occlusionTexture, { index: 1, texCoord: 0 });
  assert.equal(m.occlusionStrength, 0.5);
  assert.deepEqual(m.normalTexture, { index: 2, texCoord: 0 });
  assert.ok(Math.abs(m.normalScale! - 0.8) < 1e-6);
  assert.deepEqual(m.emissiveTexture, { index: 0, texCoord: 0 });
  const prim = asset.meshes[0].primitives[0];
  assert.ok(close(prim.uvs, plane(1, 0, 0).uvs!));
  assert.equal(prim.tangents.length, 16);
});

test('the placeholder car carries UVs, tangents and a tread normal map', async () => {
  const car = await loadGltf(placeholderCarGlb());
  const tyre = car.materials.find((m) => m.name === 'tyre')!;
  assert.ok(tyre.normalTexture);
  assert.equal(car.images[car.textures[tyre.normalTexture.index].source!].mimeType, 'image/png');
  for (const mesh of car.meshes)
    for (const p of mesh.primitives) {
      assert.equal(p.uvs.length, (p.positions.length / 3) * 2);
      assert.equal(p.tangents.length, (p.positions.length / 3) * 4);
      assert.ok(p.tangents.every(Number.isFinite));
    }
});

test('TANGENT attributes are kept; missing UVs become zeros; KTX2 sources are recorded', async () => {
  const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const tan = new Float32Array([0, 1, 0, -1, 0, 1, 0, -1, 0, 1, 0, -1]);
  const buf = new Uint8Array(pos.byteLength + tan.byteLength + 4);
  buf.set(new Uint8Array(pos.buffer), 0);
  buf.set(new Uint8Array(tan.buffer), pos.byteLength);
  buf.set([0xab, 0x4b, 0x54, 0x58], pos.byteLength + tan.byteLength);
  const json = {
    asset: { version: '2.0' },
    extensionsUsed: ['KHR_texture_basisu'],
    buffers: [
      {
        byteLength: buf.byteLength,
        uri: `data:application/octet-stream;base64,${Buffer.from(buf).toString('base64')}`,
      },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 48 },
      { buffer: 0, byteOffset: 84, byteLength: 4 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC4' },
    ],
    images: [{ bufferView: 2, mimeType: 'image/ktx2' }],
    textures: [{ extensions: { KHR_texture_basisu: { source: 0 } } }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, TANGENT: 1 }, material: 0 }] }],
    nodes: [{ mesh: 0 }],
  };
  const asset = await loadGltf(new TextEncoder().encode(JSON.stringify(json)));
  const prim = asset.meshes[0].primitives[0];
  assert.deepEqual(Array.from(prim.tangents), Array.from(tan));
  assert.deepEqual(Array.from(prim.uvs), [0, 0, 0, 0, 0, 0]);
  assert.equal(asset.textures[0].source, undefined);
  assert.equal(asset.textures[0].basisuSource, 0);
  assert.equal(asset.images[0].mimeType, 'image/ktx2');
});
