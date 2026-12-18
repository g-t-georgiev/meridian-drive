import { readFileSync } from 'node:fs';
import { describe, expect, test, vi } from 'vite-plus/test';
import { heroCarGlb, loadGltf } from '@meridian/render';
import { carAssets, CarModels, modelSet, paintCar } from '../src/car-model.ts';

const heroJson = readFileSync(new URL('../../../crates/vehicle/cars/hero-gt.json', import.meta.url), 'utf8');
const hero = JSON.parse(heroJson) as { wheels: { name: string; position: [number, number, number]; radius: number }[] };
/** The hero spec, drawn with `model` (and a paint). */
const specWith = (model: string, paint: [number, number, number] = [0.5, 0.1, 0.1]) =>
  JSON.stringify({ ...hero, overrides: { meridian: { model, paint } } });

/** Serves the generated hero car's levels as if they were a modelled car's files. */
function files(have: Record<string, Uint8Array>) {
  const asked: string[] = [];
  const fetch = (url: string) => {
    asked.push(url);
    return have[url] ? Promise.resolve(have[url]) : Promise.reject(new Error('404'));
  };
  return { fetch, asked };
}

describe('car models', () => {
  test('a model name is a .glb set when it is a path, a URL or names a .glb', () => {
    expect(modelSet('hero-gt')).toBeUndefined();
    expect(modelSet('something')).toBeUndefined();
    expect(modelSet(undefined)).toBeUndefined();
    expect(modelSet('vela/vela-gt')).toBe('vela/vela-gt');
    expect(modelSet('vela-gt_lod0.glb')).toBe('vela-gt');
    expect(modelSet('https://cdn.example/cars/vela-gt_lod2.glb')).toBe('https://cdn.example/cars/vela-gt');
  });

  test('the generated hero car, and the placeholder for any other name', async () => {
    const models = new CarModels();
    const h = await models.glbs(specWith('hero-gt'));
    expect([h.source, h.lods.length, h.distances]).toEqual(['hero', 3, [25, 80]]);
    const p = await models.glbs(specWith('nothing'));
    expect([p.source, p.lods.length]).toEqual(['placeholder', 1]);
  });

  test('a modelled car loads from its files (relative ones under content/cars/), once, painted', async () => {
    const lod0 = heroCarGlb(hero, 0);
    const lod1 = heroCarGlb(hero, 1);
    const f = files({ '/cars/vela/vela-gt_lod0.glb': lod0, '/cars/vela/vela-gt_lod1.glb': lod1 });
    const models = new CarModels((path) => `/cars/${path}`, f.fetch);
    const spec = specWith('vela/vela-gt');
    const a = await models.glbs(spec);
    // No LOD2: two levels, LOD1 from 15 m.
    expect([a.source, a.lods, a.distances]).toEqual(['file', [lod0, lod1], [15]]);
    // Its credit (the generated car's, here) comes from LOD0.
    expect(a.credit).toBe('Meridian Drive (generated in code), MIT');
    await models.glbs(spec);
    expect(f.asked).toEqual([
      '/cars/vela/vela-gt_lod0.glb',
      '/cars/vela/vela-gt_lod1.glb',
      '/cars/vela/vela-gt_lod2.glb',
    ]);
    // On a phone (top level 1) LOD0 is never fetched: LOD1 to LOD3, from 40 and 100 m.
    const lod2 = heroCarGlb(hero, 2);
    const p = files({ 'v_lod1.glb': lod1, 'v_lod2.glb': lod2, 'v_lod3.glb': lod2 });
    const phone = await new CarModels((path) => path, p.fetch, 1).glbs(specWith('v.glb'));
    expect([phone.lods.length, phone.distances, p.asked]).toEqual([
      3,
      [40, 100],
      ['v_lod1.glb', 'v_lod2.glb', 'v_lod3.glb'],
    ]);
    const { assets } = await carAssets(models, spec);
    expect(assets.map((x) => x.materials.find((m) => m.name === 'paint')!.baseColor)).toEqual([
      [0.5, 0.1, 0.1, 1],
      [0.5, 0.1, 0.1, 1],
    ]);
    // A URL is used as it is.
    const u = files({ 'https://cdn.example/vela_lod0.glb': lod0 });
    await new CarModels((path) => `/cars/${path}`, u.fetch).glbs(specWith('https://cdn.example/vela.glb'));
    expect(u.asked[0]).toBe('https://cdn.example/vela_lod0.glb');
  });

  test('without its LOD0 a modelled car is drawn as the generated one; off the contract, it says so', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const missing = await new CarModels((p) => p, files({}).fetch).glbs(specWith('vela/vela-gt'));
    expect(missing.source).toBe('hero');
    expect(warn.mock.calls[0][0]).toMatch(/can't load LOD0.*generated car/);
    warn.mockClear();
    // A model whose wheels are not on this spec's hubs.
    const moved = {
      ...hero,
      wheels: hero.wheels.map((w) => ({ ...w, position: [w.position[0], w.position[1], w.position[2] + 0.1] })),
    };
    const off = files({ 'x_lod0.glb': heroCarGlb(moved as typeof hero, 0) });
    const loaded = await new CarModels((p) => p, off.fetch).glbs(specWith('x.glb'));
    expect(loaded.source).toBe('file');
    expect(warn.mock.calls.map((c) => String(c[0])).join('\n')).toMatch(/wheel_FL" pivot is 10\.0 cm/);
    warn.mockRestore();
  });

  test('painting changes only the paint material', async () => {
    const asset = await loadGltf(heroCarGlb(hero, 2));
    const glass = [...asset.materials.find((m) => m.name === 'glass')!.baseColor];
    paintCar(asset, specWith('hero-gt', [0, 1, 0]));
    expect(asset.materials.find((m) => m.name === 'paint')!.baseColor).toEqual([0, 1, 0, 1]);
    expect(asset.materials.find((m) => m.name === 'glass')!.baseColor).toEqual(glass);
  });
});
