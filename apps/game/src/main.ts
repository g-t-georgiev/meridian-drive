/**
 * Meridian Drive's game client.
 *
 * - `?world=<area>` loads `/world/<area>/` (the importer's output, served from
 *   `data/world/<area>` by the dev and preview servers; default `hollywood`).
 * - `?world=test` uses a generated world instead (no data needed; the CI smoke test).
 * - `?car=sample` drives the physics' sample coupe (placeholder model) instead of the
 *   hero car (crates/vehicle/cars/hero-gt.json, generated model in three levels of detail);
 *   `?car=coupe` drives the Coupe Proto-7, a modelled car (crates/vehicle/cars/coupe-proto7.json,
 *   its files in content/cars/coupe-proto7/).
 * - `?quality=high|medium|low` picks a quality tier (default: low on touch screens, else
 *   medium; see quality.ts). Low caps at 30 fps with dynamic resolution and shows the
 *   on-screen touch controls (`?touch` shows them on any tier).
 * - `?offscreen` renders into an offscreen texture instead of the canvas (headless browsers
 *   can't present WebGPU canvases).
 * - `?at=x,z` starts on the road nearest that point (the editor's "Drive here").
 * - `?perf` shows the performance overlay: frame, CPU and GPU pass times, draws and lights,
 *   against the quality tier's budget.
 *
 * Drive with W A S D or the arrow keys, Space for the handbrake, or a gamepad. T shows the
 * telemetry overlay; 1, 2, 3 step ABS, TCS and ESC through off / low / high. M mutes the
 * sound, - and = change its volume; sound starts with the first key press or click.
 * R starts (or restarts) the world's race from content/races, C switches course, Esc leaves it.
 * Events (content/events) stand as start markers: drive into one to race it for medals; L lists them.
 * `?race=<id>` starts that course on load; `?course=<course JSON>` adds a course (the
 * editor's "Race here", saved or not) and starts it.
 * - `?traffic=off` leaves the roads empty; `?traffic=<number>` seeds the ambient traffic
 *   (default 1). How many cars, and how many near you are driven in the physics, come from
 *   the quality tier.
 * - `?peds=off` leaves the sidewalks empty (pedestrians are sized by the quality tier);
 *   `?pedlab` doubles them, draws their perception and stages one with P or O;
 *   `?peddebug` draws the perception alone (docs/pedestrians.md).
 */
import { PedDebugSystem, PedDebugView, PedLabSystem } from './traffic/ped-debug.ts';
import { loadPhysics } from '@meridian/physics';
import physicsGlueUrl from '@meridian/physics/pkg/physics_wasm.js?url';
import physicsWasmUrl from '@meridian/physics/pkg/physics_wasm_bg.wasm?url';
import { FrameRateGovernor, PerfOverlay } from '@meridian/perf';
import { initWebGpu, Renderer, WebGpuUnavailableError } from '@meridian/render';
import { enableKtx2 } from '@meridian/render/basis-web';
import carSounds from '../../../content/audio/car.json' with { type: 'json' };
import voiceSounds from '../../../content/audio/voices.json' with { type: 'json' };
import heroCarSpec from '../../../crates/vehicle/cars/hero-gt.json?raw';
import coupeSpec from '../../../crates/vehicle/cars/coupe-proto7.json?raw';
import type { VolumeState } from './audio/audio-controls.ts';
import { parseSoundBank, parseVoiceBank } from '@meridian/audio';
import { WebVoiceOutput } from './audio/voices.ts';
import { WebAudioOutput } from './audio/web-audio.ts';
import { Game } from './game.ts';
import { HudView } from './hud/hud-view.ts';
import { parseCourse, type Course } from './race/course.ts';
import { defaultGhostStore } from './race/ghost-store.ts';
import { RaceHudView } from './race/race-hud.ts';
import { EventsHudView } from './events/events-hud.ts';
import { defaultProgressStore } from './events/progress.ts';
import { parseEvent, type EventDef } from '@meridian/world-import/browser';
import { DriverControls, KeyboardSource, type InputSource } from './input.ts';
import { browserHints, pickQuality, resolutionCap } from './quality.ts';
import { CombinedSource, TouchControlsView } from './touch.ts';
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

/** Every race course in content/races, checked, with `?course=` in place of its saved copy. */
function loadCourses(): { courses: Course[]; inline?: Course } {
  const files = import.meta.glob<unknown>('../../../content/races/**/*.json', { eager: true, import: 'default' });
  const courses = Object.entries(files).flatMap(([path, json]) => {
    try {
      return [parseCourse(json)];
    } catch (e) {
      console.warn(`Skipping ${path}:`, e);
      return [];
    }
  });
  let inline: Course | undefined;
  const raw = params.get('course');
  if (raw) {
    try {
      inline = parseCourse(JSON.parse(raw));
      const i = courses.findIndex((c) => c.world === inline!.world && c.id === inline!.id);
      if (i >= 0) courses[i] = inline;
      else courses.push(inline);
    } catch (e) {
      console.warn('Ignoring ?course=:', e);
    }
  }
  return { courses, inline };
}

/** Every event in content/events, checked. */
function loadEvents(): EventDef[] {
  const files = import.meta.glob<unknown>('../../../content/events/**/*.json', { eager: true, import: 'default' });
  return Object.entries(files).flatMap(([path, json]) => {
    try {
      return [parseEvent(json)];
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
  const quality = pickQuality(browserHints(params));
  enableKtx2();
  const [physics, world, gpu] = await Promise.all([
    loadPhysics({ moduleUrl: new URL(physicsGlueUrl, location.href), wasmUrl: physicsWasmUrl }),
    loadWorld(),
    initWebGpu(canvas, { maxPixelRatio: quality.maxPixelRatio }),
  ]);
  const renderer = new Renderer(gpu.device, gpu.format, {
    sampleCount: quality.msaa,
    shadows: quality.shadows,
    taa: quality.taa,
    ao: quality.ao,
    bloom: quality.bloom,
  });
  const keyboard = new KeyboardSource(window);
  // On-screen controls on touch screens (or with `?touch`), alongside the keyboard.
  const touch = quality.tier === 'low' || params.has('touch') ? new TouchControlsView(document) : undefined;
  const input: InputSource = touch ? new CombinedSource(keyboard, touch.source) : keyboard;
  const controls = new DriverControls(input);
  const hud = { view: new HudView(document), input };
  const audio = startAudio(input);
  const { courses, inline } = loadCourses();
  const raceHud = new RaceHudView(document);
  const race = {
    world: area,
    courses,
    store: defaultGhostStore(),
    hud: raceHud,
    input,
  };
  // The hero car by default; `?car=sample` drives the physics' sample coupe instead.
  const carSpec =
    params.get('car') === 'sample'
      ? physics.sample_car_json()
      : params.get('car') === 'coupe'
        ? coupeSpec
        : heroCarSpec;
  // Ambient traffic, sized by the quality tier: `?traffic=off` leaves the roads empty,
  // `?traffic=<number>` seeds it (the same seed and driving give the same traffic).
  const trafficParam = params.get('traffic');
  const traffic =
    trafficParam === 'off'
      ? undefined
      : {
          seed: Number.isFinite(Number(trafficParam)) && trafficParam ? Number(trafficParam) : 1,
          density: quality.budget.trafficCars,
          physical: quality.budget.trafficPhysical,
          radius: quality.budget.trafficRadius,
        };
  // Pedestrians on the sidewalks, sized by the tier too: `?peds=off` leaves them empty.
  // `?pedlab` is the pedestrians' lab: twice as many, and their perception drawn over the game
  // (`?peddebug` draws it alone).
  const pedLab = params.has('pedlab');
  const pedestrians =
    params.get('peds') === 'off'
      ? undefined
      : {
          seed: traffic?.seed ?? 1,
          density: quality.budget.pedestrians * (pedLab ? 2 : 1),
          drawRadius: quality.budget.pedestrianDrawRadius,
        };
  const game = await Game.create({
    physics,
    world,
    controls,
    renderer,
    hud,
    audio,
    race,
    carSpec,
    carModelUrl: (path) => CAR_FILES[`../../../content/cars/${path}`] ?? path,
    quality,
    // Offscreen (headless tests on a software GPU) a frame can take seconds: let each one
    // carry up to a quarter second of simulation (the frame's capped dt) rather than 8 ticks.
    maxStepsPerFrame: params.has('offscreen') ? 30 : undefined,
    traffic,
    pedestrians,
    events: { events: loadEvents(), store: defaultProgressStore(), hud: new EventsHudView(document, raceHud.award) },
  });
  window.__game = game;
  if (pedLab || params.has('peddebug')) game.scheduler.add(new PedDebugSystem(new PedDebugView(document)));
  // The lab's keys: P puts someone frozen in the car's path, O someone walking.
  if (pedLab) game.scheduler.add(new PedLabSystem(input));
  credit.textContent = world.attribution;
  // A modelled car's credit goes with the map's (generated cars are this repository's own).
  void game.carModels.glbs(carSpec).then((m) => {
    if (m.credit) credit.textContent = `${world.attribution} · Car: ${m.credit}`;
  });
  const raceId = inline?.id ?? params.get('race');
  if (raceId) {
    const course = game.race?.courses.find((c) => c.id === raceId);
    if (course) void game.race!.start(course);
    else console.warn(`No course ${raceId} in ${area}`);
  }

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

  const governor = new FrameRateGovernor(quality.budget);
  // `?perf` shows the performance overlay against the tier's budget (GPU pass times where the
  // browser has timestamp queries).
  const overlay = params.has('perf') ? new PerfOverlay(document.body, quality.tier) : undefined;
  if (overlay) renderer.enableGpuTiming();
  // A frame is skipped when it comes sooner than this after the last (the tier's fps cap).
  const minInterval = quality.fpsCap ? 1000 / quality.fpsCap - 3 : 0;
  let last = performance.now();
  let fps = 60;
  let scale = 1;
  // Offscreen there's no swap chain to hold the page back, so a slow GPU (software rendering
  // in CI) would fall further and further behind: the page queued 240 frames in a few seconds
  // and the GPU then spent minutes on them, stalling everything after. Keep two in flight.
  let inFlight = 0;
  const frame = (now: number) => {
    requestAnimationFrame(frame);
    if (offscreen && inFlight >= 2) return;
    if (now - last < minInterval) return;
    const interval = now - last;
    const dt = Math.min(0.25, interval / 1000);
    last = now;
    fps = fps * 0.95 + (dt > 0 ? 1 / dt : 60) * 0.05;
    if (!offscreen) {
      const ratio = Math.min(window.devicePixelRatio || 1, quality.maxPixelRatio);
      scale =
        governor.update(interval) *
        resolutionCap(quality.budget, canvas.clientWidth * ratio, canvas.clientHeight * ratio);
      gpu.resize(scale);
    }
    const [w, h] = offscreen ? [960, 540] : [canvas.width, canvas.height];
    game.frame(dt, w / h);
    game.render(offscreen ? offscreenTarget() : gpu.context.getCurrentTexture());
    if (offscreen) {
      inFlight++;
      void gpu.device.queue.onSubmittedWorkDone().then(() => inFlight--);
    }
    window.__frames++;
    if (overlay) {
      const r = renderer;
      overlay.update({
        frameMs: interval,
        cpuMs: r.stats.cpuMs,
        gpu: r.timer?.supported ? r.timer.last : undefined,
        drawCalls: r.stats.drawCalls,
        instances: r.stats.instances,
        lights: r.stats.lights,
        resolution: [w, h],
      });
    }
    const t = game.terrain.stats;
    status.textContent =
      `${world.name} · ${fps.toFixed(0)} fps · ${quality.tier} quality · ${w}×${h}\n` +
      `terrain ${t.full} full + ${t.loaded - t.full} coarse tiles${t.pending ? ` · ${t.pending} loading` : ''}` +
      (touch ? '' : '\nW A S D / arrows drive · Space handbrake · T telemetry · 1 2 3 assists · M sound · R race');
  };
  requestAnimationFrame(frame);
}

const VOLUME_KEY = 'meridian.volume';

/** Modelled cars' files (content/cars/…, docs/car-asset-kit.md), as the URLs the build serves them at. */
const CAR_FILES = import.meta.glob<string>('../../../content/cars/**/*.glb', {
  query: '?url',
  import: 'default',
  eager: true,
});

/** Sound files the banks name (content/audio/…), as the URLs the build serves them at. */
const SOUND_FILES = import.meta.glob<string>('../../../content/audio/**/*.{wav,ogg,opus,m4a,mp3}', {
  query: '?url',
  import: 'default',
  eager: true,
});

/** The car's sounds, with the saved volume; none when the browser has no Web Audio. */
function startAudio(input: InputSource) {
  try {
    const bank = parseSoundBank(carSounds);
    const resolve = (path: string) => SOUND_FILES[`../../../content/audio/${path}`] ?? path;
    const sink = new WebAudioOutput(bank, resolve);
    const voiceBank = parseVoiceBank(voiceSounds);
    const voices = { bank: voiceBank, sink: new WebVoiceOutput(voiceBank, sink.context, sink.output, resolve) };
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
    return { bank, sink, input, volume, onVolume, voices };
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
