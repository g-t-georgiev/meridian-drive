//! JavaScript bindings. The game and the Node server load the same `.wasm`.

use physics_core::{CarId, Simulation};
use vehicle::{CarSpec, DriverInput, Surface};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct Physics {
    sim: Simulation,
}

/// Floats per car in `car_state`: position (3), rotation quaternion (4), linear velocity (3),
/// speed, rpm, gear, then per wheel: steer angle, spin angle, compression, slip ratio,
/// slip angle, in-contact flag, surface id.
pub const CAR_HEADER: usize = 13;
pub const WHEEL_FIELDS: usize = 7;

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

    /// Spawns a car from its JSON spec; returns its id.
    pub fn spawn_car(&mut self, spec_json: &str, x: f32, y: f32, z: f32, yaw: f32) -> Result<u32, JsError> {
        let spec = CarSpec::from_json(spec_json).map_err(|e| JsError::new(&e))?;
        Ok(self.sim.spawn_car(spec, [x, y, z], yaw))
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

/// The sample car's JSON.
#[wasm_bindgen]
pub fn sample_car_json() -> String {
    physics_core::SAMPLE_CAR.to_string()
}
