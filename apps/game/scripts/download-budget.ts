// Checks the first download against its budget (docs/perf-budgets.md): the game build in
// `dist/` (everything outside `dist/world/`), plus, for each world shipped in
// `dist/world/<area>/`, what the game fetches before the first drive: the manifest, the
// road graph and the terrain tiles around the spawn point. The spawn isn't known here, so
// the tiles counted are the largest ones in the biggest ring the game loads (7 × 7 on the
// medium and high tiers): an upper bound. Prints the sizes (and gzip sizes, for interest)
// and fails when the total is over budget.
//
//   node scripts/download-budget.ts [dist]
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { FIRST_DOWNLOAD_BUDGET_BYTES } from '../../../packages/perf/src/budgets.ts';

/** Tiles in the ring loaded around the car on the medium and high tiers (far = 3). */
const RING_TILES = 7 * 7;

const dist = process.argv[2] ?? fileURLToPath(new URL('../dist/', import.meta.url));

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

const size = (paths: string[]) => paths.reduce((n, p) => n + statSync(p).size, 0);
const gzip = (paths: string[]) => paths.reduce((n, p) => n + gzipSync(readFileSync(p)).length, 0);
const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(2)} MB`;

const all = files(dist);
const worldDir = join(dist, 'world');
const app = all.filter((p) => relative(worldDir, p).startsWith('..'));
let total = size(app);
console.log(`game build: ${mb(size(app))} (gzip ${mb(gzip(app))}), ${app.length} files`);

let areas: string[] = [];
try {
  areas = readdirSync(worldDir).filter((a) => statSync(join(worldDir, a)).isDirectory());
} catch {
  // No world data shipped (the generated test world).
}
let worst = 0;
for (const area of areas) {
  const dir = join(worldDir, area);
  const head = ['manifest.json', 'graph.json'].map((f) => join(dir, f));
  const tiles = files(join(dir, 'tiles'))
    .map((p) => ({ p, n: statSync(p).size }))
    .sort((a, b) => b.n - a.n)
    .slice(0, RING_TILES)
    .map((t) => t.p);
  const first = [...head, ...tiles];
  const whole = files(dir);
  console.log(
    `world ${area}: first load at most ${mb(size(first))} (gzip ${mb(gzip(first))}): manifest, graph and ` +
      `${tiles.length} tiles; the whole world is ${mb(size(whole))}`,
  );
  worst = Math.max(worst, size(first));
}
total += worst;
const verdict = total <= FIRST_DOWNLOAD_BUDGET_BYTES ? 'within' : 'OVER';
console.log(`first download: ${mb(total)} of ${mb(FIRST_DOWNLOAD_BUDGET_BYTES)}: ${verdict} budget`);
if (total > FIRST_DOWNLOAD_BUDGET_BYTES) process.exit(1);
