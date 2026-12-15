// Starts the sandbox, opens it in headless Chromium with WebGPU on SwiftShader (software
// Vulkan), and checks that frames render, nothing logs an error, and the car is in view.
// Writes test-output/sandbox.png.
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { build, preview } from 'vite-plus';

// fileURLToPath, not URL.pathname: on Windows the latter gives '/C:/...', which Vite can't resolve.
const root = fileURLToPath(new URL('..', import.meta.url));
// A production build served statically: no dev-server reloads mid-test.
await build({ root, logLevel: 'error' });
const server = await preview({ root, logLevel: 'error', preview: { port: 0 } });
const url = server.resolvedUrls!.local[0];

const browser = await chromium.launch({
  args: [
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
  await page.goto(`${url}?still&offscreen`);
  await page.waitForFunction(() => window.__frames > 0 || window.__error, null, { timeout: 60_000 });
  const error = await page.evaluate(() => window.__error);
  if (error) throw new Error(`renderer failed to start: ${error}`);
  // Headless Chromium doesn't composite WebGPU canvases into screenshots, so the page
  // renders one frame offscreen and hands back the pixels.
  const [width, height] = [960, 540];
  const rgba = await page.evaluate(async ([w, h]) => Array.from(await window.__capture!(w, h)), [width, height]);
  const png = new PNG({ width, height });
  png.data.set(rgba);
  mkdirSync(new URL('../test-output/', import.meta.url), { recursive: true });
  writeFileSync(new URL('../test-output/sandbox.png', import.meta.url), PNG.sync.write(png));

  let red = 0;
  for (let y = 0; y < png.height; y += 2) {
    for (let x = 0; x < png.width; x += 2) {
      const i = (y * png.width + x) * 4;
      const [r, g, b] = [png.data[i], png.data[i + 1], png.data[i + 2]];
      if (r > 80 && r > 2 * g && r > 2 * b) red++;
    }
  }
  const frames = await page.evaluate(() => window.__frames);
  console.log(`frames: ${frames}, red car samples: ${red}, console errors: ${errors.length}`);
  if (errors.length) throw new Error(`console errors:\n${errors.join('\n')}`);
  if (red < 1000) throw new Error('the car is not visible in the screenshot');
} catch (e) {
  failed = true;
  console.error(e);
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
