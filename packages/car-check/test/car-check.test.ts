import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vite-plus/test';
import { heroCarGlb, loadGltf, type GltfAsset } from '@meridian/render';
import {
  carTemplateGlb,
  checkCar,
  checkSet,
  errors,
  imageSide,
  LOD_BUDGETS,
  warnings,
  type CarSpecWheels,
} from '../src/index.ts';

const spec = JSON.parse(
  readFileSync(new URL('../../../crates/vehicle/cars/hero-gt.json', import.meta.url), 'utf8'),
) as CarSpecWheels;
const hero = (lod: 0 | 1 | 2) => loadGltf(heroCarGlb(spec, lod));
const codes = (asset: GltfAsset, lod: 0 | 1 | 2 = 1) => errors(checkCar(asset, spec, lod)).map((i) => i.code);
const node = (a: GltfAsset, name: string) => a.nodes.find((n) => n.name === name)!;

describe('the car checker', () => {
  test('the generated hero car passes at every level of detail, and as a set', async () => {
    const levels = [];
    for (const lod of [0, 1, 2] as const) {
      const bytes = heroCarGlb(spec, lod);
      const asset = await loadGltf(bytes);
      const r = checkCar(asset, spec, lod, bytes);
      expect(r.issues, `LOD${lod}`).toEqual([]);
      expect(r.stats.triangles).toBeLessThanOrEqual(LOD_BUDGETS[lod].triangles);
      // Hubs where the spec has them, tyres its size.
      for (const w of spec.wheels) {
        const m = r.stats.wheels[w.name]!;
        m.hub.forEach((v, k) => expect(v).toBeCloseTo(w.position[k], 3));
        expect(Math.abs(m.radius - w.radius)).toBeLessThan(0.02);
      }
      expect(r.stats.size[0]).toBeGreaterThan(4);
      levels.push({ lod, asset, bytes: bytes.byteLength });
    }
    // The generated car has three levels: no LOD3 (a warning; LOD2 is drawn from 100 m too).
    expect(checkSet(levels).map((i) => i.code)).toEqual(['lod-missing']);
  });

  test('a misplaced, rotated or missing wheel, or a tyre the wrong size', async () => {
    let a = await hero(1);
    node(a, 'wheel_FL').translation[2] += 0.05;
    expect(codes(a)).toEqual(['hub']);
    a = await hero(1);
    node(a, 'wheel_RR').rotation = [0, 0.7071, 0, 0.7071];
    expect(codes(a)).toContain('wheel-transform');
    a = await hero(1);
    node(a, 'wheel_RL').name = 'wheel_back_left';
    expect(codes(a)).toEqual(['wheel-missing', 'wheel-unknown']);
    a = await hero(1);
    const big = { ...spec, wheels: spec.wheels.map((w) => ({ ...w, radius: w.radius + 0.05 })) };
    expect(errors(checkCar(a, big, 1)).map((i) => i.code)).toEqual(['radius', 'radius', 'radius', 'radius']);
  });

  test('the usual export mistakes are named: facing backwards, centimetres, the wrong up axis', async () => {
    const hint = async (f: (a: GltfAsset) => void) => {
      const a = await hero(2);
      f(a);
      return errors(checkCar(a, spec, 2)).map((i) => i.message);
    };
    // Turned half round (as a car facing +Y in Blender comes out).
    const back = await hint((a) => (node(a, 'chassis').rotation = [0, 1, 0, 0]));
    expect(back.join('\n')).toMatch(/faces backwards/);
    const big = await hint((a) => (node(a, 'chassis').scale = [100, 100, 100]));
    expect(big.join('\n')).toMatch(/centimetres/);
    expect(big.join('\n')).toMatch(/metres at scale 1/);
    // Z up left as it is: turned a quarter about X.
    const s = Math.SQRT1_2;
    const up = await hint((a) => (node(a, 'chassis').rotation = [-s, 0, 0, s]));
    expect(up.join('\n')).toMatch(/up is the wrong axis/);
  });

  test('the root, the body, stray names, materials and budgets', async () => {
    let a = await hero(1);
    node(a, 'chassis').name = 'Car';
    expect(codes(a)).toContain('root');
    a = await hero(1);
    node(a, 'body').name = 'Body';
    expect(codes(a)).toEqual(['body']);
    a = await hero(1);
    a.nodes.push({
      name: 'caliper_XY',
      children: [],
      translation: [0, 0, 0],
      rotation: [0, 0, 0, 1],
      scale: [1, 1, 1],
      parent: 0,
    });
    a.nodes[0].children.push(a.nodes.length - 1);
    expect(codes(a)).toEqual(['caliper']);
    // No paint: a warning (it can't be recoloured), and an unknown material is drawn as it is.
    a = await hero(1);
    a.materials.find((m) => m.name === 'paint')!.name = 'Paint';
    const w = warnings(checkCar(a, spec, 1)).map((i) => i.code);
    expect(w).toEqual(['paint', 'material-role']);
    // No credit: a warning, on LOD0 (the game shows LOD0's).
    a = await hero(0);
    expect(checkCar(a, spec, 0).credit).toBe('Meridian Drive (generated in code), MIT');
    a.copyright = undefined;
    expect(warnings(checkCar(a, spec, 0)).map((i) => i.code)).toEqual(['credit']);
    expect(warnings(checkCar(a, spec, 1))).toEqual([]);
    // LOD0 is far over LOD3's budget.
    const lod0 = await hero(0);
    expect(errors(checkCar(lod0, spec, 3)).map((i) => i.code)).toEqual(['triangles', 'primitives']);
  });

  test('levels must share one node tree', async () => {
    const [l0, l1] = [await hero(0), await hero(1)];
    node(l1, 'light_tail_L').name = 'light_tail_left';
    const set = checkSet([
      { lod: 0, asset: l0 },
      { lod: 1, asset: l1 },
    ]);
    expect(set.map((i) => i.code)).toEqual(['lod-tree', 'lod-missing', 'lod-missing']);
    expect(set[0].message).toMatch(/missing light_tail_L; extra light_tail_left/);
  });

  test('image sizes are read from PNG, JPEG and KTX2 headers', () => {
    const png = new Uint8Array(32);
    png.set([0x89, 0x50, 0x4e, 0x47]);
    new DataView(png.buffer).setUint32(16, 4096);
    new DataView(png.buffer).setUint32(20, 1024);
    expect(imageSide(png)).toBe(4096);
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 17, 8, 0x04, 0, 0x08, 0, 3, 0, 0]);
    expect(imageSide(jpeg)).toBe(2048);
    const ktx = new Uint8Array(32);
    ktx.set([0xab, 0x4b, 0x54, 0x58]);
    new DataView(ktx.buffer).setUint32(20, 512, true);
    new DataView(ktx.buffer).setUint32(24, 512, true);
    expect(imageSide(ktx)).toBe(512);
  });
  test('the template for a spec passes the checker, for the hero car and the sample coupe', async () => {
    const coupe = JSON.parse(
      readFileSync(new URL('../../../crates/vehicle/cars/sample-coupe.json', import.meta.url), 'utf8'),
    ) as CarSpecWheels;
    for (const s of [spec, coupe]) {
      const bytes = carTemplateGlb(s);
      const asset = await loadGltf(bytes);
      const r = checkCar(asset, s, 0, bytes);
      expect(r.issues).toEqual([]);
      // Every role has its material, and the lamps are there.
      // (The loader adds its own `default` last.)
      expect(asset.materials.map((m) => m.name).slice(0, 8)).toEqual([
        'paint',
        'glass',
        'tyre',
        'rim',
        'light_head',
        'light_tail',
        'trim',
        'chrome',
      ]);
      for (const n of ['light_head_L', 'light_head_R', 'light_tail_L', 'light_tail_R'])
        expect(asset.nodes.some((x) => x.name === n)).toBe(true);
    }
  });
});
