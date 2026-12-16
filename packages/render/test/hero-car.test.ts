import { describe, expect, test } from 'vite-plus/test';
import { heroCarGlb, heroCarLod, type HeroCarSpec } from '../src/hero-car.ts';
import { loadGltf } from '../src/gltf.ts';
import hero from '../../../crates/vehicle/cars/hero-gt.json' with { type: 'json' };

const spec: HeroCarSpec = {
  wheels: hero.wheels.map((w) => ({
    name: w.name,
    position: w.position as [number, number, number],
    radius: w.radius,
  })),
  paint: hero.overrides.meridian.paint as [number, number, number],
};

const triangles = (asset: Awaited<ReturnType<typeof loadGltf>>) =>
  asset.meshes.reduce((n, m) => n + m.primitives.reduce((k, p) => k + p.indices.length / 3, 0), 0);

describe('hero car', () => {
  test('every level has the same node tree, rooted at chassis, wheels at the spec hubs', async () => {
    const lods = await Promise.all(([0, 1, 2] as const).map((l) => loadGltf(heroCarGlb(spec, l))));
    const names = lods.map((a) => a.nodes.map((n) => n.name));
    expect(names[0][0]).toBe('chassis');
    expect(names[1]).toEqual(names[0]);
    expect(names[2]).toEqual(names[0]);
    for (const w of spec.wheels) {
      const node = lods[0].nodes.find((n) => n.name === w.name)!;
      expect(node.translation).toEqual(w.position);
    }
    for (const n of ['body', 'light_head_L', 'light_head_R', 'light_tail_L', 'light_tail_R'])
      expect(names[0]).toContain(n);
  });

  test('detail falls with each level', async () => {
    const [t0, t1, t2] = await Promise.all(
      ([0, 1, 2] as const).map(async (l) => triangles(await loadGltf(heroCarGlb(spec, l)))),
    );
    expect(t0).toBeGreaterThan(t1 * 2);
    expect(t1).toBeGreaterThan(t2 * 2);
    expect(t2).toBeLessThan(1000);
    expect(t0).toBeLessThan(40_000);
  });

  test('the paint comes from the spec and is clearcoated', async () => {
    const asset = await loadGltf(heroCarGlb(spec));
    const paint = asset.materials.find((m) => m.name === 'paint')!;
    expect(paint.baseColor.slice(0, 3).map((v) => Math.round(v * 100) / 100)).toEqual(spec.paint);
    expect(paint.clearcoat).toBe(1);
  });

  test('the body stays inside the chassis length and clears the ground', async () => {
    const asset = await loadGltf(heroCarGlb(spec, 1));
    const body = asset.meshes[asset.nodes.find((n) => n.name === 'body')!.mesh!];
    let [minY, minZ, maxZ] = [Infinity, Infinity, -Infinity];
    for (const p of body.primitives)
      for (let i = 0; i < p.positions.length; i += 3) {
        minY = Math.min(minY, p.positions[i + 1]);
        minZ = Math.min(minZ, p.positions[i + 2]);
        maxZ = Math.max(maxZ, p.positions[i + 2]);
      }
    expect(minZ).toBeGreaterThan(-2.35);
    expect(maxZ).toBeLessThan(2.35);
    // Wheels touch the ground at hub y - radius; the body sits above that.
    const ground = Math.min(...spec.wheels.map((w) => w.position[1] - w.radius));
    expect(minY).toBeGreaterThan(ground + 0.1);
  });

  test('levels are picked by distance', () => {
    expect([heroCarLod(5), heroCarLod(40), heroCarLod(200)]).toEqual([0, 1, 2]);
  });
});
