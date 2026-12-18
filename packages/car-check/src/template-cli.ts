/**
 * `bun run car-template --spec <car.json> --out <template.glb>`: writes the car template for a
 * spec (./template.ts), to import into Blender and model over (docs/car-asset-kit.md).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import type { CarSpecWheels } from './check.ts';
import { carTemplateGlb } from './template.ts';

const args = process.argv.slice(2);
const option = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const [specPath, out] = [option('--spec'), option('--out')];
if (!specPath || !out) {
  console.error('usage: car-template --spec <car.json> --out <template.glb>');
  process.exit(2);
}
const spec = JSON.parse(readFileSync(specPath, 'utf8')) as CarSpecWheels;
if (!Array.isArray(spec.wheels) || spec.wheels.length === 0) {
  console.error(`${specPath}: no "wheels" (is it a car spec?)`);
  process.exit(2);
}
writeFileSync(out, carTemplateGlb(spec));
console.log(`wrote ${out}: chassis, body, ${spec.wheels.map((w) => w.name).join(', ')}, lamps; import it into Blender`);
