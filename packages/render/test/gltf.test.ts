import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import {
  box,
  findNode,
  loadGltf,
  placeholderCarGlb,
  PLACEHOLDER_MATERIALS,
  transformPoint,
  worldMatrices,
  writeGlb,
  fromTRS,
  mat4,
  quatFromAxisAngle,
} from '../src/index.ts';

test('the placeholder car follows the naming contract', async () => {
  const car = await loadGltf(placeholderCarGlb());
  for (const name of ['body', 'wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR', 'light_head_L', 'light_tail_R']) {
    assert.ok(findNode(car, name) >= 0, `missing ${name}`);
  }
  const fl = car.nodes[findNode(car, 'wheel_FL')];
  assert.deepEqual(
    Array.from(fl.translation),
    [0.78, -0.2, 1.32].map((v) => (Math.fround(v) === v ? v : v)),
  );
  const paint = car.materials.find((m) => m.name === 'paint')!;
  assert.equal(paint.clearcoat, 1);
  assert.equal(car.materials.length, PLACEHOLDER_MATERIALS.length + 1); // + default
});

test('node rotation and scale reach world matrices', async () => {
  const glb = writeGlb(
    {
      name: 'root',
      translation: [10, 0, 0],
      rotation: quatFromAxisAngle([0, 1, 0], Math.PI / 2),
      children: [
        { name: 'child', translation: [0, 0, 1], mesh: { name: 'm', primitives: [box(0, 0, 0, 1, 1, 1, 0)] } },
      ],
    },
    PLACEHOLDER_MATERIALS.slice(0, 1),
  );
  const asset = await loadGltf(glb);
  const world = worldMatrices(asset);
  const child = findNode(asset, 'child');
  const p = transformPoint(world[child], [0, 0, 0]);
  // Child at +Z, parent turned 90 degrees about Y: +Z becomes +X.
  assert.ok(Math.abs(p[0] - 11) < 1e-5 && Math.abs(p[2]) < 1e-5, `got ${p.join(', ')}`);
  const m = fromTRS(mat4(), [0, 0, 0], [0, 0, 0, 1], [2, 3, 4]);
  assert.deepEqual(transformPoint(m, [1, 1, 1]), [2, 3, 4]);
});

test('32-bit indices survive (no 65,535 clamp)', async () => {
  const n = 70_000;
  const positions = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) positions[i * 3] = i;
  const indices = new Uint32Array([0, 1, n - 1]);
  const glb = writeGlb(
    {
      name: 'big',
      mesh: { name: 'big', primitives: [{ positions, normals: new Float32Array(n * 3), indices, material: 0 }] },
    },
    PLACEHOLDER_MATERIALS.slice(0, 1),
  );
  const asset = await loadGltf(glb);
  const prim = asset.meshes[0].primitives[0];
  assert.ok(prim.indices instanceof Uint32Array);
  assert.equal(prim.indices[2], n - 1);
});

test('interleaved, normalised and embedded-buffer .gltf files load', async () => {
  // Two vertices, stride 16: position (3 x f32) + a normalised u8 x4 colour we skip; one u8 index set.
  const buf = new ArrayBuffer(16 * 3 + 4);
  const dv = new DataView(buf);
  [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
  ].forEach((p, i) => p.forEach((v, k) => dv.setFloat32(i * 16 + k * 4, v, true)));
  [0, 1, 2].forEach((v, i) => dv.setUint8(48 + i, v));
  const b64 = Buffer.from(buf).toString('base64');
  const json = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: buf.byteLength, uri: `data:application/octet-stream;base64,${b64}` }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 48, byteStride: 16 },
      { buffer: 0, byteOffset: 48, byteLength: 3 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 1, componentType: 5121, count: 3, type: 'SCALAR' },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    nodes: [{ mesh: 0, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 6, 7, 1] }],
    scenes: [{ nodes: [0] }],
  };
  const asset = await loadGltf(new TextEncoder().encode(JSON.stringify(json)));
  const prim = asset.meshes[0].primitives[0];
  assert.deepEqual(Array.from(prim.positions), [0, 0, 0, 1, 0, 0, 0, 1, 0]);
  assert.deepEqual(Array.from(prim.indices), [0, 1, 2]);
  assert.ok(Math.abs(prim.normals[2] - 1) < 1e-6, 'computed flat normal points +Z');
  assert.deepEqual(transformPoint(worldMatrices(asset)[0], [0, 0, 0]), [5, 6, 7]);
});

test('glTF 1.0 and garbage are refused', async () => {
  await assert.rejects(loadGltf(new TextEncoder().encode('{"asset":{"version":"1.0"}}')));
  await assert.rejects(loadGltf(new Uint8Array([1, 2, 3])));
});

test("a file's credit (asset.copyright) round-trips, and none reads as none", async () => {
  const m = PLACEHOLDER_MATERIALS[0];
  const node = { name: 'n', mesh: { name: 'n', primitives: [box(0, 0, 0, 1, 1, 1, 0)] } };
  assert.equal(
    (await loadGltf(writeGlb(node, [m], [], { copyright: ' Jane Doe, CC BY 4.0 ' }))).copyright,
    'Jane Doe, CC BY 4.0',
  );
  assert.equal((await loadGltf(writeGlb(node, [m]))).copyright, undefined);
  assert.equal((await loadGltf(writeGlb(node, [m], [], { copyright: '  ' }))).copyright, undefined);
});

test('KHR_materials_emissive_strength scales the emissive factor', async () => {
  const json = {
    asset: { version: '2.0' },
    extensionsUsed: ['KHR_materials_emissive_strength'],
    materials: [
      {
        name: 'lamp',
        emissiveFactor: [1, 0.5, 0],
        extensions: { KHR_materials_emissive_strength: { emissiveStrength: 8 } },
      },
      { name: 'plain', emissiveFactor: [0.2, 0.2, 0.2] },
    ],
  };
  const asset = await loadGltf(new TextEncoder().encode(JSON.stringify(json)));
  assert.deepEqual(asset.materials[0].emissive, [8, 4, 0]);
  assert.deepEqual(asset.materials[1].emissive, [0.2, 0.2, 0.2]);
});

test('see-through and double-sided materials round-trip', async () => {
  const m = PLACEHOLDER_MATERIALS[0];
  const node = {
    name: 'n',
    mesh: { name: 'n', primitives: [box(0, 0, 0, 1, 1, 1, 0), box(0, 0, 0, 1, 1, 1, 1), box(0, 0, 0, 1, 1, 1, 2)] },
  };
  const glass = { ...m, name: 'glass', opacity: 0.4 };
  const liner = { ...m, name: 'trim', doubleSided: true };
  const asset = await loadGltf(writeGlb(node, [m, glass, liner]));
  const [a, b, c] = asset.materials;
  assert.deepEqual([a.opacity, a.doubleSided], [undefined, undefined]);
  assert.ok(Math.abs(b.opacity! - 0.4) < 1e-6);
  assert.equal(b.doubleSided, undefined);
  assert.deepEqual([c.opacity, c.doubleSided], [undefined, true]);
});

test('metallic flake round-trips through extras, and paintFinish gives metallic paint some', async () => {
  const { writeGlb, loadGltf, paintFinish, PAINT_FLAKE, plane } = await import('../src/index.ts');
  const base = {
    baseColor: [0.1, 0.2, 0.5, 1] as [number, number, number, number],
    roughness: 0.3,
    emissive: [0, 0, 0] as [number, number, number],
    clearcoat: 1,
    clearcoatRoughness: 0.03,
  };
  const glb = writeGlb({ name: 'car', mesh: { name: 'body', primitives: [plane(1, 0, 0, 1)] } }, [
    { ...base, name: 'paint', metallic: 0.6, flake: 0.3 },
  ]);
  assert.equal((await loadGltf(glb)).materials[0].flake, 0.3);
  const plain = await loadGltf(
    writeGlb({ name: 'car', mesh: { name: 'body', primitives: [plane(1, 0, 0, 1)] } }, [
      { ...base, name: 'paint', metallic: 0.6 },
    ]),
  );
  assert.equal(plain.materials[0].flake, undefined);
  assert.equal(paintFinish(plain).materials[0].flake, PAINT_FLAKE);
  const solid = await loadGltf(
    writeGlb({ name: 'car', mesh: { name: 'body', primitives: [plane(1, 0, 0, 1)] } }, [
      { ...base, name: 'paint', metallic: 0 },
    ]),
  );
  assert.equal(paintFinish(solid).materials[0].flake, undefined);
});
