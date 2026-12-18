// Puts the car viewer's renders of the Coupe Proto-7 beside the car-showcase's, shot by shot,
// so each car-graphics step can be judged against the same yardstick. For each of the three
// cameras it writes compare-<shot>.png (the showcase's render left, ours right) and
// diff-<shot>.png (the per-pixel difference, brighter where they differ), and prints the mean
// difference: lower is closer.
//
//   bun scripts/compare.ts <ours> <showcase> [out]
//
// <ours> holds the smoke test's coupe-<light>-<shot>.png (test-output/, or CI's sandbox-render
// artifact); <showcase> the car-showcase project's renders/ (<shot>.png and studio-<shot>.png).
// Our grey studio is compared with the showcase's studio-*.png, and our day light with its own
// showcase lighting is not compared (the showcase's is a dark set with bloom).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PNG } from 'pngjs';

const [ours, showcase, out = ours] = process.argv.slice(2);
if (!ours || !showcase) {
  console.error('usage: bun scripts/compare.ts <ours> <showcase> [out]');
  process.exit(2);
}
mkdirSync(out, { recursive: true });

const read = (path: string) => PNG.sync.read(readFileSync(path));
const GAP = 16;

for (const shot of ['front', 'rear', 'side']) {
  const a = read(join(showcase, `studio-${shot}.png`));
  const b = read(join(ours, `coupe-showcase-${shot}.png`));
  if (a.width !== b.width || a.height !== b.height)
    throw new Error(`${shot}: the showcase's is ${a.width} × ${a.height}, ours ${b.width} × ${b.height}`);
  const [w, h] = [a.width, a.height];

  const pair = new PNG({ width: w * 2 + GAP, height: h });
  pair.data.fill(255);
  PNG.bitblt(a, pair, 0, 0, w, h, 0, 0);
  PNG.bitblt(b, pair, 0, 0, w, h, w + GAP, 0);
  writeFileSync(join(out, `compare-${shot}.png`), PNG.sync.write(pair));

  const diff = new PNG({ width: w, height: h });
  let sum = 0;
  for (let i = 0; i < w * h * 4; i += 4) {
    const d =
      (Math.abs(a.data[i] - b.data[i]) +
        Math.abs(a.data[i + 1] - b.data[i + 1]) +
        Math.abs(a.data[i + 2] - b.data[i + 2])) /
      3;
    sum += d;
    const v = Math.min(255, d * 3);
    diff.data[i] = v;
    diff.data[i + 1] = v;
    diff.data[i + 2] = v;
    diff.data[i + 3] = 255;
  }
  writeFileSync(join(out, `diff-${shot}.png`), PNG.sync.write(diff));
  console.log(`${shot}: mean difference ${(sum / (w * h)).toFixed(1)} of 255`);
}
