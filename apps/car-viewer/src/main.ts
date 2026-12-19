/**
 * The car viewer: a car under the game's renderer, to look at a modelled car before it goes
 * into the game (docs/car-asset-kit.md). Generated cars (the hero car, the Blender template, the
 * placeholder) for the game's car specs, or a car's .glb files (and spec) dropped in.
 *
 * Drag to orbit, scroll to zoom. The panel switches the level of detail (or picks it by
 * distance, as the game does), the lighting (day, night with the car's lamps lit, studio),
 * the paint (the `paint` material, as the game recolours it), steers and spins the wheels
 * through their nodes as the game does, and shows the asset checker's report.
 *
 * Options: `?shot=front|rear|side` opens on one of the car-showcase's cameras; `?msaa=1`, `?taa=0`,
 * `?ao=0`, `?probe=0` and `?bloom=0` turn multisampling, TAA, ambient occlusion, the live
 * reflection probe and bloom off, to compare.
 * `?offscreen` renders only on request through `window.__capture` (the headless smoke test).
 */
import {
  findNode,
  initWebGpu,
  loadGltf,
  mat4,
  OrbitCamera,
  plane,
  quatFromAxisAngle,
  quatMultiply,
  Renderer,
  vehicleLights,
  worldMatrices,
  writeGlb,
  type DrawItem,
  type GltfAsset,
  type Material,
  type Model,
  type Quat,
} from '@meridian/render';
import { LOD_BUDGETS, LOD_DISTANCES, type Lod } from '@meridian/car-check';
import { enableKtx2 } from '@meridian/render/basis-web';
import heroSpec from '../../../crates/vehicle/cars/hero-gt.json?raw';
import coupeSpec from '../../../crates/vehicle/cars/sample-coupe.json?raw';
import coupeProto7Spec from '../../../crates/vehicle/cars/coupe-proto7.json?raw';
import {
  droppedSet,
  ENVIRONMENTS,
  GENERATED,
  generatedSet,
  groundOf,
  hexToLinear,
  levelAt,
  linearToHex,
  loadCar,
  paintMap,
  tally,
  type CarSet,
  type EnvironmentName,
  type Generated,
  type LoadedCar,
  type ViewerSpec,
  repoCars,
  type RepoCar,
  SHOWCASE_SHOTS,
  shotView,
  type ShotName,
} from './viewer.ts';

declare global {
  interface Window {
    __frames: number;
    __error?: string;
    /** The viewer's state and controls, for the smoke test. */
    __viewer?: {
      loading: boolean;
      car?: string;
      /** The level drawn (index into the car's levels) and its LOD. */
      level: number;
      lod: Lod;
      errors: number;
      warnings: number;
      problems: string[];
      /** Puts the camera on one of the showcase's shots (undefined: back to orbiting). */
      shot: (name?: ShotName) => void;
      /** A generated car's file bytes (to drop back in through the file input). */
      generated: (kind: Generated, spec: string, lod: Lod) => number[];
    };
    /**
     * Renders `frames` frames offscreen at width × height and returns the GPU time per pass,
     * averaged (ms; empty when the device has no timestamp queries).
     */
    __timing?: (frames: number, width: number, height: number) => Promise<Record<string, number>>;
    /** Renders one frame offscreen and returns its RGBA pixels (smoke tests). */
    __capture?: (width: number, height: number) => Promise<Uint8Array>;
  }
}
window.__frames = 0;

const SPECS: Record<string, ViewerSpec> = {
  'hero-gt': JSON.parse(heroSpec) as ViewerSpec,
  'sample-coupe': JSON.parse(coupeSpec) as ViewerSpec,
  'coupe-proto7': JSON.parse(coupeProto7Spec) as ViewerSpec,
};

/** The modelled cars in the repository (content/cars/), with the specs that draw them. */
const CAR_FILES = import.meta.glob<string>('../../../content/cars/**/*.glb', {
  query: '?url',
  import: 'default',
  eager: true,
});
const REPO_CARS = repoCars(CAR_FILES, Object.values(SPECS));

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('view');
const hud = $<HTMLDivElement>('hud');
const params = new URLSearchParams(location.search);

const escape = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** A segmented control: one pressed button among `options`. */
function segmented<T extends string>(el: HTMLElement, options: [T, string][], value: T, change: (v: T) => void) {
  const buttons = options.map(([v, text]) => {
    const b = document.createElement('button');
    b.textContent = text;
    b.dataset.value = v;
    b.addEventListener('click', () => {
      set(v);
      change(v);
    });
    el.append(b);
    return b;
  });
  const set = (v: T) => buttons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.value === v)));
  set(value);
  return set;
}

async function main(): Promise<void> {
  enableKtx2();
  const gpu = await initWebGpu(canvas);
  // `?msaa=1` draws without multisampling, as the game's low tier does (for timing it).
  const sampleCount = params.get('msaa') === '1' ? 1 : 4;
  // TAA, screen-space AO and bloom on, as the game's desktop tiers draw (`?taa=0`, `?ao=0`,
  // `?bloom=0` turn them off).
  const renderer = new Renderer(gpu.device, gpu.format, {
    sampleCount,
    taa: params.get('taa') !== '0',
    ao: params.get('ao') !== '0',
    bloom: params.get('bloom') !== '0',
  });

  // ---- State ----
  const state = {
    car: undefined as LoadedCar | undefined,
    models: [] as Model[],
    items: [] as DrawItem[],
    wheels: [] as number[][],
    rest: [] as Quat[][],
    paint: undefined as [number, number, number] | undefined,
    paints: [] as Map<Material, Material>[],
    fixedLod: undefined as Lod | undefined,
    env: 'light' as EnvironmentName,
    ground: 0,
    spin: 0,
    problems: [] as string[],
  };
  const viewer: NonNullable<Window['__viewer']> = {
    loading: true,
    level: 0,
    lod: 0,
    errors: 0,
    warnings: 0,
    problems: [],
    shot: () => {},
    generated: (kind, spec, lod) => {
      const set = generatedSet(kind, SPECS[spec]);
      return Array.from((set.levels.find((l) => l.lod === lod) ?? set.levels[0]).bytes);
    },
  };
  window.__viewer = viewer;

  // ---- The ground: asphalt-grey by day and night, a light floor in the studios ----
  const FLOORS: Record<EnvironmentName, { color: [number, number, number, number]; roughness: number }> = {
    light: { color: [0.08, 0.08, 0.085, 1], roughness: 0.9 },
    dark: { color: [0.08, 0.08, 0.085, 1], roughness: 0.9 },
    showcase: { color: [0.254, 0.262, 0.27, 1], roughness: 0.7 },
    studio: { color: [0.5, 0.5, 0.5, 1], roughness: 0.55 },
  };
  const groundMaterial = (env: EnvironmentName): Material => ({
    name: 'ground',
    baseColor: FLOORS[env].color,
    metallic: 0,
    roughness: FLOORS[env].roughness,
    emissive: [0, 0, 0],
    clearcoat: 0,
    clearcoatRoughness: 0,
  });
  const groundAsset = await loadGltf(
    writeGlb({ name: 'ground', mesh: { name: 'ground', primitives: [plane(150, 0, 0, 4)] } }, [
      groundMaterial('light'),
    ]),
  );
  const groundModel = await renderer.createModel(groundAsset);
  const groundItem: DrawItem = { model: groundModel, matrices: [] };
  // A live reflection probe at the car, as the game has (`?probe=0` turns it off): the paint
  // and glass reflect the floor and the studio's lights around it. Its box's floor is the
  // ground, so reflections of the floor line up.
  if (params.get('probe') !== '0')
    renderer.liveProbe = { position: [0, 0.9, 0], boxMin: [-75, 0, -75], boxMax: [75, 60, 75], fade: 10 };
  const groundLook = (env: EnvironmentName) =>
    new Map<Material, Material>([[groundAsset.materials[0], groundMaterial(env)]]);

  // ---- Camera ----
  const camera = new OrbitCamera();
  camera.distance = 7;
  camera.pitch = 0.22;
  camera.yaw = 2.4;
  /** A showcase shot the camera is on (dragging or zooming leaves it). */
  let shot: ShotName | undefined;
  let setShotButtons: (v: 'orbit' | ShotName) => void = () => {};
  const orbitFov = camera.fovY;
  const leaveShot = () => {
    if (!shot) return;
    shot = undefined;
    camera.fovY = orbitFov;
    setShotButtons('orbit');
  };
  /** Puts the camera on a shot, over the car's ground; called again when a car loads. */
  const applyShot = () => {
    if (!shot) return;
    const v = shotView(SHOWCASE_SHOTS[shot], state.ground);
    camera.target = v.target;
    camera.distance = v.distance;
    camera.yaw = v.yaw;
    camera.pitch = v.pitch;
    camera.fovY = v.fovY;
  };
  let dragging = false;
  canvas.addEventListener('pointerdown', (e) => {
    leaveShot();
    dragging = true;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointerup', () => (dragging = false));
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    camera.yaw -= e.movementX * 0.005;
    camera.pitch = Math.min(1.45, Math.max(-0.05, camera.pitch + e.movementY * 0.005));
  });
  canvas.addEventListener(
    'wheel',
    (e) => {
      leaveShot();
      camera.distance = Math.min(140, Math.max(2.5, camera.distance * Math.exp(e.deltaY * 0.001)));
      e.preventDefault();
    },
    { passive: false },
  );

  // ---- Loading a car ----
  const report = $<HTMLDivElement>('report');
  const paintInput = $<HTMLInputElement>('paint');
  const specPaint = () => state.car?.set.spec.overrides?.meridian?.paint;

  const repaint = () => {
    const rgb = state.paint ?? specPaint();
    state.paints = rgb ? (state.car?.assets ?? []).map((a) => paintMap(a, rgb)) : [];
    state.items.forEach((item, i) => (item.materials = state.paints[i]));
    paintInput.value = rgb ? linearToHex(rgb) : '#808080';
  };

  const showReport = (car: LoadedCar) => {
    const { errors, warnings } = tally(car);
    const ok = errors === 0;
    const rows = car.set.levels
      .map((l, i) => {
        const s = car.reports[i].stats;
        const b = LOD_BUDGETS[l.lod];
        const cell = (v: number, max: number, text = v.toLocaleString('en')) =>
          `<td class="${v > max ? 'over' : ''}">${text}</td>`;
        return `<tr><td>LOD${l.lod}</td>${cell(s.triangles, b.triangles)}${cell(s.primitives, b.primitives)}${cell(
          s.texture,
          b.texture,
          s.texture ? `${s.texture}` : '–',
        )}<td>${(l.bytes.byteLength / 1024).toFixed(0)} KB</td></tr>`;
      })
      .join('');
    const size = car.reports[0].stats.size.map((v) => v.toFixed(2)).join(' × ');
    const issues = [
      ...state.problems.map((m) => ({ where: 'files', level: 'error' as const, code: 'files', message: m })),
      ...car.reports.flatMap((r, i) => r.issues.map((x) => ({ where: `LOD${car.set.levels[i].lod}`, ...x }))),
      ...car.setIssues.map((x) => ({ where: 'set', ...x })),
    ];
    report.innerHTML = `
      <div id="verdict" class="${ok ? 'ok' : 'fail'}">${ok ? 'car-check: ok' : 'car-check: FAILED'}</div>
      <span class="hint">${errors} errors, ${warnings} warnings</span>
      <p class="hint">${escape(car.set.label)}<br />${size} m (long × wide × high)<br />Credit: ${car.reports[0].credit ? escape(car.reports[0].credit) : '<b>none</b>'}</p>
      <table><tr><th></th><th>Triangles</th><th>Prims</th><th>Texture</th><th>Size</th></tr>${rows}</table>
      ${issues.length ? `<ul>${issues.map((x) => `<li class="${x.level}"><b>${x.where}</b> <code>${x.code}</code> ${escape(x.message)}</li>`).join('')}</ul>` : '<p class="hint">No issues.</p>'}`;
    viewer.errors = errors + state.problems.length;
    viewer.warnings = warnings;
    viewer.problems = state.problems;
  };

  const show = async (set: CarSet, problems: string[] = []) => {
    viewer.loading = true;
    const car = await loadCar(set);
    const models = await Promise.all(car.assets.map((a) => renderer.createModel(a)));
    state.models.forEach((m) => m.destroy());
    state.car = car;
    state.models = models;
    state.items = models.map((model) => ({ model, matrices: [], inProbes: false }));
    state.wheels = car.assets.map((a) => set.spec.wheels.map((w) => findNode(a, w.name)));
    state.rest = car.assets.map((a, i) =>
      state.wheels[i].map((n): Quat => (n >= 0 ? [...a.nodes[n].rotation] : [0, 0, 0, 1])),
    );
    state.problems = problems;
    state.ground = groundOf(set.spec);
    const root = mat4();
    root[13] = state.ground;
    worldMatrices(groundAsset, root, groundItem.matrices);
    camera.target = [0, state.ground + 0.65, 0];
    applyShot();
    repaint();
    showReport(car);
    viewer.car = set.label;
    viewer.loading = false;
  };

  // ---- Panel ----
  const carSelect = $<HTMLSelectElement>('car');
  const specSelect = $<HTMLSelectElement>('spec');
  for (const [k, text] of Object.entries(GENERATED)) carSelect.add(new Option(text, k));
  for (const car of REPO_CARS) carSelect.add(new Option(`Modelled: ${car.base}`, `repo:${car.base}`));
  carSelect.add(new Option('Dropped files', 'dropped'));
  for (const id of Object.keys(SPECS)) specSelect.add(new Option(id, id));
  let dropped: { name: string; bytes: Uint8Array }[] = [];

  /** Loads a modelled car from the repository, checked against its own spec. */
  const showRepo = async (car: RepoCar) => {
    specSelect.value = Object.keys(SPECS).find((k) => SPECS[k] === car.spec) ?? specSelect.value;
    const levels = await Promise.all(
      car.files.map(async (f) => ({
        lod: f.lod,
        name: f.name,
        bytes: new Uint8Array(await (await fetch(f.url)).arrayBuffer()),
      })),
    );
    return show({
      label: `${car.base} · ${car.spec.id ?? 'its spec'}`,
      levels,
      spec: car.spec,
      distances: LOD_DISTANCES,
    });
  };

  const reload = () => {
    const spec = SPECS[specSelect.value];
    if (carSelect.value === 'dropped') {
      if (!dropped.length) return;
      const { set, problems } = droppedSet(dropped, spec);
      if (set) return show(set, problems);
      state.problems = problems;
      report.innerHTML = `<div id="verdict" class="fail">Can't load</div><ul>${problems.map((p) => `<li class="error">${escape(p)}</li>`).join('')}</ul>`;
      viewer.problems = problems;
      return;
    }
    const repo = REPO_CARS.find((c) => `repo:${c.base}` === carSelect.value);
    if (repo) return showRepo(repo);
    return show(generatedSet(carSelect.value as Generated, spec));
  };
  const run = (p: Promise<void> | undefined) =>
    void p?.catch((e: unknown) => {
      const message = e instanceof Error ? e.message : String(e);
      state.problems = [message];
      viewer.problems = [message];
      viewer.loading = false;
      report.innerHTML = `<div id="verdict" class="fail">Can't load</div><ul><li class="error">${escape(message)}</li></ul>`;
    });
  carSelect.addEventListener('change', () => run(reload()));
  specSelect.addEventListener('change', () => {
    state.paint = undefined;
    run(reload());
  });

  const takeFiles = async (files: FileList | File[]) => {
    dropped = await Promise.all(
      Array.from(files).map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })),
    );
    // A dropped spec is used for the check; without one, the spec picked in the panel.
    carSelect.value = 'dropped';
    run(reload());
  };
  $<HTMLInputElement>('files').addEventListener('change', (e) => {
    const input = e.target as HTMLInputElement;
    if (input.files?.length) void takeFiles(input.files);
  });
  window.addEventListener('dragover', (e) => {
    e.preventDefault();
    document.body.classList.add('dragging');
  });
  window.addEventListener('dragleave', (e) => {
    if (!e.relatedTarget) document.body.classList.remove('dragging');
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    document.body.classList.remove('dragging');
    if (e.dataTransfer?.files.length) void takeFiles(e.dataTransfer.files);
  });

  segmented<'auto' | '0' | '1' | '2' | '3'>(
    $('lod'),
    [
      ['auto', 'Auto'],
      ['0', '0'],
      ['1', '1'],
      ['2', '2'],
      ['3', '3'],
    ],
    'auto',
    (v) => (state.fixedLod = v === 'auto' ? undefined : (Number(v) as Lod)),
  );
  const applyEnv = () => {
    renderer.environment = { ...ENVIRONMENTS[state.env].environment };
    groundItem.materials = groundLook(state.env);
  };
  segmented<EnvironmentName>(
    $('env'),
    (Object.keys(ENVIRONMENTS) as EnvironmentName[]).map((k) => [k, ENVIRONMENTS[k].label.split(' ')[0]]),
    state.env,
    (v) => {
      state.env = v;
      applyEnv();
    },
  );
  applyEnv();
  paintInput.addEventListener('input', () => {
    state.paint = hexToLinear(paintInput.value);
    repaint();
  });
  $('paint-reset').addEventListener('click', () => {
    state.paint = undefined;
    repaint();
  });
  const steer = $<HTMLInputElement>('steer');
  const spin = $<HTMLInputElement>('spin');
  const turn = $<HTMLInputElement>('turn');

  setShotButtons = segmented<'orbit' | ShotName>(
    $('shot'),
    [
      ['orbit', 'Orbit'],
      ...(Object.keys(SHOWCASE_SHOTS) as ShotName[]).map((k): [ShotName, string] => [k, SHOWCASE_SHOTS[k].label]),
    ],
    'orbit',
    (v) => viewer.shot(v === 'orbit' ? undefined : v),
  );
  viewer.shot = (name) => {
    if (!name) return leaveShot();
    shot = name;
    turn.checked = false;
    setShotButtons(name);
    applyShot();
  };
  const askedShot = params.get('shot');
  if (askedShot && askedShot in SHOWCASE_SHOTS) viewer.shot(askedShot as ShotName);

  await show(generatedSet('hero', SPECS['hero-gt']));

  // ---- Drawing ----
  /** Poses the drawn level (wheels steered and spun) and returns the items to draw. */
  const pose = (dt: number): DrawItem[] => {
    const car = state.car;
    if (!car) return [groundItem];
    const level = levelAt(
      car.set.levels.map((l) => l.lod),
      camera.distance,
      state.fixedLod,
      car.set.distances,
    );
    viewer.level = level;
    viewer.lod = car.set.levels[level].lod;
    state.spin += dt * Number(spin.value);
    const steerAngle = (Number(steer.value) * Math.PI) / 180;
    const asset: GltfAsset = car.assets[level];
    state.wheels[level].forEach((node, k) => {
      if (node < 0) return;
      const front = car.set.spec.wheels[k].position[2] > 0;
      const roll = quatFromAxisAngle([1, 0, 0], state.spin);
      const yaw = quatFromAxisAngle([0, 1, 0], front ? steerAngle : 0);
      asset.nodes[node].rotation = quatMultiply(quatMultiply(yaw, roll), state.rest[level][k]);
    });
    const item = state.items[level];
    worldMatrices(asset, mat4(), item.matrices);
    renderer.lights = state.env === 'dark' ? vehicleLights(asset, item.matrices) : [];
    return [groundItem, item];
  };

  let last = performance.now();
  let fps = 0;
  const frame = (now: number) => {
    const frameMs = now - last;
    const dt = Math.min(0.1, frameMs / 1000);
    last = now;
    fps = fps * 0.95 + (dt > 0 ? 1 / dt : 0) * 0.05;
    if (turn.checked && !dragging) camera.yaw += dt * 0.2;
    const items = pose(dt);
    gpu.resize();
    camera.update(canvas.width / canvas.height);
    renderer.render(gpu.context.getCurrentTexture(), camera, items);
    window.__frames++;
    hud.textContent = `LOD${viewer.lod} · ${camera.distance.toFixed(1)} m · ${renderer.stats.drawCalls} draws · ${fps.toFixed(0)} fps · drag to orbit, scroll to zoom`;
    requestAnimationFrame(frame);
  };
  // `?offscreen` skips the canvas loop: headless test browsers can't present WebGPU canvases.
  if (params.has('offscreen')) window.__frames = 1;
  else requestAnimationFrame(frame);

  window.__timing = async (frames, width, height) => {
    const timer = renderer.enableGpuTiming();
    const target = gpu.device.createTexture({
      size: [width, height],
      format: gpu.format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const sums: Record<string, number> = {};
    for (let i = 0; i < frames + 2; i++) {
      camera.update(width / height);
      renderer.render(target, camera, pose(0));
      await gpu.device.queue.onSubmittedWorkDone();
      // Give the timestamp read-back a moment, and skip the first frames (warm-up).
      await new Promise((r) => setTimeout(r, 30));
      if (i < 2) continue;
      for (const p of timer.last.passes) sums[p.label] = (sums[p.label] ?? 0) + p.ms / frames;
      sums.total = (sums.total ?? 0) + timer.last.totalMs / frames;
    }
    target.destroy();
    return sums;
  };

  window.__capture = async (width, height) => {
    const device = gpu.device;
    const target = device.createTexture({
      size: [width, height],
      format: gpu.format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const items = pose(0);
    camera.update(width / height);
    // With TAA, a still frame settles over the jitter pattern: start afresh, render 16.
    if (renderer.taa) renderer.resetHistory();
    for (let i = 0; i < (renderer.taa ? 16 : 1); i++) renderer.render(target, camera, items);
    const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
    const buffer = device.createBuffer({
      size: bytesPerRow * height,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const encoder = device.createCommandEncoder();
    encoder.copyTextureToBuffer({ texture: target }, { buffer, bytesPerRow }, [width, height]);
    device.queue.submit([encoder.finish()]);
    await buffer.mapAsync(GPUMapMode.READ);
    const src = new Uint8Array(buffer.getMappedRange());
    const out = new Uint8Array(width * height * 4);
    const bgra = gpu.format === 'bgra8unorm';
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const i = y * bytesPerRow + x * 4;
        const o = (y * width + x) * 4;
        out[o] = src[i + (bgra ? 2 : 0)];
        out[o + 1] = src[i + 1];
        out[o + 2] = src[i + (bgra ? 0 : 2)];
        out[o + 3] = 255;
      }
    buffer.unmap();
    buffer.destroy();
    target.destroy();
    window.__frames++;
    return out;
  };
}

main().catch((e: unknown) => {
  const message = e instanceof Error ? e.message : String(e);
  window.__error = message;
  const box = document.querySelector<HTMLDivElement>('#error')!;
  box.style.display = 'grid';
  box.textContent = `Can't start the car viewer: ${message}`;
  console.error(e);
});
