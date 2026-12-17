/**
 * The game's systems, in the order the scheduler runs them each tick and frame:
 *
 * - fixed 120 Hz: `PlayerInputSystem` (Input) → `PhysicsSystem` (Simulation) →
 *   `TerrainSystem` (PostSimulation);
 * - per frame: `CarRenderSystem` then `ChaseCameraSystem` (Render), `AudioSystem` (Audio),
 *   `HudSystem` (Ui).
 */
import { indexOf, Phase, System, type Query, type SystemContext } from '@meridian/ecs';
import { CAR_HEADER, WHEEL_FIELDS } from '@meridian/physics';
import { fromTRS, mat4, quatFromAxisAngle, quatMultiply, worldMatrices, type Quat } from '@meridian/render';
import { bankMix, carSignals, type BankMix, type SignalValues, type VoicePlay } from '@meridian/audio';
import { audioInput } from './audio/car-input.ts';
import { hudReadout, nextLevel, type HudReadout } from './hud/readout.ts';
import {
  AudioControlsService,
  AudioService,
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
  TerrainService,
  SoundTriggersService,
  TrafficCarId,
  VoiceService,
} from './components.ts';

/** Samples the local controls into the player's car input. */
export class PlayerInputSystem extends System {
  readonly phase = Phase.Input;
  private query!: Query;

  init({ world }: SystemContext): void {
    this.query = world.query([CarInput, PlayerControlled]);
  }

  update({ world, services, dt }: SystemContext): void {
    const input = services.get(ControlsService).sample(dt);
    for (let k = 0; k < this.query.size; k++) world.get(this.query.entities[k], CarInput)!.input = input;
  }
}

/**
 * Hands every car's input to the physics, last in the Input phase (after anything that
 * adjusts it, such as a race holding the car during the countdown).
 */
export class CarInputSystem extends System {
  readonly phase = Phase.Input;
  readonly order = 10;
  private query!: Query;

  init({ world }: SystemContext): void {
    this.query = world.query([CarBody, CarInput]);
  }

  update({ world, services }: SystemContext): void {
    const physics = services.get(PhysicsService);
    const body = world.store(CarBody);
    for (let k = 0; k < this.query.size; k++) {
      const e = this.query.entities[k];
      const car = body.id[indexOf(e)];
      const c = world.get(e, CarInput)!;
      if (c.wire) {
        physics.set_input_wire(car, c.wire);
        c.wire = undefined;
      } else {
        const i = c.input;
        physics.set_input(car, i.throttle, i.brake, i.steer, i.handbrake, i.shift);
      }
    }
  }
}

/** Steps the physics one tick and copies every car's state back into the world. */
export class PhysicsSystem extends System {
  readonly phase = Phase.Simulation;
  private query!: Query;

  init({ world }: SystemContext): void {
    this.query = world.query([CarBody, Pose]);
  }

  update({ world, services }: SystemContext): void {
    const physics = services.get(PhysicsService);
    physics.step();
    const body = world.store(CarBody);
    const pose = world.store(Pose);
    for (let k = 0; k < this.query.size; k++) {
      const e = this.query.entities[k];
      const i = indexOf(e);
      const state = physics.car_state(body.id[i]);
      if (state.length < CAR_HEADER) continue;
      pose.px[i] = pose.x[i];
      pose.py[i] = pose.y[i];
      pose.pz[i] = pose.z[i];
      pose.pqx[i] = pose.qx[i];
      pose.pqy[i] = pose.qy[i];
      pose.pqz[i] = pose.qz[i];
      pose.pqw[i] = pose.qw[i];
      pose.x[i] = state[0];
      pose.y[i] = state[1];
      pose.z[i] = state[2];
      pose.qx[i] = state[3];
      pose.qy[i] = state[4];
      pose.qz[i] = state[5];
      pose.qw[i] = state[6];
      const telemetry = world.get(e, CarTelemetry);
      if (telemetry) telemetry.state = state;
    }
  }
}

/** Streams terrain around the cars every `interval` ticks. */
export class TerrainSystem extends System {
  readonly phase = Phase.PostSimulation;
  interval = 15;
  private query!: Query;
  private busy = false;
  private readonly points = new Float32Array(64);

  init({ world }: SystemContext): void {
    // Traffic cars in the physics are always near the player: they don't move the terrain.
    this.query = world.query([CarBody, Pose], [TrafficCarId]);
  }

  update({ world, services, tick }: SystemContext): void {
    if (this.busy || tick % this.interval !== 0) return;
    const pose = world.store(Pose);
    const n = Math.min(this.query.size, this.points.length / 2);
    for (let k = 0; k < n; k++) {
      const i = indexOf(this.query.entities[k]);
      this.points[2 * k] = pose.x[i];
      this.points[2 * k + 1] = pose.z[i];
    }
    const terrain = services.get(TerrainService);
    if (terrain.paused) return;
    this.busy = true;
    void terrain.update(this.points.subarray(0, 2 * n)).finally(() => (this.busy = false));
  }
}

/** Interpolated chassis pose, as a position and unit quaternion (scratch, reused). */
const scratch = { position: [0, 0, 0] as [number, number, number], rotation: [0, 0, 0, 1] as Quat };

export function interpolatedPose(world: SystemContext['world'], i: number, alpha: number): typeof scratch {
  const p = world.store(Pose);
  const a = alpha;
  scratch.position[0] = p.px[i] + (p.x[i] - p.px[i]) * a;
  scratch.position[1] = p.py[i] + (p.y[i] - p.py[i]) * a;
  scratch.position[2] = p.pz[i] + (p.z[i] - p.pz[i]) * a;
  // Normalised lerp, taking the short way round.
  const sign = p.pqx[i] * p.qx[i] + p.pqy[i] * p.qy[i] + p.pqz[i] * p.qz[i] + p.pqw[i] * p.qw[i] < 0 ? -1 : 1;
  const q: Quat = [
    p.pqx[i] + (sign * p.qx[i] - p.pqx[i]) * a,
    p.pqy[i] + (sign * p.qy[i] - p.pqy[i]) * a,
    p.pqz[i] + (sign * p.qz[i] - p.pqz[i]) * a,
    p.pqw[i] + (sign * p.qw[i] - p.pqw[i]) * a,
  ];
  const len = Math.hypot(...q) || 1;
  for (let k = 0; k < 4; k++) scratch.rotation[k] = q[k] / len;
  return scratch;
}

/** Heading of a rotation: radians about +Y of its forward (+Z) axis. */
export function headingOf(q: Quat): number {
  const [x, y, z, w] = q;
  // Forward axis (0, 0, 1) rotated: x and z components.
  const fx = 2 * (x * z + w * y);
  const fz = 1 - 2 * (x * x + y * y);
  return Math.atan2(fx, fz);
}

/**
 * Poses each car's model between the last two ticks and turns its wheels (cars in the physics;
 * kinematic traffic cars have no wheel state and keep theirs still).
 */
export class CarRenderSystem extends System {
  readonly phase = Phase.Render;
  private query!: Query;
  private readonly root = mat4();
  private readonly axisX: [number, number, number] = [1, 0, 0];
  private readonly axisY: [number, number, number] = [0, 1, 0];

  init({ world }: SystemContext): void {
    this.query = world.query([Pose, CarModel]);
  }

  update({ world, services, alpha }: SystemContext): void {
    const eye = services.has(CameraService) ? services.get(CameraService).position : undefined;
    for (let k = 0; k < this.query.size; k++) {
      const e = this.query.entities[k];
      const visual = world.get(e, CarModel)!;
      const state = world.get(e, CarTelemetry)?.state;
      const pose = interpolatedPose(world, indexOf(e), alpha);
      if (visual.lods && eye) {
        const p = pose.position;
        const d = Math.hypot(p[0] - eye[0], p[1] - eye[1], p[2] - eye[2]);
        let level = 0;
        while (level < visual.lods.distances.length && d >= visual.lods.distances[level]) level++;
        visual.item.model = visual.lods.models[Math.min(level, visual.lods.models.length - 1)];
      }
      fromTRS(this.root, pose.position, pose.rotation, [1, 1, 1]);
      if (state) {
        visual.wheels.forEach((node, w) => {
          if (node < 0) return;
          const o = CAR_HEADER + w * WHEEL_FIELDS;
          const steer = quatFromAxisAngle(this.axisY, state[o]);
          const roll = quatFromAxisAngle(this.axisX, state[o + 1]);
          const n = visual.asset.nodes[node];
          n.rotation = quatMultiply(quatMultiply(steer, roll), visual.restRotation[w]);
          const rest = visual.restTranslation[w];
          // The wheel centre sits `compression` metres above its fully extended position.
          n.translation = [rest[0], rest[1] + state[o + 2], rest[2]];
        });
      }
      worldMatrices(visual.asset, this.root, visual.item.matrices);
    }
  }
}

/** Points the chase camera at the player's car. */
export class ChaseCameraSystem extends System {
  readonly phase = Phase.Render;
  readonly order = 1;
  aspect = 16 / 9;
  private query!: Query;

  init({ world }: SystemContext): void {
    this.query = world.query([CarBody, Pose, PlayerControlled]);
  }

  update({ world, services, dt, alpha }: SystemContext): void {
    if (this.query.size === 0) return;
    const e = this.query.entities[0];
    const pose = interpolatedPose(world, indexOf(e), alpha);
    const speed = world.get(e, CarTelemetry)?.state[10] ?? 0;
    services.get(CameraService).follow(pose.position, headingOf(pose.rotation), speed, dt, this.aspect);
  }
}

/**
 * The player's HUD: reads the HUD controls (overlay toggle, assist levels), applies assist
 * changes to the player's car, refreshes its `drive` telemetry once per frame and hands
 * the readout to the HUD view. Without a HUD service it only keeps the telemetry fresh.
 */
export class HudSystem extends System {
  readonly phase = Phase.Ui;
  overlay = false;
  /** The last readout shown (for tests and tools). */
  last?: HudReadout;
  private query!: Query;

  init({ world }: SystemContext): void {
    this.query = world.query([CarBody, CarTelemetry, PlayerControlled]);
  }

  update({ world, services }: SystemContext): void {
    if (this.query.size === 0) return;
    const physics = services.get(PhysicsService);
    const e = this.query.entities[0];
    const car = world.store(CarBody).id[indexOf(e)];
    const telemetry = world.get(e, CarTelemetry)!;
    const controls = services.has(HudControlsService) ? services.get(HudControlsService).sample() : undefined;
    if (controls?.toggleOverlay) this.overlay = !this.overlay;
    if (controls?.cycle.length) {
      const t = telemetry.drive;
      const levels = { abs: t[2], tcs: t[3], esc: t[4] } as Record<'abs' | 'tcs' | 'esc', 0 | 1 | 2>;
      for (const name of controls.cycle) levels[name] = nextLevel(levels[name]);
      physics.set_assists(car, levels.abs, levels.tcs, levels.esc);
    }
    telemetry.drive = physics.car_telemetry(car);
    this.last = hudReadout(telemetry.state, telemetry.drive);
    if (services.has(HudService)) services.get(HudService).show(this.last, this.overlay);
  }
}

/**
 * The player car's sounds (Audio phase): turns its state and telemetry into the bank's
 * signals and the signals into every cue's mix (@meridian/audio), hands that to the sink,
 * plays the one-shot events triggered this frame, and applies the mute and volume keys.
 * Telemetry `drive` is the one the HUD system refreshed last frame (16 ms old at most).
 */
export class AudioSystem extends System {
  readonly phase = Phase.Audio;
  /** The last signals and mix sent (for tests and tools). */
  signals?: SignalValues;
  last?: BankMix;
  private query!: Query;

  init({ world, services }: SystemContext): void {
    this.query = world.query([CarBody, CarTelemetry, PlayerControlled]);
    if (services.has(AudioService) && services.has(AudioControlsService)) {
      const { volume, muted } = services.get(AudioControlsService).state;
      services.get(AudioService).sink.setVolume(volume, muted);
    }
  }

  update({ world, services }: SystemContext): void {
    if (!services.has(AudioService)) return;
    const { bank, sink } = services.get(AudioService);
    if (services.has(AudioControlsService)) {
      const controls = services.get(AudioControlsService);
      if (controls.sample()) sink.setVolume(controls.state.volume, controls.state.muted);
    }
    if (services.has(SoundTriggersService))
      for (const trigger of services.get(SoundTriggersService).drain())
        for (const [id, event] of Object.entries(bank.events ?? {})) if (event.trigger === trigger) sink.play(id);
    if (this.query.size === 0) return;
    const t = world.get(this.query.entities[0], CarTelemetry)!;
    this.signals = carSignals(bank, audioInput(t.state, t.drive));
    this.last = bankMix(bank, this.signals);
    sink.apply(this.last);
  }
}

/**
 * Pedestrians' voices (Audio phase): the tick's requests (shouts, bangs, knocks), picked by
 * the voice bank's director (cooldowns, range, how many at once) and played around the
 * listener, the camera, facing the player's car.
 */
export class VoiceSystem extends System {
  readonly phase = Phase.Audio;
  readonly order = 2;
  private time = 0;
  /** What was played last frame (for tests and tools). */
  last: VoicePlay[] = [];

  update({ world, services, dt }: SystemContext): void {
    const voices = services.tryGet(VoiceService);
    if (!voices) return;
    this.time += dt;
    const camera = services.get(CameraService).position;
    const player = world.query([Pose, PlayerControlled]).entities[0];
    const pose = world.store(Pose);
    const i = player !== undefined ? indexOf(player) : -1;
    let [fx, fz] = i >= 0 ? [pose.x[i] - camera[0], pose.z[i] - camera[2]] : [0, 1];
    const n = Math.hypot(fx, fz) || 1;
    [fx, fz] = [fx / n, fz / n];
    voices.sink.listen(camera[0], camera[1], camera[2], fx, fz);
    this.last = voices.director.pick(voices.requests.drain(), this.time, camera[0], camera[2]);
    for (const p of this.last) voices.sink.play(p);
  }
}
