// Builds the game, opens it in headless Chromium with WebGPU on SwiftShader on the
// generated test world (no imported data needed), holds the throttle for four seconds of
// simulation time and checks that the car drives forward on the streamed terrain, frames
// render and nothing logs an error. Then opens it again on the phone tier (`quality=low`) and
// checks the tier's settings and its draw-call budget, and that the touch controls show.
// Last, the draw-call budgets on a dense city: the imported world in `data/world/<area>/`
// (`SMOKE_DENSE_WORLD=<area>`, default hollywood; CI fetches it from the world release and
// requires it; skipped locally when it isn't there), on the low and medium tiers with traffic.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { build, preview } from 'vite-plus';
import { PERF_BUDGETS } from '../../../packages/perf/src/budgets.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
// Each line says how long the run has taken so far: a slow GPU shows up as one slow phase.
const started = performance.now();
const log = (line: string) => console.log(`[${((performance.now() - started) / 1000).toFixed(0)} s] ${line}`);
await build({ root, logLevel: 'error' });
const server = await preview({ root, logLevel: 'error', preview: { port: 0 } });
const url = server.resolvedUrls!.local[0];

// SwiftShader (software Vulkan) is what CI's Linux runners have. `SMOKE_GPU=1` uses the
// machine's own GPU instead (Windows and macOS have no SwiftShader WebGPU adapter); on Windows
// add `SMOKE_CHANNEL=msedge`, whose headless WebGPU works through Direct3D.
const browser = await chromium.launch({
  channel: process.env.SMOKE_CHANNEL,
  args: process.env.SMOKE_GPU
    ? ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', ...(process.env.SMOKE_CHANNEL ? ['--use-angle=d3d11'] : [])]
    : [
        '--enable-unsafe-webgpu',
        '--enable-features=Vulkan',
        '--use-angle=swiftshader',
        '--use-webgpu-adapter=swiftshader',
        '--ignore-gpu-blocklist',
      ],
});
/**
 * The draw-call budgets in a dense city, on the low and medium tiers with traffic: the most
 * draw calls over a second of frames once the terrain around the car has loaded (a frame that
 * re-renders every shadow cascade draws the most).
 */
async function denseWorld(browser: Awaited<ReturnType<typeof chromium.launch>>, url: string, errors: string[]) {
  const area = process.env.SMOKE_DENSE_WORLD || 'hollywood';
  const manifest = fileURLToPath(new URL(`../../../data/world/${area}/manifest.json`, import.meta.url));
  if (!existsSync(manifest)) {
    if (process.env.SMOKE_DENSE_WORLD) throw new Error(`no world data at ${manifest}`);
    log(`dense world: skipped (no data/world/${area}; CI fetches it)`);
    return;
  }
  for (const tier of ['low', 'medium'] as const) {
    const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${url}?world=${area}&offscreen&quality=${tier}`, { waitUntil: 'commit', timeout: 120_000 });
    await page.waitForFunction(
      () =>
        window.__error ||
        (window.__game &&
          window.__frames > 5 &&
          window.__game.terrain.stats.pending === 0 &&
          window.__game.terrain.stats.full >= 9),
      null,
      { timeout: 240_000 },
    );
    const error = await page.evaluate(() => window.__error);
    if (error) throw new Error(`${area} failed to start on ${tier}: ${error}`);
    const seen = await page.evaluate(async () => {
      const game = window.__game!;
      let most = 0;
      const until = window.__frames + 30;
      while (window.__frames < until) {
        most = Math.max(most, game.renderer!.stats.drawCalls);
        await new Promise((r) => requestAnimationFrame(r));
      }
      return { most, traffic: game.traffic?.traffic.cars.length ?? 0, tiles: game.terrain.stats.loaded };
    });
    const budget = PERF_BUDGETS[tier].drawCalls;
    log(
      `${area} ${tier}: draw calls up to ${seen.most} (budget ${budget}), ${seen.traffic} traffic cars, ${seen.tiles} tiles`,
    );
    if (seen.most > budget) throw new Error(`${area} on ${tier}: ${seen.most} draw calls, over the budget's ${budget}`);
    await page.close();
  }
  if (errors.length) throw new Error(`console errors:\n${errors.join('\n')}`);
}

let failed = false;
try {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(e.message));
  // The player's own drive, on an empty road (traffic is checked on the low tier below).
  await page.goto(`${url}?world=test&offscreen&traffic=off`);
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
    probes: window.__game!.renderer!.liveUpdates,
    ...window.__game!.playerState,
  }));
  const moved = Math.hypot(end.position[0] - start.position[0], end.position[2] - start.position[2]);
  log(
    `ticks ${end.tick - start.tick}, frames ${end.frames}, speed ${end.speed.toFixed(1)} m/s, gear ${end.gear}, ` +
      `moved ${moved.toFixed(1)} m, terrain ${end.tiles.full} full / ${end.tiles.loaded} tiles, ` +
      `car reflections captured ${end.probes} times, console errors ${errors.length}`,
  );
  if (errors.length) throw new Error(`console errors:\n${errors.join('\n')}`);
  if (!(end.speed > 5)) throw new Error(`the car didn't get going: ${end.speed} m/s`);
  if (!(moved > 5)) throw new Error(`the car didn't move: ${moved} m`);
  // The medium tier's live reflection probe follows the car, a cube every six frames.
  if (!(end.probes > 0)) throw new Error("the car's live reflection probe was never captured");
  if (end.tiles.full !== 9) throw new Error(`expected 9 full-resolution terrain tiles, got ${end.tiles.full}`);

  // Draw calls against the tier's budget (desktop tiers first, on this page).
  const medium = await page.evaluate(() => window.__game!.renderer!.stats.drawCalls);
  if (medium > PERF_BUDGETS.medium.drawCalls)
    throw new Error(`${medium} draw calls, over the medium tier's ${PERF_BUDGETS.medium.drawCalls}`);

  // The phone tier, in a fresh page (software rendering keeps the first one too busy to
  // navigate away promptly).
  await page.close();
  const phone = await browser.newPage({ viewport: { width: 960, height: 540 } });
  phone.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  phone.on('pageerror', (e) => errors.push(e.message));
  await phone.goto(`${url}?world=test&offscreen&quality=low`, { waitUntil: 'commit', timeout: 90_000 });
  await phone.waitForFunction(() => (window.__game && window.__frames > 5) || window.__error, null, {
    timeout: 90_000,
  });
  const low = await phone.evaluate(() => ({
    error: window.__error,
    samples: window.__game!.renderer!.sampleCount,
    drawCalls: window.__game!.renderer!.stats.drawCalls,
    far: window.__game!.terrain.far,
    touchButtons: document.querySelectorAll('.touch button').length,
    traffic: window.__game!.traffic?.traffic.cars.length ?? 0,
  }));
  log(
    `low tier: msaa ${low.samples}, draw calls ${low.drawCalls} (budget ${PERF_BUDGETS.low.drawCalls}), ` +
      `terrain far ${low.far}, touch buttons ${low.touchButtons}, traffic cars ${low.traffic}`,
  );
  if (low.error) throw new Error(`the low tier failed to start: ${low.error}`);
  if (low.samples !== 1 || low.far !== 2) throw new Error('the low tier settings were not applied');
  if (low.drawCalls > PERF_BUDGETS.low.drawCalls)
    throw new Error(`${low.drawCalls} draw calls, over the low tier's ${PERF_BUDGETS.low.drawCalls}`);
  if (low.touchButtons < 5) throw new Error('the touch controls are missing on the low tier');
  if (low.traffic < 5) throw new Error(`expected traffic on the low tier, got ${low.traffic} cars`);
  if (errors.length) throw new Error(`console errors:\n${errors.join('\n')}`);
  await phone.close();
  // The modelled Coupe Proto-7 (content/cars/coupe-proto7): it loads and its credit shows.
  const coupe = await browser.newPage({ viewport: { width: 960, height: 540 } });
  coupe.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  coupe.on('pageerror', (e) => errors.push(e.message));
  await coupe.goto(`${url}?world=test&offscreen&traffic=off&car=coupe`, { waitUntil: 'commit', timeout: 90_000 });
  await coupe.waitForFunction(
    () => window.__error || (window.__frames > 2 && document.querySelector('#credit')?.textContent?.includes('Car:')),
    null,
    { timeout: 90_000 },
  );
  const coupeState = await coupe.evaluate(() => ({
    error: window.__error,
    credit: document.querySelector('#credit')?.textContent ?? '',
  }));
  log(`coupe: credit "${coupeState.credit}"`);
  if (coupeState.error) throw new Error(`the coupe failed to start: ${coupeState.error}`);
  if (!coupeState.credit.includes('Coupe Proto-7')) throw new Error("the coupe's credit is not shown");
  if (errors.length) throw new Error(`console errors:\n${errors.join('\n')}`);
  await coupe.close();
  await denseWorld(browser, url, errors);
} catch (e) {
  failed = true;
  console.error(e);
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
