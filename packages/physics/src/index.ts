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
} as const;
export type Surface = (typeof Surface)[keyof typeof Surface];

/** Layout of `car_state`: 13 header floats, then 7 per wheel. */
export const CAR_HEADER = 13;
export const WHEEL_FIELDS = 7;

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
  /** Streaming plan for car positions (x0, z0, x1, z1, ...): triples (op, tx, tz), op 0 unload, 1 full, 2 coarse. */
  terrain_plan(xz: Float32Array, near: number, far: number): Int32Array;
  /** Static ground height under (x, z), NaN where there is none. */
  ground_height(x: number, z: number): number;
  spawn_car(specJson: string, x: number, y: number, z: number, yaw: number): number;
  remove_car(car: number): void;
  set_input(car: number, throttle: number, brake: number, steer: number, handbrake: number, shift: number): void;
  set_input_wire(car: number, bytes: Uint8Array): void;
  set_weather(wetness: number): void;
  step(): void;
  car_state(car: number): Float32Array;
  state_hash(): string;
  free(): void;
}

export interface PhysicsModule {
  Physics: { new (): Physics; tick_rate(): number };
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
