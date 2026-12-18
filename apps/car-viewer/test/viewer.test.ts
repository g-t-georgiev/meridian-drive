import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vite-plus/test';
import { heroCarGlb } from '@meridian/render';
import {
  droppedSet,
  generatedSet,
  groundOf,
  hexToLinear,
  levelAt,
  linearToHex,
  loadCar,
  lodOfName,
  paintMap,
  repoCars,
  SHOWCASE_SHOTS,
  shotView,
  tally,
  type ViewerSpec,
} from '../src/viewer.ts';

const spec = (id: string) =>
  JSON.parse(readFileSync(new URL(`../../../crates/vehicle/cars/${id}.json`, import.meta.url), 'utf8')) as ViewerSpec;
const hero = spec('hero-gt');
const coupe = spec('sample-coupe');
const file = (name: string, bytes: Uint8Array) => ({ name, bytes });

describe('car viewer', () => {
  test('the generated hero car and its template pass the checker; the placeholder does not', async () => {
    const h = await loadCar(generatedSet('hero', hero));
    expect(h.set.levels.map((l) => l.lod)).toEqual([0, 1, 2]);
    expect(tally(h).errors).toBe(0);
    expect(tally(await loadCar(generatedSet('template', coupe))).errors).toBe(0);
    // The placeholder car is not built to any spec's wheels.
    expect(tally(await loadCar(generatedSet('placeholder', hero))).errors).toBeGreaterThan(0);
  });

  test('dropped files: levels by name, the spec from a .json, problems named', async () => {
    expect([lodOfName('vela_lod2.glb'), lodOfName('VELA_LOD1.GLB'), lodOfName('vela.glb')]).toEqual([2, 1, 0]);
    const lods = [heroCarGlb(hero, 0), heroCarGlb(hero, 1), heroCarGlb(hero, 2)];
    const spec = new TextEncoder().encode(JSON.stringify(hero));
    const { set, problems } = droppedSet(
      [file('h_lod2.glb', lods[2]), file('h_lod0.glb', lods[0]), file('hero-gt.json', spec), file('notes.txt', spec)],
      coupe,
    );
    expect(set!.levels.map((l) => l.name)).toEqual(['h_lod0.glb', 'h_lod2.glb']);
    expect(set!.spec.id).toBe('hero-gt');
    expect(problems).toEqual(['notes.txt: not a .glb or a .json spec']);
    const car = await loadCar(set!);
    // Passes, but LOD1 and LOD3 are missing (warnings).
    expect(tally(car)).toEqual({ errors: 0, warnings: 2 });
    expect(car.setIssues.map((i) => i.message)).toEqual([
      'no LOD1: the next level is drawn instead',
      'no LOD3: the level before it is drawn out to any distance',
    ]);

    // Without a spec, the one picked; checked against the wrong one, the hubs fail.
    const wrong = droppedSet([file('h_lod0.glb', lods[0])], coupe);
    expect(wrong.set!.spec).toBe(coupe);
    const report = (await loadCar(wrong.set!)).reports[0];
    expect(report.issues.filter((i) => i.code === 'hub')).toHaveLength(4);

    expect(droppedSet([file('x.json', new TextEncoder().encode('{}'))], hero).problems).toEqual([
      'x.json is not a car spec (no "wheels")',
      'no .glb file dropped',
    ]);
    expect(droppedSet([file('a_lod0.glb', lods[0]), file('b_lod0.glb', lods[1])], hero).problems).toEqual([
      'two files for LOD0: using a_lod0.glb',
    ]);
  });

  test('the level drawn: by distance as the game does, or fixed (the nearest the car has)', () => {
    expect([levelAt([0, 1, 2], 10), levelAt([0, 1, 2], 30), levelAt([0, 1, 2], 100)]).toEqual([0, 1, 2]);
    expect(levelAt([0, 1, 2], 10, 2)).toBe(2);
    // A car with LOD0 and LOD2 only: LOD1's distance draws LOD0.
    expect([levelAt([0, 2], 30), levelAt([0, 2], 100), levelAt([0, 2], 5, 1)]).toEqual([0, 1, 0]);
    expect(levelAt([0], 100, 2)).toBe(0);
  });

  test('paint: hex and linear colours, and only the paint material repainted', async () => {
    expect(hexToLinear('#ffffff')).toEqual([1, 1, 1]);
    expect(hexToLinear('#000000')).toEqual([0, 0, 0]);
    expect(hexToLinear('#808080')[0]).toBeCloseTo(0.2159, 3);
    for (const hex of ['#d01818', '#0a2a6c', '#808080']) expect(linearToHex(hexToLinear(hex))).toBe(hex);
    const car = await loadCar(generatedSet('hero', hero));
    const map = paintMap(car.assets[0], [1, 0, 0]);
    expect([...map.keys()].map((m) => m.name)).toEqual(['paint']);
    expect([...map.values()][0].baseColor).toEqual([1, 0, 0, 1]);
  });

  test('the ground sits under the lowest tyre', () => {
    expect(groundOf(hero)).toBeCloseTo(-0.55, 6);
  });
  test("the repository's modelled cars, each with the spec that names it", () => {
    const coupe7 = spec('coupe-proto7');
    const urls = {
      '../../../content/cars/coupe-proto7/coupe-proto7_lod1.glb': '/a1',
      '../../../content/cars/coupe-proto7/coupe-proto7_lod0.glb': '/a0',
      '../../../content/cars/orphan/orphan_lod0.glb': '/o0',
      '../../../content/cars/readme.glb': '/x',
    };
    expect(repoCars(urls, [hero, coupe7])).toEqual([
      {
        base: 'coupe-proto7/coupe-proto7',
        spec: coupe7,
        files: [
          { lod: 0, name: 'coupe-proto7_lod0.glb', url: '/a0' },
          { lod: 1, name: 'coupe-proto7_lod1.glb', url: '/a1' },
        ],
      },
    ]);
  });
  test("the showcase's cameras, put on the car's ground", () => {
    // The coupe's ground is 0.532 m below its centre of mass.
    const ground = -0.532;
    for (const shot of Object.values(SHOWCASE_SHOTS)) {
      const v = shotView(shot, ground);
      // The orbit camera's position from these settings is the shot's, on the car's ground.
      const cp = Math.cos(v.pitch);
      const position = [
        v.target[0] + Math.sin(v.yaw) * cp * v.distance,
        v.target[1] + Math.sin(v.pitch) * v.distance,
        v.target[2] + Math.cos(v.yaw) * cp * v.distance,
      ];
      const want = [shot.position[0], shot.position[1] + ground, shot.position[2]];
      position.forEach((x, i) => expect(x).toBeCloseTo(want[i], 9));
      expect(v.target[1]).toBeCloseTo(shot.target[1] + ground, 9);
      expect(v.fovY).toBeCloseTo((shot.fovY * Math.PI) / 180, 12);
    }
    // The front shot looks from the car's front left (+Z forward, +X left) and from above.
    const front = shotView(SHOWCASE_SHOTS.front, 0);
    expect([front.yaw < 0, front.pitch > 0]).toEqual([true, true]);
  });
});
