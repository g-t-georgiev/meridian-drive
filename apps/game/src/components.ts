/**
 * The game's components and services. Hot per-tick data is typed-array components; cold
 * handles (render assets, the physics module) are object components or services.
 */
import { defineComponent, defineObject, defineTag, token } from '@meridian/ecs';
import type { RescueRoads } from './rescue.ts';
import type { Physics } from '@meridian/physics';
import type { DrawItem, GltfAsset, Model, Quat, Renderer, Vec3 } from '@meridian/render';
import type { AudioControls } from './audio/audio-controls.ts';
import type { SoundBank, VoiceDirector } from '@meridian/audio';
import type { SoundTriggers } from './audio/triggers.ts';
import type { VoiceRequests, VoiceSink } from './audio/voices.ts';
import type { AudioSink } from './audio/web-audio.ts';
import type { ChaseCamera } from './chase-camera.ts';
import type { HudControls } from './hud/hud-controls.ts';
import type { HudSink } from './hud/hud-view.ts';
import type { DriverControls, DriverInput } from './input.ts';
import type { RaceDirector } from './race/director.ts';
import type { RaceHudSink } from './race/race-hud.ts';
import type { TerrainStreamer } from './terrain.ts';
import type { TrafficDirector } from './traffic/traffic-system.ts';
import type { PedestrianDirector } from './traffic/pedestrians.ts';
import type { EventDirector } from './events/director.ts';
import type { EventsHudSink } from './events/events-hud.ts';

/** A car in the physics world: its id there. */
export const CarBody = defineComponent('CarBody', { id: 'u32' });

/**
 * The chassis pose at the last two fixed ticks (world metres, unit quaternion), so frames
 * can draw it between them. f64 so far-from-origin positions keep their precision.
 */
export const Pose = defineComponent('Pose', {
  x: 'f64',
  y: 'f64',
  z: 'f64',
  qx: 'f64',
  qy: 'f64',
  qz: 'f64',
  qw: 'f64',
  px: 'f64',
  py: 'f64',
  pz: 'f64',
  pqx: 'f64',
  pqy: 'f64',
  pqz: 'f64',
  pqw: 'f64',
});

/**
 * The car's latest physics floats: `state` (`car_state`: pose, speed, rpm, gear, wheels)
 * every tick; `drive` (`car_telemetry`: pedals, assists, tyre loads, temperatures, wear)
 * once per frame for the player's HUD.
 */
export interface Telemetry {
  state: Float32Array;
  drive: Float32Array;
}
export const CarTelemetry = defineObject<Telemetry>('CarTelemetry');

/**
 * What a car's driver asks for this tick. `wire`, when set, is the exact 6-byte form to
 * apply instead (a recorded race run: see race/ghost.ts); it's used for one tick.
 */
export interface CarInputState {
  input: DriverInput;
  wire?: Uint8Array;
}
export const CarInput = defineObject<CarInputState>('CarInput');

/** An ambient traffic car: its id in the traffic model. */
export const TrafficCarId = defineComponent('TrafficCarId', { id: 'u32' });

/** A pedestrian's id in the crowd model. */
export const PedestrianId = defineComponent('PedestrianId', { id: 'u32' });

/** How a pedestrian is drawn: the figure, its draw item, its walk phase and whether it is shown. */
/** A pedestrian figure's gait. */
export type Gait =
  | 'walk'
  | 'idle'
  | 'shake'
  | 'rub'
  | 'limp'
  | 'still'
  | 'film'
  | 'kneel'
  | 'help'
  | 'gesture'
  | 'bang';

export interface FigureVisual {
  asset: GltfAsset;
  item: DrawItem;
  stride: number;
  /** Height above the ground (a jump or dive), metres; 0 standing .. 1 lying (a dive). */
  lift: number;
  lean: number;
  /** How it stands and walks (after a knock: shaking off, rubbing an arm, limping). */
  gait: Gait;
  /** Its own walk: 0 an amble .. 1 brisk (from its pace). */
  style: number;
  /** Looking at a phone: head down. */
  phone: boolean;
  shown: boolean;
  /** No pose yet to draw from. */
  fresh: boolean;
}
export const Figure = defineObject<FigureVisual>('Figure');

/** Driven by the local player's controls. */
export const PlayerControlled = defineTag('PlayerControlled');

/** How a car is drawn: its glTF, draw item and the wheel nodes the physics turns. */
export interface CarVisual {
  asset: GltfAsset;
  item: DrawItem;
  /** Node index per physics wheel (same order as the car spec), -1 if the model has none. */
  wheels: number[];
  /** Each wheel node's rest rotation and translation. */
  restRotation: Quat[];
  restTranslation: Vec3[];
  /**
   * Levels of detail, nearest first, with the distances (m) beyond which each further one
   * is drawn. They share `asset`'s node tree, so the same matrices pose any of them.
   */
  lods?: { models: Model[]; distances: readonly number[] };
}
export const CarModel = defineObject<CarVisual>('CarModel');

export const PhysicsService = token<Physics>('physics');
export const ControlsService = token<DriverControls>('controls');
export const TerrainService = token<TerrainStreamer>('terrain');
export const CameraService = token<ChaseCamera>('camera');
/** HUD controls (overlay toggle, assist levels); absent when headless. */
export const HudControlsService = token<HudControls>('hudControls');
/** Where the HUD is drawn; absent when headless. */
export const HudService = token<HudSink>('hud');
/** The player car's sounds: the bank and where they play; absent when silent (tests, headless). */
export const AudioService = token<{ bank: SoundBank; sink: AudioSink }>('audio');
/** One-shot sound triggers raised this frame; the audio system plays and clears them. */
export const SoundTriggersService = token<SoundTriggers>('sound-triggers');
/** Pedestrians' voices: the bank's director, what plays them, and the tick's requests. */
export const VoiceService = token<{ director: VoiceDirector; sink: VoiceSink; requests: VoiceRequests }>('voices');
/** Mute and volume keys; absent when silent. */
export const AudioControlsService = token<AudioControls>('audioControls');
/** Races: courses, the current attempt, personal bests; absent when the world has none. */
export const RaceService = token<RaceDirector>('race');
/** Where the race HUD is drawn; absent when headless. */
export const RaceHudService = token<RaceHudSink>('raceHud');
/** Extra draw items systems add to the scene (race gates, the ghost car). */
export const SceneService = token<Set<DrawItem>>('scene');
/** Ambient traffic; absent with `?traffic=off`. */
export const TrafficService = token<TrafficDirector>('traffic');
/** This world's events and the player's progress; absent without races. */
export const EventsService = token<EventDirector>('events');
/** Where the events list, the marker prompt and medals are drawn; absent when headless. */
export const EventsHudService = token<EventsHudSink>('eventsHud');
/** Pedestrians; absent with `?peds=off`. */
export const PedestrianService = token<PedestrianDirector>('pedestrians');
/** A race's own traffic, while its course has some (always provided; empty otherwise). */
export const RaceTrafficService = token<{ director?: TrafficDirector }>('raceTraffic');
/** What putting a fallen car back on a road needs (rescue.ts). */
export const RescueService = token<{ roads: RescueRoads; placeCar(x: number, z: number, yaw: number): void }>('rescue');
/** Absent when running without a GPU (headless simulation). */
export const RendererService = token<Renderer>('renderer');
