/**
 * Renderer sandbox. Shows the placeholder car on a ground plane; drag to orbit, scroll to
 * zoom. `?model=<url>` loads any .glb instead; `?still` stops the animation; `?cascades`
 * tints the shadow cascades; `?night` switches to a moonlit night with street lamps and the
 * car's head and tail lights; `?probes` tints surfaces by reflection-probe weight (red the
 * probe, blue the sky); `?env=sky` lights from the sky alone, without the probe; `?stress`
 * scatters 5,000 crates (2 instanced batches) and shows how many the GPU cull keeps,
 * `?nocull` draws everything; `?origin=40000` moves the whole scene 40 km east and 40 km
 * south (large-world precision: it should look the same, without jitter); `?perf` shows the
 * performance overlay (frame, CPU and GPU pass times, draws, instances, memory) against the
 * budget of `?tier=high|medium|low` (default high); `?offscreen`
 * renders only on request through `window.__capture` (headless smoke test).
 * The wheels spin and steer through their named nodes, as the game will drive them.
 */
import {
  asphaltPngs,
  box,
  NIGHT_ENVIRONMENT,
  vehicleLights,
  type Light,
  type ReflectionProbe,
  cullReference,
  frustumPlanes,
  findNode,
  initWebGpu,
  loadGltf,
  mat4,
  OrbitCamera,
  placeholderCarGlb,
  plane,
  quatFromAxisAngle,
  quatMultiply,
  Renderer,
  worldMatrices,
  trackGpuMemory,
  writeGlb,
  type DrawItem,
  type Quat,
  type Vec3,
} from '@meridian/render';
import { PerfOverlay, PERF_BUDGETS, type PerfTier } from '@meridian/perf';

declare global {
  interface Window {
    __frames: number;
    __error?: string;
    /** Renders one frame offscreen and returns its RGBA pixels (smoke tests). */
    __capture?: (width: number, height: number) => Promise<Uint8Array>;
    /**
     * Pure black pixels in frames with every effect on (TAA, AO, bloom), smoke tests: in a
     * frame with a material that is NaN, and in the frame after it.
     */
    __blackPixels?: (width: number, height: number) => Promise<{ broken: number; after: number }>;
    /** GPU vs CPU-reference visible instance counts per culled view (camera, cascades). */
    __cullStats?: () => Promise<{ total: number; gpu: number[]; cpu: number[] }>;
  }
}
window.__frames = 0;

const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
const hud = document.querySelector<HTMLDivElement>('#hud')!;
const params = new URLSearchParams(location.search);
// `?origin=d`: the scene sits d metres east and d metres south of the world origin.
const offset = Number(params.get('origin') ?? 0);
const at = (p: Vec3): Vec3 => [p[0] + offset, p[1], p[2] + offset];
/** The scene's root transform (identity unless `?origin`). */
const sceneRoot = () => {
  const m = mat4();
  m[12] = offset;
  m[14] = offset;
  return m;
};

async function main(): Promise<void> {
  const gpu = await initWebGpu(canvas);
  const sampleCount = Number(params.get('msaa') ?? 4);
  // `?perf`: count GPU allocations from the start, so the renderer's own are included.
  const perf = params.has('perf');
  const memory = perf ? trackGpuMemory(gpu.device) : undefined;
  const renderer = new Renderer(gpu.device, gpu.format, { sampleCount });
  const tier = (params.get('tier') ?? 'high') as PerfTier;
  const overlay = perf ? new PerfOverlay(document.body, tier in PERF_BUDGETS ? tier : 'high') : undefined;
  if (perf) renderer.enableGpuTiming();
  // `?cascades` tints each shadow cascade (red, green, blue, yellow from near to far).
  renderer.debugCascades = params.has('cascades');
  const night = params.has('night');
  if (night) renderer.environment = { ...NIGHT_ENVIRONMENT };
  // One reflection probe over the car's area; the car itself stays out of its captures.
  const probes: ReflectionProbe[] = [
    { position: at([0, 1.2, 0]), boxMin: at([-14, -0.53, -14]), boxMax: at([14, 9, 14]), fade: 6 },
  ];
  const configure = (r: Renderer) => {
    r.probes = probes;
    r.useProbes = params.get('env') !== 'sky';
    r.debugProbes = params.has('probes');
  };
  configure(renderer);

  const modelUrl = params.get('model');
  const carBytes = modelUrl ? new Uint8Array(await (await fetch(modelUrl)).arrayBuffer()) : placeholderCarGlb();
  const car = await loadGltf(carBytes);
  // Asphalt textures: base colour, packed occlusion/roughness/metallic, normal; 3 m tiles.
  const asphalt = asphaltPngs();
  const ground = await loadGltf(
    writeGlb(
      { name: 'ground', mesh: { name: 'ground', primitives: [plane(200, -0.53, 0, 3)] } },
      [
        {
          name: 'asphalt',
          baseColor: [1, 1, 1, 1],
          metallic: 1,
          roughness: 1,
          emissive: [0, 0, 0],
          clearcoat: 0,
          clearcoatRoughness: 0,
          baseColorTexture: { index: 0 },
          metallicRoughnessTexture: { index: 1 },
          occlusionTexture: { index: 1 },
          occlusionStrength: 1,
          normalTexture: { index: 2 },
          normalScale: 1,
        },
      ],
      [
        { image: asphalt.baseColor, mimeType: 'image/png' },
        { image: asphalt.orm, mimeType: 'image/png' },
        { image: asphalt.normal, mimeType: 'image/png' },
      ],
    ),
  );
  const carModel = await renderer.createModel(car);
  const groundItem: DrawItem = {
    model: await renderer.createModel(ground),
    matrices: worldMatrices(ground, sceneRoot()),
  };
  const carItem: DrawItem = { model: carModel, matrices: [], inProbes: false };

  // Street lamps along both sides of the road at night: a post, a glowing head, a spot light.
  const lampItems: DrawItem[] = [];
  const lampLights: Light[] = [];
  if (night) {
    const lamp = await loadGltf(
      writeGlb(
        {
          name: 'lamp',
          mesh: {
            name: 'lamp',
            primitives: [box(0, 2.6, 0, 0.06, 3.1, 0.06, 0), box(0, 5.65, 0, 0.35, 0.06, 0.18, 1)],
          },
        },
        [
          {
            name: 'post',
            baseColor: [0.2, 0.2, 0.22, 1],
            metallic: 0.8,
            roughness: 0.5,
            emissive: [0, 0, 0],
            clearcoat: 0,
            clearcoatRoughness: 0,
          },
          {
            name: 'lamp',
            baseColor: [1, 1, 1, 1],
            metallic: 0,
            roughness: 0.3,
            emissive: [3, 2.3, 1.4],
            clearcoat: 0,
            clearcoatRoughness: 0,
          },
        ],
      ),
    );
    const lampModel = await renderer.createModel(lamp);
    for (let z = -60; z <= 60; z += 15)
      for (const x of [-7, 7]) {
        const root = mat4();
        root[12] = x + offset;
        root[13] = -0.53;
        root[14] = z + (x > 0 ? 7.5 : 0) + offset;
        lampItems.push({ model: lampModel, matrices: worldMatrices(lamp, root) });
        lampLights.push({
          kind: 'spot',
          position: [root[12], 5.0, root[14]],
          direction: [0, -1, 0],
          color: [1, 0.75, 0.45],
          intensity: 60,
          range: 18,
          innerAngle: (35 * Math.PI) / 180,
          outerAngle: (65 * Math.PI) / 180,
        });
      }
  }
  // `?stress`: crates scattered over 400 x 400 m, all one mesh, drawn as instanced batches.
  const stressItems: DrawItem[] = [];
  if (params.has('stress')) {
    const crate = await loadGltf(
      writeGlb(
        {
          name: 'crate',
          mesh: { name: 'crate', primitives: [box(0, 0.5, 0, 0.5, 0.5, 0.5, 0), box(0, 1.05, 0, 0.3, 0.05, 0.3, 1)] },
        },
        [
          {
            name: 'wood',
            baseColor: [0.45, 0.3, 0.16, 1],
            metallic: 0,
            roughness: 0.8,
            emissive: [0, 0, 0],
            clearcoat: 0,
            clearcoatRoughness: 0,
          },
          {
            name: 'lid',
            baseColor: [0.2, 0.35, 0.5, 1],
            metallic: 0.6,
            roughness: 0.4,
            emissive: [0, 0, 0],
            clearcoat: 0,
            clearcoatRoughness: 0,
          },
        ],
      ),
    );
    const crateModel = await renderer.createModel(crate);
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 5000; i++) {
      const root = mat4();
      const x = rnd() * 400 - 200;
      const z = rnd() * 400 - 200;
      if (Math.abs(x) < 4 && Math.abs(z) < 5) continue;
      const a = rnd() * Math.PI * 2;
      const s = 0.6 + rnd() * 0.8;
      root.set([
        Math.cos(a) * s,
        0,
        -Math.sin(a) * s,
        0,
        0,
        s,
        0,
        0,
        Math.sin(a) * s,
        0,
        Math.cos(a) * s,
        0,
        x + offset,
        -0.53,
        z + offset,
        1,
      ]);
      stressItems.push({ model: crateModel, matrices: worldMatrices(crate, root), inProbes: false });
    }
  }
  renderer.gpuCulling = !params.has('nocull');
  let cullText = '';
  let visible: number[] | undefined;
  // GPU visible counts against the CPU reference of the same frame (camera and cascades).
  window.__cullStats = async () => {
    const gpuStats = await renderer.cullStats();
    const cpu = renderer.cullViews.map(
      (m) =>
        cullReference(
          renderer.batchInstances.map((instances) => ({ key: 0, instances, offset: 0 })),
          renderer.spheres,
          frustumPlanes(m),
        ).flat().length,
    );
    return { total: gpuStats.total, gpu: gpuStats.visible, cpu };
  };
  const sceneLights = () => (night ? [...lampLights, ...vehicleLights(car, carItem.matrices)] : []);

  const wheels = ['wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR']
    .map((name) => findNode(car, name))
    .filter((i) => i >= 0);
  const rest = wheels.map((i) => [...car.nodes[i].rotation] as Quat);

  const camera = new OrbitCamera();
  camera.target = at([0, 0, 0]);
  camera.distance = 6.5;
  camera.pitch = 0.2;
  let dragging = false;
  canvas.addEventListener('pointerdown', (e) => {
    dragging = true;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointerup', () => (dragging = false));
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    camera.yaw -= e.movementX * 0.005;
    camera.pitch = Math.min(1.4, Math.max(-0.05, camera.pitch + e.movementY * 0.005));
  });
  canvas.addEventListener(
    'wheel',
    (e) => {
      camera.distance = Math.min(60, Math.max(2.5, camera.distance * Math.exp(e.deltaY * 0.001)));
      e.preventDefault();
    },
    { passive: false },
  );

  const still = params.has('still');
  let last = performance.now();
  let fps = 0;
  let spin = 0;
  const frame = (now: number) => {
    const frameMs = now - last;
    const dt = Math.min(0.1, frameMs / 1000);
    last = now;
    fps = fps * 0.95 + (dt > 0 ? 1 / dt : 0) * 0.05;
    const t = still ? 1.2 : now / 1000;
    if (!still) camera.yaw += dt * 0.15;
    spin += dt * 8;
    const steer = Math.sin(t * 0.8) * 0.45;
    wheels.forEach((node, k) => {
      const roll = quatFromAxisAngle([1, 0, 0], still ? 0 : spin);
      const yaw = quatFromAxisAngle([0, 1, 0], k < 2 ? steer : 0);
      car.nodes[node].rotation = quatMultiply(quatMultiply(yaw, roll), rest[k]);
    });
    worldMatrices(car, sceneRoot(), carItem.matrices);

    gpu.resize();
    camera.update(canvas.width / canvas.height);
    renderer.lights = sceneLights();
    renderer.render(gpu.context.getCurrentTexture(), camera, [groundItem, carItem, ...lampItems, ...stressItems]);
    window.__frames++;
    if ((stressItems.length || perf) && window.__frames % 30 === 0)
      void renderer.cullStats().then((s) => {
        visible = s.visible;
        if (stressItems.length)
          cullText = ` · drawn ${s.visible[0]} / ${s.total} instances${renderer.gpuCulling ? '' : ' (culling off)'}`;
      });
    overlay?.update({
      frameMs,
      cpuMs: renderer.stats.cpuMs,
      gpu: renderer.timer?.supported ? renderer.timer.last : undefined,
      drawCalls: renderer.stats.drawCalls,
      instances: renderer.stats.instances,
      visible,
      lights: renderer.stats.lights,
      memory,
      resolution: [canvas.width, canvas.height],
    });
    hud.textContent = `Meridian Drive renderer sandbox · ${canvas.width}x${canvas.height} · ${fps.toFixed(0)} fps${cullText} · drag to orbit, scroll to zoom`;
    requestAnimationFrame(frame);
  };
  // `?offscreen` skips the canvas loop: headless test browsers can't present WebGPU canvases.
  if (params.has('offscreen')) window.__frames = 1;
  else requestAnimationFrame(frame);

  /** An offscreen target's RGBA pixels. */
  const readPixels = async (texture: GPUTexture, width: number, height: number): Promise<Uint8Array> => {
    const device = gpu.device;
    const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
    const buffer = device.createBuffer({
      size: bytesPerRow * height,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const encoder = device.createCommandEncoder();
    encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow }, [width, height]);
    device.queue.submit([encoder.finish()]);
    await buffer.mapAsync(GPUMapMode.READ);
    const src = new Uint8Array(buffer.getMappedRange());
    const out = new Uint8Array(width * height * 4);
    const bgra = gpu.format === 'bgra8unorm';
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * bytesPerRow + x * 4;
        const o = (y * width + x) * 4;
        out[o] = src[i + (bgra ? 2 : 0)];
        out[o + 1] = src[i + 1];
        out[o + 2] = src[i + (bgra ? 0 : 2)];
        out[o + 3] = 255;
      }
    }
    buffer.unmap();
    buffer.destroy();
    return out;
  };

  window.__blackPixels = async (width, height) => {
    const target = gpu.device.createTexture({
      size: [width, height],
      format: gpu.format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const r = new Renderer(gpu.device, gpu.format, { sampleCount, taa: true, ao: true, bloom: true });
    configure(r);
    r.environment = renderer.environment;
    const model = await r.createModel(car);
    const broken = new Map(car.materials.map((m) => [m, m]));
    const lamp = car.materials.find((m) => m.name === 'light_tail') ?? car.materials[0];
    broken.set(lamp, { ...lamp, emissive: [NaN, NaN, NaN] });
    worldMatrices(car, sceneRoot(), carItem.matrices);
    const groundModel = await r.createModel(ground);
    // From behind, where the tail lamps show.
    const orbit = new OrbitCamera();
    orbit.target = at([0, 0, 0]);
    orbit.distance = 5;
    orbit.yaw = Math.PI;
    orbit.pitch = 0.2;
    orbit.update(width / height);
    // One item for the car all along, so its history carries over from frame to frame.
    const item: DrawItem = { model, matrices: carItem.matrices, inProbes: false };
    const black = async () => {
      r.render(target, orbit, [{ model: groundModel, matrices: groundItem.matrices }, item]);
      const px = await readPixels(target, width, height);
      let n = 0;
      for (let i = 0; i < px.length; i += 4) if (px[i] + px[i + 1] + px[i + 2] === 0) n++;
      return n;
    };
    await black();
    item.materials = broken;
    const during = await black();
    item.materials = undefined;
    const after = await black();
    model.destroy();
    groundModel.destroy();
    r.destroy();
    target.destroy();
    return { broken: during, after };
  };

  window.__capture = async (width, height) => {
    const device = gpu.device;
    const target = device.createTexture({
      size: [width, height],
      format: gpu.format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const capture = new Renderer(device, gpu.format, { sampleCount });
    const items: DrawItem[] = [
      { model: await capture.createModel(ground), matrices: groundItem.matrices },
      { model: await capture.createModel(car), matrices: carItem.matrices, inProbes: false },
    ];
    worldMatrices(car, sceneRoot(), carItem.matrices);
    camera.update(width / height);
    capture.environment = renderer.environment;
    configure(capture);
    capture.lights = sceneLights();
    capture.render(target, camera, [...items, ...lampItems]);
    const out = await readPixels(target, width, height);
    items.forEach((it) => it.model.destroy());
    capture.destroy();
    target.destroy();
    return out;
  };
}

main().catch((e: unknown) => {
  const message = e instanceof Error ? e.message : String(e);
  window.__error = message;
  const box = document.querySelector<HTMLDivElement>('#error')!;
  box.style.display = 'grid';
  box.textContent = `Can't start the renderer: ${message}`;
  console.error(e);
});
