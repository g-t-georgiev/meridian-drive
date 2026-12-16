// Builds the editor and opens it in headless Chromium with WebGPU on SwiftShader on a small
// generated world (a street grid on a slope, a park, buildings; imported with the real
// importer, overview pyramid included, so no downloaded data is needed). Checks that the
// whole map draws from the far levels, that zooming in streams full tiles, that clicking a
// road selects it and raising one of its handles edits its height, and that nothing logs an
// error.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildOverview, importWorld, LocalProjection, type OsmDocument, type OsmWay } from '@meridian/world-import';
import { chromium } from 'playwright';
import { build, preview } from 'vite-plus';

const root = fileURLToPath(new URL('..', import.meta.url));

// ---- The world ----
const origin = { lat: 34.05, lon: -118.25 };
const proj = new LocalProjection(origin);
let nodeId = 1;
const way = (id: number, xz: [number, number][], tags: Record<string, string>): OsmWay => ({
  type: 'way',
  id,
  nodes: xz.map(() => nodeId++),
  geometry: xz.map(([x, z]) => proj.unproject({ x, z })),
  tags,
});
const square = (x0: number, z0: number, x1: number, z1: number): [number, number][] => [
  [x0, z0],
  [x1, z0],
  [x1, z1],
  [x0, z1],
  [x0, z0],
];
const elements: OsmWay[] = [];
let id = 1;
for (let k = -3; k <= 3; k++) {
  elements.push(
    way(
      id++,
      [
        [-900, k * 250],
        [900, k * 250],
      ],
      { highway: k === 0 ? 'primary' : 'residential', name: `Street ${k}` },
    ),
  );
  elements.push(
    way(
      id++,
      [
        [k * 250, -900],
        [k * 250, 900],
      ],
      { highway: 'residential', name: `Avenue ${k}` },
    ),
  );
}
elements.push(way(id++, square(-700, -700, -300, -300), { leisure: 'park' }));
for (let i = 0; i < 6; i++)
  elements.push(
    way(id++, square(40 + i * 30, 40, 60 + i * 30, 70), { building: 'house', 'building:levels': String(1 + (i % 3)) }),
  );
const doc: OsmDocument = { elements };
const world = importWorld(doc, {
  name: 'Smoke',
  origin,
  halfSize: 1024,
  elevation: { heightAt: (p) => 100 + proj.project(p).x / 20 },
  elevationLabel: 'slope',
  osmLabel: 'smoke',
});
const worldRoot = await mkdtemp(join(tmpdir(), 'editor-smoke-'));
const dir = join(worldRoot, 'smoke');
await mkdir(join(dir, 'tiles'), { recursive: true });
for (const [key, tile] of world.tiles) await writeFile(join(dir, 'tiles', `${key}.json`), JSON.stringify(tile));
await writeFile(join(dir, 'manifest.json'), JSON.stringify(world.manifest));
await writeFile(join(dir, 'graph.json'), JSON.stringify(world.graph));
const overview = buildOverview(world.graph, world.tiles.values());
for (const n of overview.nodes) {
  await mkdir(join(dir, 'overview', String(n.level)), { recursive: true });
  await writeFile(join(dir, 'overview', String(n.level), `${n.nx}_${n.nz}.json`), JSON.stringify(n));
}
await writeFile(join(dir, 'overview', 'index.json'), JSON.stringify(overview.index));
process.env.EDITOR_WORLD_DIR = worldRoot;

// ---- The editor ----
await build({ root, logLevel: 'error' });
const server = await preview({ root, logLevel: 'error', preview: { port: 0 } });
const url = server.resolvedUrls!.local[0];

// SwiftShader (software Vulkan) is what CI's Linux runners have. `SMOKE_GPU=1` uses the
// machine's own GPU instead (Windows and macOS have no SwiftShader WebGPU adapter).
const browser = await chromium.launch({
  args: process.env.SMOKE_GPU
    ? ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist']
    : [
        '--enable-unsafe-webgpu',
        '--enable-features=Vulkan',
        '--use-angle=swiftshader',
        '--use-webgpu-adapter=swiftshader',
        '--ignore-gpu-blocklist',
      ],
});
let failed = false;
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 700 } });
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${url}?world=smoke&offscreen`);
  const idle = (what: string) =>
    page
      .waitForFunction(
        () => {
          const e = window.__editor;
          if (window.__error) return true;
          return !!e && e.frames > 2 && !e.scene.stats.loading && !e.scene.stats.building;
        },
        null,
        { timeout: 120_000 },
      )
      .catch(async (e: unknown) => {
        const state = await page.evaluate(() => ({
          error: window.__error,
          frames: window.__editor?.frames,
          stats: window.__editor?.scene.stats,
          status: document.querySelector('#status')?.textContent,
        }));
        throw new Error(
          `timed out waiting for ${what}: ${JSON.stringify(state)}\nconsole errors:\n${errors.join('\n')}`,
          {
            cause: e,
          },
        );
      });
  await idle('the whole map');
  const error = await page.evaluate(() => window.__error);
  if (error) throw new Error(`the editor failed to start: ${error}`);
  const far = await page.evaluate(() => ({ ...window.__editor!.scene.stats }));

  // Down to street level over the primary road, tilted.
  await page.evaluate(() => {
    const c = window.__editor!.camera;
    c.focus([100, 105, 0], 150);
    c.pitch = 0.6;
  });
  await page.mouse.move(10, 10);
  await page.waitForTimeout(500);
  await idle('street level');
  const near = await page.evaluate(() => ({ ...window.__editor!.scene.stats }));

  // Click the road at the screen centre (the camera looks at it).
  const box = (await page.locator('#view').boundingBox())!;
  const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.click(centre.x, centre.y);
  const selected = await page.evaluate(() => window.__editor!.session.selected);
  if (!selected) throw new Error('clicking the road at the centre selected nothing');
  // Add a handle there, then raise it by dragging its stem up.
  await page.mouse.dblclick(centre.x, centre.y);
  const stem = await page.evaluate(() => {
    const e = window.__editor!;
    const h = e.session.handles3d()[1];
    const p = e.camera.project([h[0], h[1] + 1, h[2]]);
    const r = document.querySelector('#view')!.getBoundingClientRect();
    return { x: r.left + p.x, y: r.top + p.y, y0: h[1] };
  });
  await page.mouse.move(stem.x, stem.y);
  await page.mouse.down();
  await page.mouse.move(stem.x, stem.y - 40, { steps: 4 });
  await page.mouse.up();
  const raised = await page.evaluate(() => ({
    h: window.__editor!.session.handles3d()[1][1],
    profile: window.__editor!.session.edits.roadEdit(window.__editor!.session.selected!)?.curve?.profile,
  }));
  await idle('the raised road');

  console.log(
    `whole map: ${far.nodes} far pieces + ${far.tiles} tiles; street level: ${near.tiles} tiles + ${near.nodes} far; ` +
      `selected ${selected}; handle ${stem.y0.toFixed(1)} -> ${raised.h.toFixed(1)} m; console errors ${errors.length}`,
  );
  if (errors.length) throw new Error(`console errors:\n${errors.join('\n')}`);
  if (!(far.nodes > 0)) throw new Error('the whole-map view drew no far pieces');
  if (!(near.tiles > 0)) throw new Error('zooming in streamed no full tiles');
  if (!raised.profile?.length || !(raised.h > stem.y0 + 1)) throw new Error('dragging the stem did not raise the road');
} catch (e) {
  failed = true;
  console.error(e);
} finally {
  await browser.close();
  await server.close();
  await rm(worldRoot, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
