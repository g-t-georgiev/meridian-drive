//! JavaScript bindings. The game and the Node server load the same `.wasm`.

use physics_core::{CarId, Lod, Simulation, TerrainRings, TileKey};
use vehicle::{AssistLevel, AssistLevels, CarSpec, DriverInput, Surface};
use wasm_bindgen::prelude::*;

mod perception;
mod traffic;
pub use perception::{
    EVASION_FIELDS, GET_UP_FIELDS, KNOCK_FIELDS, PART_FIELDS, PERCEIVE_CAR_FIELDS, PERCEIVE_PED_FIELDS,
    PERCEIVE_THREAT_FIELDS, PERCEIVE_THREATS, Perceiver, TRAITS_FIELDS,
};
pub use traffic::{TRAFFIC_CAR_FIELDS, TRAFFIC_OBSTACLE_FIELDS, TrafficSim, traffic_reference_hash};

#[wasm_bindgen]
pub struct Physics {
    sim: Simulation,
}

/// Floats per car in `car_state`: position (3), rotation quaternion (4), linear velocity (3),
/// speed, rpm, gear, then per wheel: steer angle, spin angle, compression, slip ratio,
/// slip angle, in-contact flag, surface id.
pub const CAR_HEADER: usize = 13;
pub const WHEEL_FIELDS: usize = 7;

/// Floats in `car_telemetry` before the wheels: throttle and brake as applied, the ABS, TCS
/// and ESC levels (0 off, 1 low, 2 high), whether each acted on the last substep (0 / 1),
/// idle and redline rpm, and the number of forward gears.
pub const TELEMETRY_HEADER: usize = 11;
/// Floats per wheel in `car_telemetry`: slip ratio, slip angle (rad), load (N), tread
/// surface and carcass temperature (°C), wear (0 new .. 1 worn), drive torque (N·m),
/// in-contact flag and surface id.
pub const TELEMETRY_WHEEL_FIELDS: usize = 9;

#[wasm_bindgen]
impl Physics {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Physics {
        Physics { sim: Simulation::new() }
    }

    #[wasm_bindgen(getter)]
    pub fn tick(&self) -> f64 {
        self.sim.tick() as f64
    }

    pub fn tick_rate() -> u32 {
        physics_core::TICK_RATE
    }

    pub fn add_ground(&mut self, half_extent: f32, surface: u8) {
        self.sim.add_ground(half_extent, Surface::from_id(surface));
    }

    #[allow(clippy::too_many_arguments)]
    pub fn add_box(&mut self, x: f32, y: f32, z: f32, hx: f32, hy: f32, hz: f32, yaw: f32, pitch: f32, surface: u8) {
        self.sim.add_box([x, y, z], [hx, hy, hz], yaw, pitch, Surface::from_id(surface));
    }

    pub fn add_trimesh(&mut self, vertices: &[f32], indices: &[u32], surface: u8) -> Result<(), JsError> {
        self.sim.add_trimesh(vertices, indices, Surface::from_id(surface)).map_err(|e| JsError::new(&e))
    }

    /// Loads (or replaces) terrain tile (tx, tz) as a heightfield: `heights` is `res` x `res`
    /// metres, row-major from the tile's -x, -z corner (the importer's tile `heights`; 65 x 65
    /// for full resolution, 17 x 17 for the coarse ring: every 4th sample).
    pub fn add_terrain_tile(
        &mut self,
        tx: i32,
        tz: i32,
        heights: &[f32],
        res: usize,
        coarse: bool,
        surface: u8,
    ) -> Result<(), JsError> {
        let lod = if coarse { Lod::Coarse } else { Lod::Full };
        self.sim
            .insert_terrain_tile(TileKey::new(tx, tz), lod, heights, res, Surface::from_id(surface))
            .map_err(|e| JsError::new(&e))
    }

    /// Adds a static mesh (roads, bridge decks, walls) to tile (tx, tz): `vertices` as
    /// x, y, z triples in world metres, `indices` as triangles. It stays until
    /// `remove_tile_meshes` for that tile.
    pub fn add_tile_mesh(
        &mut self,
        tx: i32,
        tz: i32,
        vertices: &[f32],
        indices: &[u32],
        surface: u8,
    ) -> Result<(), JsError> {
        self.sim
            .add_tile_mesh(TileKey::new(tx, tz), vertices, indices, Surface::from_id(surface))
            .map_err(|e| JsError::new(&e))
    }

    /// Gives terrain tile (tx, tz) a ground surface per cell: `cells` is `res` x `res`
    /// surface ids, row-major from the tile's -x, -z corner (the land cover). It outlives
    /// level-of-detail swaps; `remove_terrain_surfaces` drops it.
    pub fn set_terrain_surfaces(&mut self, tx: i32, tz: i32, res: usize, cells: &[u8]) -> Result<(), JsError> {
        self.sim.set_terrain_surfaces(TileKey::new(tx, tz), res, cells).map_err(|e| JsError::new(&e))
    }

    pub fn remove_terrain_surfaces(&mut self, tx: i32, tz: i32) -> bool {
        self.sim.remove_terrain_surfaces(TileKey::new(tx, tz))
    }

    pub fn remove_tile_meshes(&mut self, tx: i32, tz: i32) -> usize {
        self.sim.remove_tile_meshes(TileKey::new(tx, tz))
    }

    pub fn remove_terrain_tile(&mut self, tx: i32, tz: i32) -> bool {
        self.sim.remove_terrain_tile(TileKey::new(tx, tz))
    }

    /// The streaming plan for points `xz` (x0, z0, x1, z1, ...; the cars' positions):
    /// triples (op, tx, tz) in key order, op 0 = unload, 1 = load full, 2 = load coarse. The
    /// caller fetches the tiles and calls `add_terrain_tile` / `remove_terrain_tile`.
    pub fn terrain_plan(&self, xz: &[f32], near: i32, far: i32) -> Vec<i32> {
        let points: Vec<[f32; 2]> = xz.as_chunks::<2>().0.to_vec();
        let mut out = Vec::new();
        for (k, lod) in self.sim.terrain_plan(&TerrainRings { near, far }, &points) {
            let op = match lod {
                None => 0,
                Some(Lod::Full) => 1,
                Some(Lod::Coarse) => 2,
            };
            out.extend_from_slice(&[op, k.tx, k.tz]);
        }
        out
    }

    /// Height of the static ground under (x, z), or NaN where there is none.
    pub fn ground_height(&self, x: f32, z: f32) -> f32 {
        self.sim.ground_height(x, z).map_or(f32::NAN, |g| g.0)
    }

    /// The highest static surface at (x, z) no higher than `below`; NaN if there is none.
    pub fn ground_height_below(&self, x: f32, z: f32, below: f32) -> f32 {
        self.sim.ground_height_below(x, z, below).unwrap_or(f32::NAN)
    }

    /// How far (0 to 1) a ball gets from the first point to the second before static geometry
    /// stops it.
    #[allow(clippy::too_many_arguments)]
    pub fn clear_fraction(&self, x0: f32, y0: f32, z0: f32, x1: f32, y1: f32, z1: f32, radius: f32) -> f32 {
        self.sim.clear_fraction([x0, y0, z0], [x1, y1, z1], radius)
    }

    /// Spawns a car from its JSON spec; returns its id.
    pub fn spawn_car(&mut self, spec_json: &str, x: f32, y: f32, z: f32, yaw: f32) -> Result<u32, JsError> {
        let spec = CarSpec::from_json(spec_json).map_err(|e| JsError::new(&e))?;
        Ok(self.sim.spawn_car(spec, [x, y, z], yaw))
    }

    /// Sets the car moving at `speed` m/s along its heading, its wheels rolling with it.
    pub fn set_car_speed(&mut self, car: CarId, speed: f32) {
        self.sim.set_car_speed(car, speed);
    }

    /// An impulse on a car (N·s, world axes) at a world point: a pedestrian it knocked down
    /// pushing back.
    #[allow(clippy::too_many_arguments)]
    pub fn apply_car_impulse(&mut self, car: CarId, ix: f32, iy: f32, iz: f32, px: f32, py: f32, pz: f32) {
        self.sim.apply_car_impulse(car, [ix, iy, iz], [px, py, pz]);
    }

    /// Puts the car at (x, y, z) facing `yaw`, standing still.
    pub fn place_car(&mut self, car: CarId, x: f32, y: f32, z: f32, yaw: f32) {
        self.sim.place_car(car, [x, y, z], yaw);
    }

    pub fn remove_car(&mut self, car: CarId) {
        self.sim.remove_car(car);
    }

    pub fn set_input(&mut self, car: CarId, throttle: f32, brake: f32, steer: f32, handbrake: f32, shift: i8) {
        self.sim.set_input(car, DriverInput { throttle, brake, steer, handbrake, shift });
    }

    /// Same as `set_input`, from the 6-byte wire form used by replays and the network.
    pub fn set_input_wire(&mut self, car: CarId, bytes: &[u8]) -> Result<(), JsError> {
        let b: [u8; 6] = bytes.try_into().map_err(|_| JsError::new("input must be 6 bytes"))?;
        self.sim.set_input(car, DriverInput::from_wire(b));
        Ok(())
    }

    pub fn set_weather(&mut self, wetness: f32) {
        self.sim.weather.wetness = wetness;
    }

    /// Advances one tick (1/120 s).
    pub fn step(&mut self) {
        self.sim.step();
    }

    /// The car's state as flat floats (see CAR_HEADER / WHEEL_FIELDS).
    pub fn car_state(&self, car: CarId) -> Vec<f32> {
        let (Some(s), Some(v)) = (self.sim.chassis(car), self.sim.vehicle(car)) else {
            return Vec::new();
        };
        let mut out = Vec::with_capacity(CAR_HEADER + v.wheels.len() * WHEEL_FIELDS);
        let d = &v.drivetrain;
        out.extend_from_slice(&[
            s.position.x,
            s.position.y,
            s.position.z,
            s.rotation.x,
            s.rotation.y,
            s.rotation.z,
            s.rotation.w,
            s.linvel.x,
            s.linvel.y,
            s.linvel.z,
            d.speed,
            d.rpm,
            d.gear as f32,
        ]);
        for w in &v.wheels {
            out.extend_from_slice(&[
                w.steer_angle,
                w.spin_angle,
                w.compression,
                w.slip_ratio,
                w.slip_angle,
                w.in_contact as u8 as f32,
                w.surface as f32,
            ]);
        }
        out
    }

    /// The car's driving telemetry as flat floats (see TELEMETRY_HEADER /
    /// TELEMETRY_WHEEL_FIELDS), for the HUD; empty for an unknown car.
    pub fn car_telemetry(&self, car: CarId) -> Vec<f32> {
        let Some(v) = self.sim.vehicle(car) else {
            return Vec::new();
        };
        let mut out = Vec::with_capacity(TELEMETRY_HEADER + v.wheels.len() * TELEMETRY_WHEEL_FIELDS);
        let (d, a) = (&v.drivetrain, &v.assists);
        out.extend_from_slice(&[
            d.throttle,
            d.brake,
            a.levels.abs as u8 as f32,
            a.levels.tcs as u8 as f32,
            a.levels.esc as u8 as f32,
            a.active.abs as u8 as f32,
            a.active.tcs as u8 as f32,
            a.active.esc as u8 as f32,
            v.spec.engine.idle_rpm,
            v.spec.engine.redline_rpm,
            v.spec.gearbox.ratios.len() as f32,
        ]);
        for w in &v.wheels {
            out.extend_from_slice(&[
                w.slip_ratio,
                w.slip_angle,
                w.load,
                w.tyre.surface_temp,
                w.tyre.core_temp,
                w.tyre.wear,
                w.drive_torque,
                w.in_contact as u8 as f32,
                w.surface as f32,
            ]);
        }
        out
    }

    /// Sets the car's driver assists, each 0 (off), 1 (low) or 2 (high).
    pub fn set_assists(&mut self, car: CarId, abs: u32, tcs: u32, esc: u32) -> Result<(), JsError> {
        let level = |id| AssistLevel::from_id(id).ok_or_else(|| JsError::new("assist levels are 0, 1 or 2"));
        let levels = AssistLevels { abs: level(abs)?, tcs: level(tcs)?, esc: level(esc)? };
        let v = self.sim.vehicle_mut(car).ok_or_else(|| JsError::new("no such car"))?;
        v.assists.levels = levels;
        Ok(())
    }

    /// Hex hash of every car's state, for determinism checks.
    pub fn state_hash(&self) -> String {
        format!("{:016x}", self.sim.state_hash())
    }
}

impl Default for Physics {
    fn default() -> Self {
        Self::new()
    }
}

/// Runs the shared reference scenario and returns its hash (compare with the native build).
#[wasm_bindgen]
pub fn reference_scenario_hash() -> String {
    format!("{:016x}", physics_core::reference_scenario().0)
}

/// Runs the reference handling scenarios and returns their combined hash (compare with the
/// native build's `--example handling`).
#[wasm_bindgen]
pub fn handling_scenarios_hash() -> String {
    let results = physics_core::handling::run_all();
    format!("{:016x}", physics_core::handling::handling_hash(&results))
}

/// The sample car's JSON.
#[wasm_bindgen]
pub fn sample_car_json() -> String {
    physics_core::SAMPLE_CAR.to_string()
}
