/**
 * `bun run car-ktx2 <car_lod0.glb> [more.glb…] [--fit] [--no-rdo]`: recompresses each file's
 * PNG textures into KTX2 (Basis Universal UASTC) in place, after keeping the original as
 * `<name>.png-textures.glb` (./ktx2.ts, docs/car-asset-kit.md).
 */
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { compressGlbTextures } from './ktx2.ts';

const args = process.argv.slice(2);
const files = args.filter((a) => !a.startsWith('--'));
if (!files.length) {
  console.error('usage: car-ktx2 <car_lod0.glb> [more.glb…] [--fit] [--no-rdo]');
  process.exit(2);
}
const kb = (n: number) => `${(n / 1024).toFixed(0)} KB`;
for (const file of files) {
  const before = readFileSync(file);
  const { glb, images } = await compressGlbTextures(new Uint8Array(before), {
    fit: args.includes('--fit'),
    rdo: !args.includes('--no-rdo'),
  });
  for (const im of images)
    console.log(
      `  ${im.name ?? `image ${im.index}`} (${im.kind}, ${im.width}x${im.height}): ${kb(im.before)}` +
        (im.after !== undefined ? ` → ${kb(im.after)} KTX2` : '') +
        (im.note ? `; ${im.note}` : ''),
    );
  if (glb.length === before.length && images.every((im) => im.after === undefined)) {
    console.log(`${file}: no PNG textures to compress`);
    continue;
  }
  const backup = file.replace(/\.glb$/i, '.png-textures.glb');
  if (!existsSync(backup)) copyFileSync(file, backup);
  writeFileSync(file, glb);
  console.log(`${file}: ${kb(before.length)} → ${kb(glb.length)} (original kept as ${backup})`);
}
