/**
 * The game: one ECS world with the physics, controls, terrain and camera as services, a
 * fixed 120 Hz scheduler, and a frame loop that renders between ticks. `Game.create` loads
 * the world around the spawn point before the car is placed, so it lands on ground.
 */
import { indexOf, Scheduler, Services, World, type Entity } from '@meridian/ecs';
import type { AssistLevel, Physics, PhysicsModule } from '@meridian/physics';
import {
  findNode,
  loadGltf,
  Renderer,
  worldMatrices,
  type DrawItem,
  type Quat,
  type ReflectionProbe,
  type Vec3,
} from '@meridian/render';
import { carAssets, CarModels } from './car-model.ts';
import { ChaseCamera } from './chase-camera.ts';
import { RescueSystem, SPOT_CLEAR } from './rescue.ts';
import {
  AudioControlsService,
  AudioService,
  SoundTriggersService,
  VoiceService,
  CameraService,
  CarBody,
  CarInput,
  CarModel,
  CarTelemetry,
  ControlsService,
  HudControlsService,
  HudService,
  PhysicsService,
  PlayerControlled,
  Pose,
  RaceHudService,
  RaceService,
  RendererService,
  RescueService,
  SceneService,
  TerrainService,
  EventsHudService,
  EventsService,
  PedestrianService,
  RaceTrafficService,
  TrafficService,
} from './components.ts';
import { AudioControls, type VolumeState } from './audio/audio-controls.ts';
import { VoiceDirector, type SoundBank, type Trigger, type VoiceBank } from '@meridian/audio';
import { VoiceRequests, type VoiceSink } from './audio/voices.ts';
import { SoundTriggers } from './audio/triggers.ts';
import type { AudioSink } from './audio/web-audio.ts';
import type { DriverControls, InputSource } from './input.ts';
import { HudControls } from './hud/hud-controls.ts';
import type { HudSink } from './hud/hud-view.ts';
import type { Course } from './race/course.ts';
import { RaceDirector, type RaceHost } from './race/director.ts';
import type { GhostStore } from './race/ghost-store.ts';
import type { EventDef } from '@meridian/world-import/browser';
import { EventDirector } from './events/director.ts';
import type { EventsHudSink } from './events/events-hud.ts';
import type { ProgressStore } from './events/progress.ts';
import { EventMarkerSystem, EventsHudSystem, EventSystem, markerGlb } from './events/systems.ts';
import { raceTrafficSettings, type RaceTraffic } from './race/race-traffic.ts';
import type { RaceHudSink } from './race/race-hud.ts';
import { GhostRenderSystem, RaceControlsSystem, RaceHudSystem, RaceInputSystem, RaceSystem } from './race/systems.ts';
import {
  AudioSystem,
  VoiceSystem,
  CarInputSystem,
  ChaseCameraSystem,
  CarRenderSystem,
  HudSystem,
  PhysicsSystem,
  PlayerInputSystem,
  TerrainSystem,
} from './systems.ts';
import { TerrainStreamer } from './terrain.ts';
import { TrafficDirector, TrafficSystem, type TrafficSettings } from './traffic/traffic-system.ts';
import {
  PedestrianDirector,
  PedestrianRenderSystem,
  PedestrianSystem,
  type PedestrianSettings,
} from './traffic/pedestrians.ts';
import { nearestOnRoads, type WorldSource } from './world-source.ts';

const WHEEL_NODES = ['wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR'];

export interface GameOptions {
  physics: PhysicsModule;
  world: WorldSource;
  controls: DriverControls;
  /** Draws the scene; left out, the game runs headless (simulation only). */
  renderer?: Renderer;
  /** Car spec JSON (default: the sample coupe). */
  carSpec?: string;
  /** The HUD and where its keys come from; left out, there's no HUD. */
  hud?: { view: HudSink; input: InputSource };
  /** The car's sounds, the mute/volume keys and their saved setting; left out, the game is silent. */
  audio?: {
    bank: SoundBank;
    sink: AudioSink;
    input: InputSource;
    volume: VolumeState;
    onVolume?: (v: VolumeState) => void;
    /** Pedestrians' voices; left out, they are silent. */
    voices?: { bank: VoiceBank; sink: VoiceSink };
  };
  /** Quality settings the simulation side needs (terrain reach, car detail distances). */
  quality?: { terrainFar: number; carLodScale: number; carTopLod?: 0 | 1; liveReflections?: boolean };
  /** Races: this world's name and courses, where personal bests are kept, the race HUD and keys. */
  race?: { world: string; courses: Course[]; store: GhostStore; hud?: RaceHudSink; input?: InputSource };
  /** Where a modelled car's files (content/cars/…) are served; default: as named. */
  carModelUrl?: (path: string) => string;
  /** Ambient traffic around the player; left out, the roads stay empty. */
  traffic?: TrafficSettings;
  /** Events (with races): this world's event files, where progress is kept, their screens. */
  events?: { events: EventDef[]; store: ProgressStore; hud?: EventsHudSink };
  /** Pedestrians on the sidewalks around the player; left out, there are none. */
  pedestrians?: PedestrianSettings;
  /**
   * Most simulation ticks per rendered frame (the scheduler's default is 8). Headless runs on a
   * software GPU raise it, so that a slow frame carries more simulated time and a test needs
   * fewer frames for the same drive.
   */
  maxStepsPerFrame?: number;
}

const NEUTRAL = { throttle: 0, brake: 0, steer: 0, handbrake: 0, shift: 0 };

export class Game implements RaceHost {
  readonly world = new World();
  readonly services = new Services();
  readonly scheduler: Scheduler;
  /** The physics world; a race starts each attempt in a fresh one (`setupRace`). */
  physics: Physics;
  terrain: TerrainStreamer;
  readonly tickRate: number;
  carSpec = '';
  /** Car models by spec (generated, or a modelled car's .glb set), loaded once each. */
  readonly carModels: CarModels;
  /** Draw items systems add (race gates, the ghost car). */
  readonly scene = new Set<DrawItem>();
  race?: RaceDirector;
  /** Ambient traffic, when on. */
  traffic?: TrafficDirector;
  /** Events, when the game has races. */
  events?: EventDirector;
  private readonly markers = new EventMarkerSystem();
  /** Pedestrians, when on. */
  pedestrians?: PedestrianDirector;
  private readonly pedestrianSettings?: PedestrianSettings;
  /** The race's traffic, while a course with traffic is set up (`setupRace`). */
  readonly raceTraffic: { director?: TrafficDirector } = {};
  /** A race track world: no AI traffic, ambient or in races. */
  get noTraffic(): boolean {
    return this.source.noTraffic === true;
  }
  /** The world's road network (races follow their routes on it). */
  get roads(): WorldSource['roads'] {
    return this.source.roads;
  }
  private readonly trafficSettings?: TrafficSettings;
  private readonly module: PhysicsModule;
  private readonly carLodScale: number;
  /** A live reflection probe follows the player's car (the desktop tiers). */
  private readonly liveReflections: boolean;
  readonly camera = new ChaseCamera();
  readonly source: WorldSource;
  readonly renderer?: Renderer;
  private readonly cameraSystem = new ChaseCameraSystem();
  readonly hudSystem = new HudSystem();
  readonly audioSystem = new AudioSystem();
  readonly voiceSystem = new VoiceSystem();
  private readonly cars: DrawItem[] = [];
  player: Entity = -1;

  private constructor(options: GameOptions) {
    this.source = options.world;
    this.renderer = options.renderer;
    this.module = options.physics;
    this.tickRate = options.physics.Physics.tick_rate();
    this.physics = new options.physics.Physics();
    this.terrain = new TerrainStreamer(this.physics, options.world, options.renderer);
    if (options.quality) this.terrain.far = options.quality.terrainFar;
    this.carLodScale = options.quality?.carLodScale ?? 1;
    this.liveReflections = options.quality?.liveReflections ?? false;
    // `this.physics` is read at each call: a race replaces it.
    this.camera.ground = (x, z, below) => {
      const h = this.physics.ground_height_below(x, z, below);
      return Number.isNaN(h) ? -Infinity : h;
    };
    this.camera.clear = (from, to, radius) => this.physics.clear_fraction(...from, ...to, radius);
    this.services
      .provide(PhysicsService, this.physics)
      .provide(ControlsService, options.controls)
      .provide(TerrainService, this.terrain)
      .provide(CameraService, this.camera)
      .provide(SceneService, this.scene)
      .provide(RaceTrafficService, this.raceTraffic)
      .provide(RescueService, {
        roads: [...options.world.roads.all()],
        placeCar: (x, z, yaw) => this.placeCar(x, z, yaw),
        occupied: (x, z) =>
          this.traffic?.traffic.cars.some((c) => Math.hypot(c.at.x - x, c.at.z - z) < SPOT_CLEAR) ?? false,
      });
    if (options.renderer) this.services.provide(RendererService, options.renderer);
    if (options.hud)
      this.services
        .provide(HudService, options.hud.view)
        .provide(HudControlsService, new HudControls(options.hud.input));
    if (options.audio) {
      const controls = new AudioControls(options.audio.input, options.audio.volume);
      if (options.audio.onVolume) controls.onChange = options.audio.onVolume;
      this.services
        .provide(AudioService, { bank: options.audio.bank, sink: options.audio.sink })
        .provide(AudioControlsService, controls)
        .provide(SoundTriggersService, new SoundTriggers());
      const voices = options.audio.voices;
      if (voices) {
        const director = new VoiceDirector(voices.bank, (set, line) => voices.sink.length(set, line));
        this.services.provide(VoiceService, { director, sink: voices.sink, requests: new VoiceRequests() });
      }
    }
    if (options.race) {
      this.race = new RaceDirector(this, options.race.store, options.race.world, options.race.courses);
      this.services.provide(RaceService, this.race);
      if (options.race.hud) this.services.provide(RaceHudService, options.race.hud);
      if (options.events) {
        this.events = new EventDirector(this.race, options.events.store, options.events.events);
        this.services.provide(EventsService, this.events);
        if (options.events.hud) this.services.provide(EventsHudService, options.events.hud);
      }
    }
    this.carModels = new CarModels(options.carModelUrl, undefined, options.quality?.carTopLod ?? 0);
    this.trafficSettings = options.traffic;
    this.pedestrianSettings = options.pedestrians;
    this.scheduler = new Scheduler(this.world, this.services, {
      tickRate: this.tickRate,
      maxStepsPerFrame: options.maxStepsPerFrame,
    });
    this.scheduler.add(
      new PlayerInputSystem(),
      new TrafficSystem(),
      new PedestrianSystem(),
      new RaceInputSystem(),
      new CarInputSystem(),
      new PhysicsSystem(),
      new RaceSystem(),
      new RescueSystem(),
      new EventSystem(),
      new GhostRenderSystem(),
      this.markers,
      new TerrainSystem(),
      new CarRenderSystem(),
      new PedestrianRenderSystem(),
      this.cameraSystem,
      this.audioSystem,
      this.voiceSystem,
      this.hudSystem,
      new RaceHudSystem(),
      new EventsHudSystem(),
    );
    if (options.race?.input) this.scheduler.add(new RaceControlsSystem(options.race.input));
  }

  static async create(options: GameOptions): Promise<Game> {
    const game = new Game(options);
    game.carSpec = options.carSpec ?? options.physics.sample_car_json();
    const spawn = options.world.spawn();
    await game.terrain.loadAround(new Float32Array([spawn.position[0], spawn.position[2]]));
    const ground = game.physics.ground_height(spawn.position[0], spawn.position[2]);
    const y = (Number.isNaN(ground) ? spawn.position[1] : ground) + 0.7;
    game.player = await game.spawnCar(game.carSpec, [spawn.position[0], y, spawn.position[2]], spawn.yaw);
    game.world.add(game.player, PlayerControlled);
    if (game.trafficSettings && !options.world.noTraffic) {
      // Traffic cars are the player's car (its physics and model), repainted.
      const traffic = new TrafficDirector(options.physics, options.world.roads, game.carSpec, game.trafficSettings);
      if (game.renderer) await traffic.load(game.renderer, game.carLodScale, game.carModels);
      game.traffic = traffic;
      game.services.provide(TrafficService, traffic);
    }
    if (game.events && game.renderer) await game.loadMarkers(game.renderer, game.events);
    if (game.pedestrianSettings && !options.world.noTraffic) {
      const peds = new PedestrianDirector(options.physics, options.world.roads, game.pedestrianSettings);
      if (game.renderer) await peds.load(game.renderer);
      game.pedestrians = peds;
      game.services.provide(PedestrianService, peds);
      // Traffic stops for pedestrians on crossings.
      if (game.traffic) game.traffic.extraObstacles = () => peds.crowd.obstacles();
    }
    return game;
  }

  /** The events' start markers: a model per event type, a draw item per event. */
  private async loadMarkers(renderer: Renderer, events: EventDirector): Promise<void> {
    const models = new Map<string, DrawItem['model']>();
    for (const { event } of events.entries) {
      let model = models.get(event.type);
      if (!model) {
        const asset = await loadGltf(markerGlb(event.type));
        // The beam is see-through (screen-door), the ring solid.
        for (const m of asset.materials) if (m.name === 'beam') m.opacity = 0.45;
        model = await renderer.createModel(asset);
        models.set(event.type, model);
      }
      this.markers.items.set(event.id, {
        model,
        matrices: worldMatrices(model.asset),
        inProbes: false,
        castShadow: false,
      });
    }
  }

  /** Adds a car to physics and the world, drawn with the model its spec names. */
  async spawnCar(spec: string, position: Vec3, yaw: number): Promise<Entity> {
    const id = this.physics.spawn_car(spec, position[0], position[1], position[2], yaw);
    const e = this.world.create();
    const [qy, qw] = [Math.sin(yaw / 2), Math.cos(yaw / 2)];
    const pose = { x: position[0], y: position[1], z: position[2], qx: 0, qy, qz: 0, qw };
    this.world.add(e, CarBody, { id });
    this.world.add(e, Pose, { ...pose, px: pose.x, py: pose.y, pz: pose.z, pqx: 0, pqy: qy, pqz: 0, pqw: qw });
    this.world.add(e, CarTelemetry, { state: this.physics.car_state(id), drive: this.physics.car_telemetry(id) });
    this.world.add(e, CarInput, { input: { ...NEUTRAL } });
    if (this.renderer) {
      const { assets, glbs } = await carAssets(this.carModels, spec);
      const renderer = this.renderer;
      const models = await Promise.all(assets.map((a) => renderer.createModel(a)));
      const asset = assets[0];
      const wheels = WHEEL_NODES.map((n) => findNode(asset, n));
      const item: DrawItem = { model: models[0], matrices: [], inProbes: false };
      this.cars.push(item);
      this.world.add(e, CarModel, {
        asset,
        item,
        wheels,
        restRotation: wheels.map((w): Quat => (w >= 0 ? [...asset.nodes[w].rotation] : [0, 0, 0, 1])),
        restTranslation: wheels.map((w): Vec3 => (w >= 0 ? [...asset.nodes[w].translation] : [0, 0, 0])),
        lods: models.length > 1 ? { models, distances: glbs.distances.map((d) => d * this.carLodScale) } : undefined,
      });
    }
    return e;
  }

  async setupRace(points: [number, number][], x: number, z: number, yaw: number, traffic?: RaceTraffic): Promise<void> {
    // The ambient traffic goes, and the last attempt's: an attempt starts with the player's
    // car alone in a fresh world, and its own traffic (if the course has any) starts from its
    // seed on the run's first tick, so it replays.
    this.traffic?.clear(this.world, this.physics, this.scene);
    this.dropRaceTraffic();
    this.placing = undefined;
    const anchors = new Float32Array(points.flat());
    // A fresh world: no history (bodies, contacts, tiles loaded on the way) leaks into the run.
    const physics = new this.module.Physics();
    const terrain = new TerrainStreamer(physics, this.source, this.renderer);
    terrain.near = this.terrain.near;
    terrain.far = this.terrain.far;
    terrain.anchors = anchors;
    terrain.paused = true;
    try {
      await terrain.loadAround(new Float32Array(0));
    } catch (e) {
      terrain.dispose();
      physics.free();
      throw e;
    }
    const old = { physics: this.physics, terrain: this.terrain };
    this.physics = physics;
    this.terrain = terrain;
    this.services.replace(PhysicsService, physics).replace(TerrainService, terrain);
    // The player's car, moved into the new world with its assists.
    const telemetry = this.world.get(this.player, CarTelemetry)!;
    const [abs, tcs, esc] = [telemetry.drive[2], telemetry.drive[3], telemetry.drive[4]] as AssistLevel[];
    const ground = physics.ground_height(x, z);
    const y = (Number.isNaN(ground) ? 0 : ground) + 0.7;
    const id = physics.spawn_car(this.carSpec, x, y, z, yaw);
    physics.set_assists(id, abs, tcs, esc);
    const i = indexOf(this.player);
    this.world.store(CarBody).id[i] = id;
    const [qy, qw] = [Math.sin(yaw / 2), Math.cos(yaw / 2)];
    const p = this.world.store(Pose);
    [p.x[i], p.y[i], p.z[i], p.qx[i], p.qy[i], p.qz[i], p.qw[i]] = [x, y, z, 0, qy, 0, qw];
    [p.px[i], p.py[i], p.pz[i], p.pqx[i], p.pqy[i], p.pqz[i], p.pqw[i]] = [x, y, z, 0, qy, 0, qw];
    telemetry.state = physics.car_state(id);
    telemetry.drive = physics.car_telemetry(id);
    this.world.get(this.player, CarInput)!.input = { ...NEUTRAL };
    terrain.paused = false;
    old.terrain.dispose();
    old.physics.free();
    if (traffic) this.raceTraffic.director = await this.trafficDirector(raceTrafficSettings(traffic));
  }

  /** A traffic model on this world's roads, with the traffic cars' look (shared, loaded once). */
  private async trafficDirector(settings: TrafficSettings): Promise<TrafficDirector> {
    const director = new TrafficDirector(this.module, this.source.roads, this.carSpec, settings);
    const look = this.traffic ?? this.trafficLook;
    if (look) director.shareLook(look);
    else if (this.renderer) {
      await director.load(this.renderer, this.carLodScale, this.carModels);
      this.trafficLook = director;
    }
    return director;
  }

  private trafficLook?: TrafficDirector;

  private dropRaceTraffic(): void {
    this.raceTraffic.director?.clear(this.world, this.physics, this.scene);
    this.raceTraffic.director?.traffic.free();
    this.raceTraffic.director = undefined;
  }

  /** The race traffic's state hash, while there is race traffic. */
  trafficHash(): string | undefined {
    return this.raceTraffic.director?.traffic.hash();
  }

  /** The ghost car's model: the player's car at its middle level of detail. */
  async ghostGlb(): Promise<Uint8Array> {
    const { lods } = await this.carModels.glbs(this.carSpec);
    return lods[Math.min(1, lods.length - 1)];
  }

  /**
   * Puts the player's car at (x, z) facing `yaw`, on the ground there. Where the ground is not
   * loaded yet it goes at the height of the nearest road, and is put on the ground again once
   * the ground arrives (before, it went to 0 m and fell through the world when it came).
   */
  placeCar(x: number, z: number, yaw: number): void {
    const physics = this.physics;
    const i = indexOf(this.player);
    const id = this.world.store(CarBody).id[i];
    const ground = physics.ground_height(x, z);
    const loaded = !Number.isNaN(ground);
    this.placing = loaded ? undefined : [x, z, yaw];
    const y = (loaded ? ground : nearestOnRoads([...this.source.roads.all()], [x, z]).position[1]) + 0.7;
    physics.place_car(id, x, y, z, yaw);
    // Both poses: no interpolated streak (and no gate crossed) from where the car was.
    const [qy, qw] = [Math.sin(yaw / 2), Math.cos(yaw / 2)];
    const p = this.world.store(Pose);
    [p.x[i], p.y[i], p.z[i], p.qx[i], p.qy[i], p.qz[i], p.qw[i]] = [x, y, z, 0, qy, 0, qw];
    [p.px[i], p.py[i], p.pz[i], p.pqx[i], p.pqy[i], p.pqz[i], p.pqw[i]] = [x, y, z, 0, qy, 0, qw];
    const telemetry = this.world.get(this.player, CarTelemetry)!;
    telemetry.state = physics.car_state(id);
    telemetry.drive = physics.car_telemetry(id);
    // A camera cut: TAA's history of the old view mustn't bleed into the new one.
    this.renderer?.resetHistory();
  }

  endRace(): void {
    this.dropRaceTraffic();
    this.terrain.anchors = new Float32Array(0);
  }

  sound(trigger: Trigger): void {
    this.services.tryGet(SoundTriggersService)?.fire(trigger);
  }

  groundHeight(x: number, z: number): number {
    const h = this.physics.ground_height(x, z);
    return Number.isNaN(h) ? 0 : h;
  }

  stateHash(): string {
    return this.physics.state_hash();
  }

  /** The player car's speed (m/s), rpm and gear. */
  get playerState(): { speed: number; rpm: number; gear: number; position: Vec3 } {
    const state = this.world.get(this.player, CarTelemetry)?.state;
    const pose = this.world.read(this.player, Pose);
    return {
      speed: state?.[10] ?? 0,
      rpm: state?.[11] ?? 0,
      gear: state?.[12] ?? 0,
      position: [pose.x, pose.y, pose.z],
    };
  }

  /** Runs the ticks due after `dt` seconds of real time, then the frame systems. */
  /** A placement made before the ground there was loaded: made again once it is. */
  private placing?: [number, number, number];

  frame(dt: number, aspect: number): void {
    if (this.placing && !Number.isNaN(this.physics.ground_height(this.placing[0], this.placing[1])))
      this.placeCar(...this.placing);
    this.cameraSystem.aspect = aspect;
    this.scheduler.frame(dt);
  }

  /**
   * The live reflection probe at the player's car: captured a metre above the ground under it
   * (the car itself isn't in probes), its box the street around it with the road as its floor,
   * so the road and the buildings line up in the paint.
   */
  private carProbe(): ReflectionProbe {
    const pose = this.world.read(this.player, Pose);
    const h = this.physics.ground_height(pose.x, pose.z);
    const ground = Number.isNaN(h) ? pose.y - 0.7 : h;
    return {
      position: [pose.x, ground + 1, pose.z],
      boxMin: [pose.x - 60, ground, pose.z - 60],
      boxMax: [pose.x + 60, ground + 60, pose.z + 60],
      fade: 10,
    };
  }

  /** Draws the current frame into `target`. */
  render(target: GPUTexture): void {
    if (this.renderer && this.liveReflections && this.player >= 0) this.renderer.liveProbe = this.carProbe();
    this.renderer?.render(target, this.camera, [...this.terrain.drawItems(), ...this.cars, ...this.scene]);
  }
}
