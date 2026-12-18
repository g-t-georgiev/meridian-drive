// Times the Coupe Proto-7 on this machine's GPU, as each of the game's quality tiers would draw
// it close up: the GPU time of every render pass, from the car-showcase's front shot.
//
//   high:   MSAA 4 and TAA, 2560 × 1440, LOD0
//   medium: MSAA 4 and TAA, 1920 × 1080, LOD0
//   low:    neither, 1280 × 720, LOD1 (phones start at LOD1)
//
// Needs a real GPU with timestamp queries; CI's software renderer gives meaningless times, so
// this isn't part of the smoke test. On Windows: `SMOKE_CHANNEL=msedge bun scripts/timing.ts`.
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { build, preview } from 'vite-plus';

const TIERS = [
  { tier: 'high', msaa: 4, taa: 1, size: [2560, 1440], lod: '0' },
  { tier: 'medium', msaa: 4, taa: 1, size: [1920, 1080], lod: '0' },
  { tier: 'low', msaa: 1, taa: 0, size: [1280, 720], lod: '1' },
] as const;
const FRAMES = 30;

const root = fileURLToPath(new URL('..', import.meta.url));
await build({ root, logLevel: 'error' });
const server = await preview({ root, logLevel: 'error', preview: { port: 0 } });
const url = server.resolvedUrls!.local[0];
const channel = process.env.SMOKE_CHANNEL;
const browser = await chromium.launch({
  channel,
  args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', ...(channel ? ['--use-angle=d3d11'] : [])],
});
try {
  for (const t of TIERS) {
    const page = await browser.newPage();
    await page.goto(
      `${url}?offscreen&msaa=${t.msaa}&taa=${t.taa}&ao=${t.taa}&probe=${t.taa}&bloom=${t.taa}&shot=front`,
    );
    const ready = () =>
      page.waitForFunction(() => window.__error || (window.__viewer && !window.__viewer.loading), null, {
        timeout: 60_000,
      });
    await ready();
    await page.evaluate(() => (window.__viewer!.loading = true));
    await page.selectOption('#car', 'repo:coupe-proto7/coupe-proto7');
    await ready();
    await page.click('#env button[data-value="showcase"]');
    await page.click(`#lod button[data-value="${t.lod}"]`);
    const times = await page.evaluate(([f, w, h]) => window.__timing!(f, w, h), [FRAMES, ...t.size] as const);
    const passes = Object.entries(times)
      .filter(([, ms]) => ms >= 0.01)
      .map(([label, ms]) => `${label} ${ms.toFixed(2)}`)
      .join(', ');
    console.log(
      `${t.tier} (MSAA ${t.msaa}${t.taa ? ' + TAA + AO + live probe + bloom' : ''}, ${t.size.join(' × ')}, LOD${t.lod}): ${passes || 'no GPU timings'} ms`,
    );
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
}
