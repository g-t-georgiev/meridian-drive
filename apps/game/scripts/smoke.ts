// Builds the game, opens it in headless Chromium with WebGPU on SwiftShader on the
// generated test world (no imported data needed), holds the throttle for four seconds of
// simulation time and checks that the car drives forward on the streamed terrain, frames
// render and nothing logs an error.
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { build, preview } from 'vite-plus';

const root = fileURLToPath(new URL('..', import.meta.url));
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
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${url}?world=test&offscreen`);
  await page.waitForFunction(() => (window.__game && window.__frames > 2) || window.__error, null, { timeout: 90_000 });
  const error = await page.evaluate(() => window.__error);
  if (error) throw new Error(`the game failed to start: ${error}`);

  const start = await page.evaluate(() => ({ tick: window.__game!.scheduler.tick, ...window.__game!.playerState }));
  await page.keyboard.down('ArrowUp');
  // Simulation time, not wall time: software rendering is slow and the scheduler caps the
  // ticks per frame, so wait for the ticks themselves.
  await page.waitForFunction((t0) => window.__game!.scheduler.tick >= t0 + 4 * 120, start.tick, {
    timeout: 180_000,
  });
  await page.keyboard.up('ArrowUp');
  const end = await page.evaluate(() => ({
    tick: window.__game!.scheduler.tick,
    frames: window.__frames,
    tiles: window.__game!.terrain.stats,
    ...window.__game!.playerState,
  }));
  const moved = Math.hypot(end.position[0] - start.position[0], end.position[2] - start.position[2]);
  console.log(
    `ticks ${end.tick - start.tick}, frames ${end.frames}, speed ${end.speed.toFixed(1)} m/s, gear ${end.gear}, ` +
      `moved ${moved.toFixed(1)} m, terrain ${end.tiles.full} full / ${end.tiles.loaded} tiles, console errors ${errors.length}`,
  );
  if (errors.length) throw new Error(`console errors:\n${errors.join('\n')}`);
  if (!(end.speed > 5)) throw new Error(`the car didn't get going: ${end.speed} m/s`);
  if (!(moved > 5)) throw new Error(`the car didn't move: ${moved} m`);
  if (end.tiles.full !== 9) throw new Error(`expected 9 full-resolution terrain tiles, got ${end.tiles.full}`);
} catch (e) {
  failed = true;
  console.error(e);
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
