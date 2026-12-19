// Builds the car viewer and opens it in headless Chromium with WebGPU on SwiftShader. Checks
// that the generated hero car draws and passes the checker, that the paint picker recolours
// it, that the level of detail switches, and that .glb files given to the file input load and
// are checked: the template for another car's spec fails on its hubs, the hero car's three
// levels pass; the Coupe Proto-7 passes and is drawn from the car-showcase's three cameras.
// Nothing may log an error. Writes test-output/car-viewer*.png and coupe-<light>-<shot>.png.
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium, type Page } from 'playwright';
import { build, preview } from 'vite-plus';

const root = fileURLToPath(new URL('..', import.meta.url));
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

const [width, height] = [800, 500];
/** Waits for the viewer to finish loading a car. */
const settled = (page: Page) =>
  page.waitForFunction(() => window.__error || (window.__viewer && !window.__viewer.loading), null, {
    timeout: 60_000,
  });
const state = (page: Page) =>
  page.evaluate(() => {
    const v = window.__viewer!;
    return { car: v.car, lod: v.lod, errors: v.errors, warnings: v.warnings, problems: v.problems };
  });
/**
 * Renders a frame at w × h and returns its RGBA bytes. They cross from the page as base64: as a
 * plain array, 1600 × 900 pixels were 5.8 million numbers in JSON, slower than the rendering.
 */
async function capture(page: Page, w: number, h: number): Promise<Uint8Array> {
  const base64 = await page.evaluate(
    async ([w, h]) => {
      const px = await window.__capture!(w, h);
      let s = '';
      for (let i = 0; i < px.length; i += 0x8000) s += String.fromCharCode(...px.subarray(i, i + 0x8000));
      return btoa(s);
    },
    [w, h],
  );
  return new Uint8Array(Buffer.from(base64, 'base64'));
}
/** Renders a frame and counts strongly red pixels (the car, painted red). */
async function redPixels(page: Page, file?: string): Promise<number> {
  const rgba = await capture(page, width, height);
  if (file) {
    const { PNG } = await import('pngjs');
    const png = new PNG({ width, height });
    png.data.set(rgba);
    mkdirSync(new URL('../test-output/', import.meta.url), { recursive: true });
    writeFileSync(new URL(`../test-output/${file}`, import.meta.url), PNG.sync.write(png));
  }
  let red = 0;
  for (let i = 0; i < rgba.length; i += 8) {
    const [r, g, b] = [rgba[i], rgba[i + 1], rgba[i + 2]];
    if (r > 80 && r > 2 * g && r > 2 * b) red++;
  }
  return red;
}
/**
 * Renders a showcase-sized frame, writes it to test-output/<file>, and counts the samples
 * that differ from the frame's corner (the backdrop): the car and its shadow.
 */
async function shotPixels(page: Page, file: string, [w, h]: [number, number]): Promise<number> {
  const rgba = await capture(page, w, h);
  const { PNG } = await import('pngjs');
  const png = new PNG({ width: w, height: h });
  png.data.set(rgba);
  mkdirSync(new URL('../test-output/', import.meta.url), { recursive: true });
  writeFileSync(new URL(`../test-output/${file}`, import.meta.url), PNG.sync.write(png));
  const [r0, g0, b0] = [rgba[0], rgba[1], rgba[2]];
  let car = 0;
  for (let i = 0; i < rgba.length; i += 16)
    if (Math.abs(rgba[i] - r0) + Math.abs(rgba[i + 1] - g0) + Math.abs(rgba[i + 2] - b0) > 60) car++;
  return car;
}
const fail = (message: string) => {
  throw new Error(message);
};

let failed = false;
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 700 } });
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
  page.on('pageerror', (e) => errors.push(e.message));
  // `SMOKE_QUERY=&ao=0` and the like: before-and-after shots of a renderer feature.
  await page.goto(`${url}?offscreen${process.env.SMOKE_QUERY ?? ''}`);
  await settled(page);
  const error = await page.evaluate(() => window.__error);
  if (error) fail(`the viewer failed to start: ${error}`);

  // The hero car: three levels, no errors.
  const hero = await state(page);
  console.log(`hero: LOD${hero.lod}, ${hero.errors} errors, ${hero.warnings} warnings`);
  if (hero.errors) fail(`the generated hero car fails the checker: ${JSON.stringify(hero)}`);
  if (!(await page.textContent('#verdict'))?.includes('car-check: ok')) fail('the report does not say ok');

  // In the studio, painted red: the car shows.
  await page.click('#env button[data-value="studio"]');
  await page.fill('#paint', '#d01818');
  const red0 = await redPixels(page, 'car-viewer.png');
  console.log(`red car samples at LOD0: ${red0}`);
  if (red0 < 3000) fail('the car is not visible (or not repainted)');

  // LOD2 by the switch.
  await page.click('#lod button[data-value="2"]');
  const red2 = await redPixels(page, 'car-viewer-lod2.png');
  const lod2 = await state(page);
  console.log(`LOD2: drawn LOD${lod2.lod}, red samples ${red2}`);
  if (lod2.lod !== 2) fail(`the LOD switch drew LOD${lod2.lod}`);
  if (red2 < 3000) fail('the LOD2 car is not visible');
  await page.click('#lod button[data-value="auto"]');

  // A dropped file: the template for the sample coupe, checked against the hero's spec.
  const drop = async (files: { name: string; kind: 'hero' | 'template'; spec: string; lod: 0 | 1 | 2 }[]) => {
    const payload = await Promise.all(
      files.map(async (f) => ({
        name: f.name,
        mimeType: 'model/gltf-binary',
        buffer: Buffer.from(
          await page.evaluate(([k, s, l]) => window.__viewer!.generated(k, s, l), [f.kind, f.spec, f.lod] as const),
        ),
      })),
    );
    await page.evaluate(() => (window.__viewer!.loading = true));
    await page.setInputFiles('#files', payload);
    await settled(page);
    return state(page);
  };
  const wrong = await drop([{ name: 'coupe_lod0.glb', kind: 'template', spec: 'sample-coupe', lod: 0 }]);
  console.log(`coupe template against the hero spec: ${wrong.errors} errors (${wrong.car})`);
  if (wrong.errors === 0) fail('a car whose wheels are off the spec passed');
  if (!(await page.textContent('#report'))?.includes('hub')) fail('the report does not name the hubs');

  const right = await drop(
    ([0, 1, 2] as const).map((lod) => ({ name: `hero-gt_lod${lod}.glb`, kind: 'hero' as const, spec: 'hero-gt', lod })),
  );
  console.log(`the hero car's three files: ${right.errors} errors, ${right.warnings} warnings (${right.car})`);
  if (right.errors) fail(`the hero car's files fail: ${JSON.stringify(right)}`);
  if ((await redPixels(page)) < 3000) fail('the dropped car is not visible');

  // The repository's modelled car (content/cars/coupe-proto7): passes against its spec, credited.
  await page.evaluate(() => (window.__viewer!.loading = true));
  await page.selectOption('#car', 'repo:coupe-proto7/coupe-proto7');
  await settled(page);
  const coupe = await state(page);
  const credit = (await page.textContent('#report')) ?? '';
  console.log(`Coupe Proto-7: ${coupe.errors} errors, ${coupe.warnings} warnings (${coupe.car})`);
  if (coupe.errors) fail(`the Coupe Proto-7 fails the checker: ${JSON.stringify(coupe)}`);
  if (!credit.includes('Coupe Proto-7 by Georgi Georgiev')) fail("the report does not show the coupe's credit");
  if ((await redPixels(page, 'car-viewer-coupe.png')) < 3000) fail('the Coupe Proto-7 is not visible');

  // The coupe from the car-showcase's three cameras, in its own paint, in the showcase's grey
  // studio and in ours. The grey studio is 1600 × 900 like the showcase's renders
  // (scripts/compare.ts puts them side by side); ours, which nothing compares, is half that each
  // way, to save the software GPU in CI. They must show the car: enough samples off the
  // backdrop's grey (20,000 at full size, scaled with the area).
  await page.click('#paint-reset');
  for (const env of ['showcase', 'studio'] as const) {
    await page.click(`#env button[data-value="${env}"]`);
    const size: [number, number] = env === 'showcase' ? [1600, 900] : [800, 450];
    const least = (20_000 * size[0] * size[1]) / (1600 * 900);
    for (const shot of ['front', 'rear', 'side'] as const) {
      await page.evaluate((s) => window.__viewer!.shot(s), shot);
      const file = `coupe-${env}-${shot}.png`;
      const car = await shotPixels(page, file, size);
      console.log(`${file}: ${car} car samples`);
      if (car < least) fail(`the coupe is not in the ${env} ${shot} shot`);
    }
  }
  await page.evaluate(() => window.__viewer!.shot());

  console.log(`console errors: ${errors.length}`);
  if (errors.length) fail(`console errors:\n${errors.join('\n')}`);
} catch (e) {
  failed = true;
  console.error(e);
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
