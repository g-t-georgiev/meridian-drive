/**
 * `bun run car-check <glb...> --spec <car.json>`: checks a car's models against the car asset
 * contract (docs/car-asset-kit.md) and its spec. Each file's level of detail comes from its
 * name (`<id>_lod1.glb`) or `--lod`; with several files, the set is checked together too.
 * Prints errors and warnings; exits 1 when there is an error. `--json` prints the reports.
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { loadGltf } from '@meridian/render';
import { checkCar, checkSet, errors, type CarSpecWheels, type Issue, type Report } from './check.ts';
import type { Lod } from './contract.ts';

const args = process.argv.slice(2);
const option = (name: string) => {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const json = args.includes('--json');
if (json) args.splice(args.indexOf('--json'), 1);
const specPath = option('--spec');
const lodOption = option('--lod');
if (!specPath || args.length === 0) {
  console.error('usage: car-check <model.glb ...> --spec <car.json> [--lod 0|1|2] [--json]');
  process.exit(2);
}
const spec = JSON.parse(readFileSync(specPath, 'utf8')) as CarSpecWheels;
if (!Array.isArray(spec.wheels)) {
  console.error(`${specPath}: no "wheels" (is it a car spec?)`);
  process.exit(2);
}

const lodOf = (file: string): Lod => {
  const n = Number(lodOption ?? /_lod([0-3])\.(glb|gltf)$/i.exec(file)?.[1] ?? 0);
  if (n !== 0 && n !== 1 && n !== 2 && n !== 3) throw new Error(`${file}: LOD ${n} (0 to 3)`);
  return n;
};

const reports: { file: string; lod: Lod; report: Report }[] = [];
const levels: Parameters<typeof checkSet>[0] = [];
let failed = false;
const print = (where: string, issues: Issue[]) => {
  for (const i of issues) console.log(`${where}: ${i.level} [${i.code}] ${i.message}`);
};
for (const file of args) {
  const bytes = new Uint8Array(readFileSync(file));
  const lod = lodOf(file);
  let report: Report;
  try {
    const asset = await loadGltf(bytes);
    report = checkCar(asset, spec, lod, bytes);
    levels.push({ lod, asset, bytes: bytes.byteLength });
  } catch (e) {
    console.log(`${basename(file)}: error [load] ${e instanceof Error ? e.message : String(e)}`);
    failed = true;
    continue;
  }
  reports.push({ file, lod, report });
  failed ||= errors(report).length > 0;
  if (!json) {
    const s = report.stats;
    console.log(
      `${basename(file)} (LOD${lod}): ${s.triangles} triangles, ${s.primitives} primitives, ` +
        `${s.size.map((v) => v.toFixed(2)).join(' × ')} m (long × wide × high)` +
        (report.credit ? `, credit: ${report.credit}` : ''),
    );
    print(basename(file), report.issues);
  }
}
const set = levels.length > 1 ? checkSet(levels) : [];
failed ||= errors(set).length > 0;
if (json) console.log(JSON.stringify({ reports, set }, null, 2));
else {
  print('set', set);
  console.log(failed ? 'car-check: FAILED' : 'car-check: ok');
}
process.exit(failed ? 1 : 0);
