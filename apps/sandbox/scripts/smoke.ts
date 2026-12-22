// Starts the sandbox, opens it in headless Chromium with WebGPU on SwiftShader (software
// Vulkan), and checks that frames render, nothing logs an error, and the car is in view.
// Writes test-output/sandbox.png.
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { build, preview } from 'vite-plus';
import { PBR_WGSL } from '../../../packages/render/src/shaders.ts';

/** The PBR shader's light lobes over a million surfaces that face the camera or mirror the sun. */
const LOBES_WGSL = /* wgsl */ `
${PBR_WGSL}
@group(0) @binding(20) var<storage, read_write> bad: atomic<u32>;
fn check(c: vec3f) {
  if (any((bitcast<vec3u>(c) & vec3u(0x7f800000u)) == vec3u(0x7f800000u))) { atomicAdd(&bad, 1u); }
}
fn lobes(n: vec3f, v: vec3f, l: vec3f) {
  // The smoothest clearcoat and base layer the shader allows.
  check(vec3f(coatLobe(n, v, l, 1.0, 0.0004)));
  check(specLobe(n, v, l, 0.0016, vec3f(0.04)));
  check(baseLobe(n, v, l, vec3f(0.5), 0.0, 0.0016, vec3f(0.04)));
  check(fresnel(vec3f(0.04), dot(n, v)));
}
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let h = hash3(vec3i(id));
  let n = normalize(h * 2.0 - 1.0);
  // The camera and the sun both straight above the surface, then mirrored about its normal.
  let v = normalize(n * (2.0 + 5.0 * h.x) + (h.yzx - 0.5) * 0.002);
  lobes(n, v, v);
  let t = normalize(cross(n, vec3f(0.3, 0.5, 0.8))) * h.y;
  lobes(n, normalize(n - t), normalize(n + t));
}`;

/** Runs a compute shader that counts into the storage buffer at binding 20 (in the page). */
async function countNonFinite(code: string): Promise<number> {
  const adapter = await navigator.gpu.requestAdapter();
  const device = await adapter!.requestDevice();
  device.pushErrorScope('validation');
  const module = device.createShaderModule({ code });
  const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main' } });
  const counter = device.createBuffer({ size: 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const result = device.createBuffer({ size: 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  const layout = pipeline.getBindGroupLayout(0);
  pass.setBindGroup(0, device.createBindGroup({ layout, entries: [{ binding: 20, resource: { buffer: counter } }] }));
  pass.dispatchWorkgroups(256, 64);
  pass.end();
  encoder.copyBufferToBuffer(counter, 0, result, 0, 4);
  device.queue.submit([encoder.finish()]);
  const error = await device.popErrorScope();
  if (error) throw new Error(error.message);
  await result.mapAsync(GPUMapMode.READ);
  const count = new Uint32Array(result.getMappedRange())[0];
  device.destroy();
  return count;
}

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

  // The lighting is finite where the surface, the camera and the sun line up: the dot products
  // round to just over 1 there, which made very smooth paint's highlight infinite.
  const bad = await page.evaluate(countNonFinite, LOBES_WGSL);
  console.log(`non-finite lighting samples: ${bad}`);
  if (bad) throw new Error(`the lighting gave ${bad} infinite or NaN values`);

  // If a bad pixel gets in all the same, it must not black out the screen (TAA would keep it and
  // bloom spread it over blocks of 64 pixels): a material that is NaN for a frame blackens
  // itself at most, and only for that frame.
  const [w, h] = [320, 180];
  const black = await page.evaluate(([w, h]) => window.__blackPixels!(w, h), [w, h]);
  console.log(`black pixels of ${w * h}: NaN material ${black.broken}, after it ${black.after}`);
  if (black.broken > w * h * 0.02) throw new Error('a NaN material blackens more than itself');
  if (black.after > 0) throw new Error('black pixels stay after a NaN material is gone');
} catch (e) {
  failed = true;
  console.error(e);
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
