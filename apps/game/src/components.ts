/**
 * The game's components and services. Hot per-tick data is typed-array components; cold
 * handles (render assets, the physics module) are object components or services.
 */
import { defineComponent, defineObject, defineTag, token } from '@meridian/ecs';
import type { Physics } from '@meridian/physics';
import type { DrawItem, GltfAsset, Quat, Renderer, Vec3 } from '@meridian/render';
import type { ChaseCamera } from './chase-camera.ts';
import type { DriverControls } from './input.ts';
import type { TerrainStreamer } from './terrain.ts';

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

/** The car's latest `car_state` floats (speed, rpm, gear and per-wheel state). */
export interface Telemetry {
  state: Float32Array;
}
export const CarTelemetry = defineObject<Telemetry>('CarTelemetry');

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
}
export const CarModel = defineObject<CarVisual>('CarModel');

export const PhysicsService = token<Physics>('physics');
export const ControlsService = token<DriverControls>('controls');
export const TerrainService = token<TerrainStreamer>('terrain');
export const CameraService = token<ChaseCamera>('camera');
/** Absent when running without a GPU (headless simulation). */
export const RendererService = token<Renderer>('renderer');
