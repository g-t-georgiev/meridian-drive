/**
 * The game: one ECS world with the physics, controls, terrain and camera as services, a
 * fixed 120 Hz scheduler, and a frame loop that renders between ticks. `Game.create` loads
 * the world around the spawn point before the car is placed, so it lands on ground.
 */
import { Scheduler, Services, World, type Entity } from '@meridian/ecs';
import type { Physics, PhysicsModule } from '@meridian/physics';
import { findNode, loadGltf, placeholderCarGlb, Renderer, type DrawItem, type Quat, type Vec3 } from '@meridian/render';
import { ChaseCamera } from './chase-camera.ts';
import {
  AudioControlsService,
  AudioService,
  CameraService,
  CarBody,
  CarModel,
  CarTelemetry,
  ControlsService,
  HudControlsService,
  HudService,
  PhysicsService,
  PlayerControlled,
  Pose,
  RendererService,
  TerrainService,
} from './components.ts';
import { AudioControls, type VolumeState } from './audio/audio-controls.ts';
import type { SoundBank } from './audio/bank.ts';
import type { AudioSink } from './audio/web-audio.ts';
import type { DriverControls, InputSource } from './input.ts';
import { HudControls } from './hud/hud-controls.ts';
import type { HudSink } from './hud/hud-view.ts';
import {
  AudioSystem,
  ChaseCameraSystem,
  CarRenderSystem,
  HudSystem,
  PhysicsSystem,
  PlayerInputSystem,
  TerrainSystem,
} from './systems.ts';
import { TerrainStreamer } from './terrain.ts';
import type { WorldSource } from './world-source.ts';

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
  };
}

export class Game {
  readonly world = new World();
  readonly services = new Services();
  readonly scheduler: Scheduler;
  readonly physics: Physics;
  readonly terrain: TerrainStreamer;
  readonly camera = new ChaseCamera();
  readonly source: WorldSource;
  private readonly renderer?: Renderer;
  private readonly cameraSystem = new ChaseCameraSystem();
  readonly hudSystem = new HudSystem();
  readonly audioSystem = new AudioSystem();
  private readonly cars: DrawItem[] = [];
  player: Entity = -1;

  private constructor(options: GameOptions) {
    this.source = options.world;
    this.renderer = options.renderer;
    this.physics = new options.physics.Physics();
    this.terrain = new TerrainStreamer(this.physics, options.world, options.renderer);
    this.camera.ground = (x, z) => {
      const h = this.physics.ground_height(x, z);
      return Number.isNaN(h) ? -Infinity : h;
    };
    this.services
      .provide(PhysicsService, this.physics)
      .provide(ControlsService, options.controls)
      .provide(TerrainService, this.terrain)
      .provide(CameraService, this.camera);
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
        .provide(AudioControlsService, controls);
    }
    this.scheduler = new Scheduler(this.world, this.services, { tickRate: options.physics.Physics.tick_rate() });
    this.scheduler.add(
      new PlayerInputSystem(),
      new PhysicsSystem(),
      new TerrainSystem(),
      new CarRenderSystem(),
      this.cameraSystem,
      this.audioSystem,
      this.hudSystem,
    );
  }

  static async create(options: GameOptions): Promise<Game> {
    const game = new Game(options);
    const spawn = options.world.spawn();
    await game.terrain.loadAround(new Float32Array([spawn.position[0], spawn.position[2]]));
    const ground = game.physics.ground_height(spawn.position[0], spawn.position[2]);
    const y = (Number.isNaN(ground) ? spawn.position[1] : ground) + 0.7;
    game.player = await game.spawnCar(
      options.carSpec ?? options.physics.sample_car_json(),
      [spawn.position[0], y, spawn.position[2]],
      spawn.yaw,
    );
    game.world.add(game.player, PlayerControlled);
    return game;
  }

  /** Adds a car to physics and the world, with the placeholder model. */
  async spawnCar(spec: string, position: Vec3, yaw: number): Promise<Entity> {
    const id = this.physics.spawn_car(spec, position[0], position[1], position[2], yaw);
    const e = this.world.create();
    const [qy, qw] = [Math.sin(yaw / 2), Math.cos(yaw / 2)];
    const pose = { x: position[0], y: position[1], z: position[2], qx: 0, qy, qz: 0, qw };
    this.world.add(e, CarBody, { id });
    this.world.add(e, Pose, { ...pose, px: pose.x, py: pose.y, pz: pose.z, pqx: 0, pqy: qy, pqz: 0, pqw: qw });
    this.world.add(e, CarTelemetry, { state: this.physics.car_state(id), drive: this.physics.car_telemetry(id) });
    if (this.renderer) {
      const asset = await loadGltf(placeholderCarGlb());
      const wheels = WHEEL_NODES.map((n) => findNode(asset, n));
      const item: DrawItem = { model: await this.renderer.createModel(asset), matrices: [], inProbes: false };
      this.cars.push(item);
      this.world.add(e, CarModel, {
        asset,
        item,
        wheels,
        restRotation: wheels.map((w): Quat => (w >= 0 ? [...asset.nodes[w].rotation] : [0, 0, 0, 1])),
        restTranslation: wheels.map((w): Vec3 => (w >= 0 ? [...asset.nodes[w].translation] : [0, 0, 0])),
      });
    }
    return e;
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
  frame(dt: number, aspect: number): void {
    this.cameraSystem.aspect = aspect;
    this.scheduler.frame(dt);
  }

  /** Draws the current frame into `target`. */
  render(target: GPUTexture): void {
    this.renderer?.render(target, this.camera, [...this.terrain.drawItems(), ...this.cars]);
  }
}
