/**
 * Meridian Drive's game client.
 *
 * - `?world=<area>` loads `/world/<area>/` (the importer's output, served from
 *   `data/world/<area>` by the dev and preview servers; default `hollywood`).
 * - `?world=test` uses a generated world instead (no data needed; the CI smoke test).
 * - `?car=sample` drives the physics' sample coupe (placeholder model) instead of the
 *   hero car (crates/vehicle/cars/hero-gt.json, generated model in three levels of detail).
 * - `?offscreen` renders into an offscreen texture instead of the canvas (headless browsers
 *   can't present WebGPU canvases).
 *
 * Drive with W A S D or the arrow keys, Space for the handbrake, or a gamepad. T shows the
 * telemetry overlay; 1, 2, 3 step ABS, TCS and ESC through off / low / high. M mutes the
 * sound, - and = change its volume; sound starts with the first key press or click.
 * R starts (or restarts) the world's race from content/races, C switches course, Esc leaves it.
 */
import { loadPhysics } from '@meridian/physics';
import physicsGlueUrl from '@meridian/physics/pkg/physics_wasm.js?url';
import physicsWasmUrl from '@meridian/physics/pkg/physics_wasm_bg.wasm?url';
import { initWebGpu, Renderer, WebGpuUnavailableError } from '@meridian/render';
import carSounds from '../../../content/audio/car.json' with { type: 'json' };
import heroCarSpec from '../../../crates/vehicle/cars/hero-gt.json?raw';
import type { VolumeState } from './audio/audio-controls.ts';
import { parseSoundBank } from './audio/bank.ts';
import { WebAudioOutput } from './audio/web-audio.ts';
import { Game } from './game.ts';
import { HudView } from './hud/hud-view.ts';
import { parseCourse, type Course } from './race/course.ts';
import { defaultGhostStore } from './race/ghost-store.ts';
import { RaceHudView } from './race/race-hud.ts';
import { DriverControls, KeyboardSource } from './input.ts';
import { HttpWorld, SyntheticWorld, type WorldSource } from './world-source.ts';

declare global {
  interface Window {
    __game?: Game;
    __frames: number;
    __error?: string;
  }
}
window.__frames = 0;

const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
const status = document.querySelector<HTMLDivElement>('#status')!;
const credit = document.querySelector<HTMLDivElement>('#credit')!;
const params = new URLSearchParams(location.search);

const area = params.get('world') ?? (import.meta.env.VITE_DEFAULT_WORLD || 'hollywood');

/** Every race course in content/races, checked. */
function loadCourses(): Course[] {
  const files = import.meta.glob<unknown>('../../../content/races/**/*.json', { eager: true, import: 'default' });
  return Object.entries(files).flatMap(([path, json]) => {
    try {
      return [parseCourse(json)];
    } catch (e) {
      console.warn(`Skipping ${path}:`, e);
      return [];
    }
  });
}

async function loadWorld(): Promise<WorldSource> {
  if (area === 'test') return new SyntheticWorld();
  const world = await HttpWorld.load(
    new URL(`world/${encodeURIComponent(area)}/`, new URL(import.meta.env.BASE_URL, location.href)).href,
  );
  // `?at=x,z` starts on the road nearest that point (the editor's "Drive here").
  const at = params.get('at')?.split(',').map(Number);
  if (at?.length === 2 && at.every(Number.isFinite)) world.near = [at[0], at[1]];
  return world;
}

async function main(): Promise<void> {
  status.textContent = 'Loading physics and world…';
  const [physics, world, gpu] = await Promise.all([
    loadPhysics({ moduleUrl: new URL(physicsGlueUrl, location.href), wasmUrl: physicsWasmUrl }),
    loadWorld(),
    initWebGpu(canvas),
  ]);
  const renderer = new Renderer(gpu.device, gpu.format, { sampleCount: 4 });
  const keyboard = new KeyboardSource(window);
  const controls = new DriverControls(keyboard);
  const hud = { view: new HudView(document), input: keyboard };
  const audio = startAudio(keyboard);
  const race = {
    world: area,
    courses: loadCourses(),
    store: defaultGhostStore(),
    hud: new RaceHudView(document),
    input: keyboard,
  };
  // The hero car by default; `?car=sample` drives the physics' sample coupe instead.
  const carSpec = params.get('car') === 'sample' ? physics.sample_car_json() : heroCarSpec;
  const game = await Game.create({ physics, world, controls, renderer, hud, audio, race, carSpec });
  window.__game = game;
  credit.textContent = world.attribution;

  const offscreen = params.has('offscreen');
  let target: GPUTexture | undefined;
  const offscreenTarget = () => {
    if (!target)
      target = gpu.device.createTexture({
        size: [960, 540],
        format: gpu.format,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
      });
    return target;
  };

  let last = performance.now();
  let fps = 60;
  const frame = (now: number) => {
    const dt = Math.min(0.25, (now - last) / 1000);
    last = now;
    fps = fps * 0.95 + (dt > 0 ? 1 / dt : 60) * 0.05;
    if (!offscreen) gpu.resize();
    const [w, h] = offscreen ? [960, 540] : [canvas.width, canvas.height];
    game.frame(dt, w / h);
    game.render(offscreen ? offscreenTarget() : gpu.context.getCurrentTexture());
    window.__frames++;
    const t = game.terrain.stats;
    status.textContent =
      `${world.name} · ${fps.toFixed(0)} fps\n` +
      `terrain ${t.full} full + ${t.loaded - t.full} coarse tiles${t.pending ? ` · ${t.pending} loading` : ''}\n` +
      'W A S D / arrows drive · Space handbrake · T telemetry · 1 2 3 assists · M sound · R race';
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

const VOLUME_KEY = 'meridian.volume';

/** The car's sounds, with the saved volume; none when the browser has no Web Audio. */
function startAudio(input: KeyboardSource) {
  try {
    const bank = parseSoundBank(carSounds);
    const sink = new WebAudioOutput(bank);
    // Browsers start audio only after a user gesture.
    const resume = () => sink.resume();
    for (const type of ['keydown', 'pointerdown'] as const) window.addEventListener(type, resume);
    let volume: VolumeState = { volume: bank.master, muted: false };
    try {
      volume = { ...volume, ...(JSON.parse(localStorage.getItem(VOLUME_KEY) ?? '{}') as Partial<VolumeState>) };
    } catch {
      // A bad saved value: keep the default.
    }
    const onVolume = (v: VolumeState) => localStorage.setItem(VOLUME_KEY, JSON.stringify(v));
    return { bank, sink, input, volume, onVolume };
  } catch (e) {
    console.warn('No sound:', e);
    return undefined;
  }
}

main().catch((e: unknown) => {
  const message = e instanceof Error ? e.message : String(e);
  window.__error = message;
  const box = document.querySelector<HTMLDivElement>('#error')!;
  box.style.display = 'grid';
  status.textContent = '';
  if (e instanceof WebGpuUnavailableError) {
    const panel = document.createElement('div');
    const title = document.createElement('h2');
    title.textContent = 'This browser can’t run Meridian Drive yet';
    const body = document.createElement('p');
    body.textContent =
      `The game draws with WebGPU, and here it isn’t available (${message.replace(/\.$/, '')}). ` +
      'Try a current Chrome or Edge on Windows, macOS or Android, or Safari 26 on macOS, iOS or iPadOS. ' +
      'On Linux, Chrome needs WebGPU switched on in chrome://flags. Check that hardware acceleration is on.';
    panel.append(title, body);
    box.replaceChildren(panel);
  } else {
    box.textContent = `Can't start the game: ${message}`;
  }
  console.error(e);
});
