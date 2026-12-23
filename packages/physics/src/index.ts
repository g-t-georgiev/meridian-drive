/**
 * Typed loader for the physics WASM module built from `crates/physics-wasm`
 * (`bun run --filter @meridian/physics build:wasm`, output in `pkg/`, not committed).
 * The browser passes nothing (the module fetches its `.wasm` next to the JS); Node passes
 * the bytes.
 */

/** Surface ids, matching `vehicle::Surface` in Rust. */
export const Surface = {
  Asphalt: 0,
  Concrete: 1,
  Cobbles: 2,
  Gravel: 3,
  Dirt: 4,
  Grass: 5,
  Sand: 6,
  Snow: 7,
  Ice: 8,
  Kerb: 9,
  ForestFloor: 10,
} as const;
export type Surface = (typeof Surface)[keyof typeof Surface];

/** Layout of `car_state`: 13 header floats, then 7 per wheel. */
export const CAR_HEADER = 13;
export const WHEEL_FIELDS = 7;
/** Layout of `car_telemetry`: 11 header floats, then 9 per wheel. */
export const TELEMETRY_HEADER = 11;
export const TELEMETRY_WHEEL_FIELDS = 9;

/** Assist levels: off, low (lets the car slide more), high. */
export const AssistLevel = { off: 0, low: 1, high: 2 } as const;
export type AssistLevel = (typeof AssistLevel)[keyof typeof AssistLevel];

export interface Physics {
  readonly tick: number;
  add_ground(halfExtent: number, surface: Surface): void;
  add_box(
    x: number,
    y: number,
    z: number,
    hx: number,
    hy: number,
    hz: number,
    yaw: number,
    pitch: number,
    surface: Surface,
  ): void;
  add_trimesh(vertices: Float32Array, indices: Uint32Array, surface: Surface): void;
  /** Terrain tile as a heightfield: res x res heights, row-major from the tile's -x, -z corner. */
  add_terrain_tile(tx: number, tz: number, heights: Float32Array, res: number, coarse: boolean, surface: Surface): void;
  remove_terrain_tile(tx: number, tz: number): boolean;
  /** Static mesh owned by a tile (roads, decks, walls): world-space xyz triples and triangle indices. */
  add_tile_mesh(tx: number, tz: number, vertices: Float32Array, indices: Uint32Array, surface: Surface): void;
  remove_tile_meshes(tx: number, tz: number): number;
  /** Ground surface per cell of a terrain tile (land cover): res x res surface ids, row-major from the tile's -x, -z corner. */
  set_terrain_surfaces(tx: number, tz: number, res: number, cells: Uint8Array): void;
  remove_terrain_surfaces(tx: number, tz: number): boolean;
  /** Streaming plan for car positions (x0, z0, x1, z1, ...): triples (op, tx, tz), op 0 unload, 1 full, 2 coarse. */
  terrain_plan(xz: Float32Array, near: number, far: number): Int32Array;
  /** Static ground height under (x, z), NaN where there is none. */
  ground_height(x: number, z: number): number;
  /** The highest static surface under (x, z) no higher than `below` (under a bridge, the ground), NaN where there is none. */
  ground_height_below(x: number, z: number, below: number): number;
  /** How far (0 to 1) a ball gets from the first point to the second before static geometry (not cars) stops it. */
  clear_fraction(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, radius: number): number;
  spawn_car(specJson: string, x: number, y: number, z: number, yaw: number): number;
  remove_car(car: number): void;
  /** Sets the car moving at `speed` m/s along its heading, its wheels rolling with it (no skid). */
  set_car_speed(car: number, speed: number): void;
  /** An impulse on a car (N·s) at a world point: a pedestrian it knocked down pushing back. */
  apply_car_impulse(car: number, ix: number, iy: number, iz: number, px: number, py: number, pz: number): void;
  /** Puts the car at (x, y, z) facing `yaw`, standing still with its wheels stopped. */
  place_car(car: number, x: number, y: number, z: number, yaw: number): void;
  set_input(car: number, throttle: number, brake: number, steer: number, handbrake: number, shift: number): void;
  set_input_wire(car: number, bytes: Uint8Array): void;
  set_weather(wetness: number): void;
  step(): void;
  car_state(car: number): Float32Array;
  /** Driving telemetry (see TELEMETRY_HEADER and `decodeTelemetry`). */
  car_telemetry(car: number): Float32Array;
  set_assists(car: number, abs: AssistLevel, tcs: AssistLevel, esc: AssistLevel): void;
  state_hash(): string;
  free(): void;
}

/**
 * Layout of `TrafficSim.cars` / `car`, per car: id, lane, station, speed, acceleration,
 * dodge, physical (0 / 1), distance off its lane, granted connector (-1: none), paint, pace,
 * length, seconds still, seconds waited, then its centre x, y, z, the direction it
 * points in dx, dz and its grade.
 */
export const TRAFFIC_CAR_FIELDS = 20;
/** Layout of the obstacles passed to `TrafficSim.step`: x, z, heading, speed, length, person (0 / 1). */
export const TRAFFIC_OBSTACLE_FIELDS = 6;

/** The traffic model (crates/traffic-core) in the physics module: see packages/traffic. */
export interface TrafficSim {
  density: number;
  step(dt: number, hasFocus: boolean, x: number, z: number, obstacles: Float64Array): void;
  cars(): Float64Array;
  car(id: number): Float64Array;
  honks(): Uint32Array;
  set_physical(id: number, physical: boolean): void;
  release(id: number, x: number, z: number, dx: number, dz: number): void;
  sync(id: number, x: number, z: number, speed: number): void;
  point_ahead(id: number, ahead: number): Float64Array;
  place(lane: number, s: number, v: number, pace: number, paint: number): number;
  remove(id: number): void;
  clear(): void;
  set_keep_clear(ax: number, az: number, bx: number, bz: number, half: number): void;
  clear_keep_clear(): void;
  hash(): string;
  lane_count(): number;
  lane_is_connector(lane: number): boolean;
  lane_id(lane: number): string;
  lane_points(lane: number): Float64Array;
  lane_next(lane: number): Uint32Array;
  free(): void;
}

export interface TrafficSimClass {
  /** Traffic on the driven roads of `edgesJson` (the road graph's edges as JSON). */
  new (edgesJson: string, seed: number, density: number, radius: number, spawnMin: number): TrafficSim;
}

/**
 * Layout of `Perceiver.perceive`'s input: per pedestrian id, x, z, facing, state (0 free, 1
 * evading, 2 knocked down) and the way it would rather evade (x, z); per car id, x, z,
 * heading, speed, horn, half its length and half its width (0: a usual car's).
 */
export const PERCEIVE_PED_FIELDS = 7;
export const PERCEIVE_CAR_FIELDS = 8;
/**
 * Its output, per pedestrian: id, count, then `PERCEIVE_THREATS` slots of
 * `PERCEIVE_THREAT_FIELDS`: car id, seen, heard, reacted, time to collision (-1: none), miss,
 * closing speed, margin (-1e9: none), scare.
 */
export const PERCEIVE_THREATS = 3;
export const PERCEIVE_THREAT_FIELDS = 9;
/**
 * Then an evasion: move (-1: none; 0 freeze, 1 step back, 2 sidestep, 3 run, 4 jump, 5 dive),
 * car id, direction x, z, delay, speed, distance, hold, lift.
 */
export const EVASION_FIELDS = 9;
/**
 * Then a knock: outcome (-1: none; 0 stagger, 1 glancing, 2 hit), car id, severity, thrown x,
 * up, z, spin, tumble, seconds down.
 */
export const KNOCK_FIELDS = 9;
/** `Perceiver.get_up`: recovery (0 flee, 1 shake off, 2 rub an arm, 3 limp), rise, after. */
export const GET_UP_FIELDS = 3;
/** `Perceiver.bystander`: role (0 scatter, 1 watch, 2 film, 3 help, 4 confront, 5 leave), delay, speed, duration. */
export const PART_FIELDS = 4;

/** Pedestrians' perception of cars and evasion (crates/traffic-core/src/perception.rs, evasion.rs): see packages/traffic. */
export interface Perceiver {
  /** Reaction, attentiveness, on phone (0 / 1), agility, temperament. */
  traits(id: number): Float64Array;
  perceive(peds: Float64Array, cars: Float64Array, dt: number): Float64Array;
  get_up(id: number, severity: number, carDistance: number): Float64Array;
  witnesses(id: number, x: number, z: number, facing: number, kx: number, kz: number): boolean;
  /** `scene`: 0 the car about, 1 stopped by the victim, 2 gone. */
  bystander(id: number, toVictim: number, toCar: number, scene: number): Float64Array;
  next_bang(id: number): number;
  free(): void;
}

export interface PhysicsModule {
  Physics: { new (): Physics; tick_rate(): number };
  TrafficSim: TrafficSimClass;
  Perceiver: { new (seed: number): Perceiver };
  /** Hash of the traffic reference scenario (compare with the native build). */
  traffic_reference_hash(): string;
  reference_scenario_hash(): string;
  /** Combined hash of the reference handling scenarios (skidpad, step steer, braking, jump). */
  handling_scenarios_hash(): string;
  sample_car_json(): string;
}

/** Car state decoded from `car_state` (for tools and tests; hot paths read the floats). */
export interface CarState {
  position: [number, number, number];
  rotation: [number, number, number, number];
  velocity: [number, number, number];
  speed: number;
  rpm: number;
  gear: number;
  wheels: {
    steer: number;
    spin: number;
    compression: number;
    slipRatio: number;
    slipAngle: number;
    inContact: boolean;
    surface: number;
  }[];
}

/** Telemetry decoded from `car_telemetry`. */
export interface CarTelemetryData {
  throttle: number;
  brake: number;
  assists: { abs: AssistLevel; tcs: AssistLevel; esc: AssistLevel };
  /** Which assists acted on the last substep. */
  active: { abs: boolean; tcs: boolean; esc: boolean };
  idleRpm: number;
  redlineRpm: number;
  gears: number;
  wheels: {
    slipRatio: number;
    /** rad */
    slipAngle: number;
    /** N */
    load: number;
    /** °C */
    surfaceTemp: number;
    coreTemp: number;
    /** 0 new .. 1 worn out */
    wear: number;
    /** N·m */
    driveTorque: number;
    inContact: boolean;
    surface: number;
  }[];
}

export function decodeTelemetry(f: Float32Array): CarTelemetryData {
  const wheels: CarTelemetryData['wheels'] = [];
  for (let o = TELEMETRY_HEADER; o + TELEMETRY_WHEEL_FIELDS <= f.length; o += TELEMETRY_WHEEL_FIELDS) {
    wheels.push({
      slipRatio: f[o],
      slipAngle: f[o + 1],
      load: f[o + 2],
      surfaceTemp: f[o + 3],
      coreTemp: f[o + 4],
      wear: f[o + 5],
      driveTorque: f[o + 6],
      inContact: f[o + 7] === 1,
      surface: f[o + 8],
    });
  }
  return {
    throttle: f[0],
    brake: f[1],
    assists: { abs: f[2] as AssistLevel, tcs: f[3] as AssistLevel, esc: f[4] as AssistLevel },
    active: { abs: f[5] === 1, tcs: f[6] === 1, esc: f[7] === 1 },
    idleRpm: f[8],
    redlineRpm: f[9],
    gears: f[10],
    wheels,
  };
}

export function decodeCarState(f: Float32Array): CarState {
  const wheels: CarState['wheels'] = [];
  for (let o = CAR_HEADER; o + WHEEL_FIELDS <= f.length; o += WHEEL_FIELDS) {
    wheels.push({
      steer: f[o],
      spin: f[o + 1],
      compression: f[o + 2],
      slipRatio: f[o + 3],
      slipAngle: f[o + 4],
      inContact: f[o + 5] === 1,
      surface: f[o + 6],
    });
  }
  return {
    position: [f[0], f[1], f[2]],
    rotation: [f[3], f[4], f[5], f[6]],
    velocity: [f[7], f[8], f[9]],
    speed: f[10],
    rpm: f[11],
    gear: f[12],
    wheels,
  };
}

/**
 * Loads and instantiates the module. `wasm` is the compiled bytes (Node, workers) or left
 * out in the browser. `moduleUrl` points at the wasm-bindgen JS glue. A bundled app passes
 * `wasmUrl` (e.g. `import url from '@meridian/physics/pkg/physics_wasm_bg.wasm?url'`): the
 * bundler moves the files, so the glue can't find the `.wasm` next to itself.
 */
export async function loadPhysics(
  options: { wasm?: BufferSource; moduleUrl?: string | URL; wasmUrl?: string | URL } = {},
): Promise<PhysicsModule> {
  const url = options.moduleUrl ?? new URL('../pkg/physics_wasm.js', import.meta.url);
  const glue = (await import(url.toString())) as PhysicsModule & {
    default(init?: { module_or_path?: BufferSource | string | URL }): Promise<unknown>;
    initSync(init: { module: BufferSource }): unknown;
  };
  if (options.wasm) glue.initSync({ module: options.wasm });
  else await glue.default(options.wasmUrl ? { module_or_path: options.wasmUrl } : undefined);
  return glue;
}
