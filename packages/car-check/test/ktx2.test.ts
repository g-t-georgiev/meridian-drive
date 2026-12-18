import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { describe, expect, test } from 'vite-plus/test';
import { DEFAULT_MATERIAL, loadGltf, writeGlb } from '@meridian/render';
import { startBasis, transcodeKtx2, type BasisFactory } from '@meridian/render/ktx2';
import { compressGlbTextures, readGlb } from '../src/ktx2.ts';

/** Binomial's transcoder build vendored in the render package, as the game loads it, in Node. */
async function transcoder() {
  const script = fileURLToPath(new URL('../../render/vendor/basis-universal/basis_transcoder.js', import.meta.url));
  const require = createRequire(script);
  // A classic script in a `"type": "module"` package: evaluated, as a <script> tag runs it.
  // eslint-disable-next-line typescript/no-implied-eval
  const factory = new Function('require', '__filename', '__dirname', `${readFileSync(script, 'utf8')}\nreturn BASIS;`)(
    require,
    script,
    dirname(script),
  ) as BasisFactory;
  const wasm = readFileSync(script.replace(/\.js$/, '.wasm'));
  return startBasis(factory, wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength));
}

/** A 64x32 PNG: a horizontal red ramp, green 128, a vertical blue ramp, opaque. */
function rampPng(): Uint8Array {
  const png = new PNG({ width: 64, height: 32 });
  for (let y = 0; y < 32; y++)
    for (let x = 0; x < 64; x++) {
      const i = (y * 64 + x) * 4;
      png.data.set([x * 4, 128, y * 8, 255], i);
    }
  return new Uint8Array(PNG.sync.write(png));
}

function texturedQuad(textures: { image: Uint8Array; mimeType: string }[]) {
  const material = {
    ...DEFAULT_MATERIAL,
    name: 'paint',
    baseColorTexture: { index: 0, texCoord: 0 },
    ...(textures.length > 1 ? { normalTexture: { index: 1, texCoord: 0, scale: 1 } } : {}),
  };
  return writeGlb(
    {
      name: 'quad',
      mesh: {
        name: 'quad',
        primitives: [
          {
            positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
            normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
            uvs: new Float32Array([0, 1, 1, 1, 1, 0, 0, 0]),
            indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
            material: 0,
          },
        ],
      },
    },
    [material],
    textures,
  );
}

const allFormats = { has: () => true };
const noFormats = { has: () => false };
const only = (name: string) => ({ has: (f: string) => f === name });

describe('KTX2 car textures', () => {
  test('PNG textures become KTX2 (UASTC) through KHR_texture_basisu, and the mesh is untouched', async () => {
    const before = texturedQuad([
      { image: rampPng(), mimeType: 'image/png' },
      { image: rampPng(), mimeType: 'image/png' },
    ]);
    const { glb, images } = await compressGlbTextures(before);
    expect(images.map((im) => [im.kind, im.width, im.height, im.after !== undefined])).toEqual([
      ['color', 64, 32, true],
      ['normal', 64, 32, true],
    ]);
    const { json } = readGlb(glb);
    expect(json.extensionsRequired).toContain('KHR_texture_basisu');
    const asset = await loadGltf(glb);
    expect(asset.images.map((im) => im.mimeType)).toEqual(['image/ktx2', 'image/ktx2']);
    expect(asset.textures.map((t) => [t.source, t.basisuSource])).toEqual([
      [undefined, 0],
      [undefined, 1],
    ]);
    const original = await loadGltf(before);
    expect(asset.meshes[0].primitives[0].positions).toEqual(original.meshes[0].primitives[0].positions);
    expect(asset.meshes[0].primitives[0].indices).toEqual(original.meshes[0].primitives[0].indices);
  });

  test('the game transcodes them back: close to the original pixels, with every mip level', async () => {
    const { glb } = await compressGlbTextures(texturedQuad([{ image: rampPng(), mimeType: 'image/png' }]), {
      rdo: false,
    });
    const asset = await loadGltf(glb);
    const basis = await transcoder();
    const rgba = transcodeKtx2(basis, asset.images[0].bytes, noFormats);
    expect(rgba.target.format).toBe('rgba8unorm');
    expect(rgba.levels.map((l) => [l.width, l.height])).toEqual([
      [64, 32],
      [32, 16],
      [16, 8],
      [8, 4],
      [4, 2],
      [2, 1],
      [1, 1],
    ]);
    const level0 = rgba.levels[0].data;
    let worst = 0;
    for (let y = 0; y < 32; y++)
      for (let x = 0; x < 64; x++) {
        const i = (y * 64 + x) * 4;
        const want = [x * 4, 128, y * 8, 255];
        for (let c = 0; c < 4; c++) worst = Math.max(worst, Math.abs(level0[i + c] - want[c]));
      }
    expect(worst).toBeLessThanOrEqual(8);
  });

  test('each device gets the block format it has, a quarter of RGBA in size', async () => {
    const { glb } = await compressGlbTextures(texturedQuad([{ image: rampPng(), mimeType: 'image/png' }]));
    const bytes = (await loadGltf(glb)).images[0].bytes;
    const basis = await transcoder();
    const formats = [
      allFormats,
      only('texture-compression-bc'),
      only('texture-compression-etc2'),
      only('texture-compression-astc'),
    ].map((features) => {
      const t = transcodeKtx2(basis, bytes, features);
      return [t.target.format, t.target.srgbFormat, t.levels[0].data.length];
    });
    // 64x32 at 16 bytes per 4x4 block: 2048 bytes, against 8192 as RGBA.
    expect(formats).toEqual([
      ['astc-4x4-unorm', 'astc-4x4-unorm-srgb', 2048],
      ['bc7-rgba-unorm', 'bc7-rgba-unorm-srgb', 2048],
      ['etc2-rgba8unorm', 'etc2-rgba8unorm-srgb', 2048],
      ['astc-4x4-unorm', 'astc-4x4-unorm-srgb', 2048],
    ]);
  });

  test('JPEG, odd sizes and images over the encoder limit stay as they are, with a note', async () => {
    const odd = new PNG({ width: 30, height: 30 });
    odd.data.fill(255);
    const before = texturedQuad([
      { image: new Uint8Array(PNG.sync.write(odd)), mimeType: 'image/png' },
      { image: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), mimeType: 'image/jpeg' },
    ]);
    const { glb, images } = await compressGlbTextures(before);
    expect(glb).toBe(before);
    expect(images.map((im) => im.note)).toEqual([
      '30x30 is not a multiple of 4: left as PNG',
      'image/jpeg: left as it is (export PNG to compress it)',
    ]);
  });
});
