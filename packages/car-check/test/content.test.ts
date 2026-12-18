// Every modelled car in the repository (content/cars/**/<id>_lodN.glb) is credited and fits
// the car spec that draws it: its LOD0 has a credit (glTF asset.copyright), DATA_SOURCES.md
// lists its files, and a spec in crates/vehicle/cars/ that names it passes car-check.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vite-plus/test';
import { loadGltf } from '@meridian/render';
import { checkCar, checkSet, errors, type CarSpecWheels, type Lod } from '../src/index.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const carsDir = join(root, 'content', 'cars');
const walk = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith('.glb') ? [join(dir, e.name)] : [],
      )
    : [];

/** The modelled cars: each set's base path under content/cars/ and its files by level. */
const sets = new Map<string, Map<Lod, string>>();
for (const file of walk(carsDir)) {
  const m = /^(.*)_lod([0-3])\.glb$/.exec(relative(carsDir, file).replaceAll('\\', '/'));
  if (!m) throw new Error(`${file}: a car's files are named <id>_lod0.glb, _lod1, _lod2, _lod3`);
  if (!sets.has(m[1])) sets.set(m[1], new Map());
  sets.get(m[1])!.set(Number(m[2]) as Lod, file);
}
type Spec = CarSpecWheels & { id: string; overrides?: { meridian?: { model?: string } } };
const specs = readdirSync(join(root, 'crates', 'vehicle', 'cars'))
  .filter((f) => f.endsWith('.json') && !f.endsWith('.schema.json'))
  .map((f) => JSON.parse(readFileSync(join(root, 'crates', 'vehicle', 'cars', f), 'utf8')) as Spec);
const dataSources = readFileSync(join(root, 'DATA_SOURCES.md'), 'utf8');

describe('modelled cars in content/cars', () => {
  test('there is a list (it may be empty)', () => {
    expect(sets.size).toBeGreaterThanOrEqual(0);
  });

  for (const [base, files] of sets)
    test(`${base}: credited, listed and fits its spec`, async () => {
      const levels = await Promise.all(
        [...files].map(async ([lod, file]) => {
          const bytes = new Uint8Array(readFileSync(file));
          return { lod, bytes, asset: await loadGltf(bytes) };
        }),
      );
      const lod0 = levels.find((l) => l.lod === 0);
      expect(lod0, `${base}_lod0.glb is missing`).toBeDefined();
      expect(lod0!.asset.copyright, `${base}_lod0.glb has no credit (the exporter's Copyright field)`).toBeTruthy();
      expect(dataSources, `DATA_SOURCES.md does not list content/cars/${base}`).toContain(`content/cars/${base}`);
      const spec = specs.find((s) => s.overrides?.meridian?.model === base);
      expect(spec, `no car spec in crates/vehicle/cars/ has overrides.meridian.model "${base}"`).toBeDefined();
      for (const l of levels) expect(errors(checkCar(l.asset, spec!, l.lod, l.bytes)), `LOD${l.lod}`).toEqual([]);
      expect(errors(checkSet(levels.map((l) => ({ ...l, bytes: l.bytes.byteLength }))))).toEqual([]);
    });
});
