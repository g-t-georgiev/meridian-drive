//! The reference scenario: a host that owns the chassis body (simple rigid-body integration
//! on a flat plane at y = 0) drives the sample car for 5 s at 60 Hz through the forces-only
//! API, and hashes every tick's state. `tests/smoke.c` runs the same host in C through the
//! C ABI; CI checks both print the same hash.

use crate::forces::{Contact, ForcesOnly, integrate};
use vehicle::{CarSpec, ChassisState, DriverInput, Quat, Vec3};

/// The sample car shipped with the vehicle crate.
pub const SAMPLE_CAR: &str = include_str!("../../vehicle/cars/sample-coupe.json");
pub const TICKS: u32 = 300;
pub const DT: f32 = 1.0 / 60.0;

/// The driver's input at tick `t`: (throttle, brake, steer).
pub fn script(t: u32) -> (f32, f32, f32) {
    let s = t as f32 * DT;
    let throttle = if s < 3.5 { 1.0 } else { 0.0 };
    let brake = if s >= 3.5 { 0.8 } else { 0.0 };
    let steer = if (1.5..3.0).contains(&s) { 0.35 } else { 0.0 };
    (throttle, brake, steer)
}

/// The car's start: 0.6 m up, at rest.
pub fn start() -> ChassisState {
    ChassisState { position: Vec3::new(0.0, 0.6, 0.0), ..Default::default() }
}

/// A cast against the plane y = 0 (hit distance, or none).
pub fn ground_cast(start: Vec3, dir: Vec3, length: f32) -> Option<f32> {
    if dir.y >= 0.0 {
        return None;
    }
    let t = (start.y / -dir.y).max(0.0);
    (t <= length).then_some(t)
}

/// FNV-1a, 64-bit, over f32 bit patterns.
#[derive(Clone, Copy)]
pub struct Hash(pub u64);

impl Hash {
    pub fn new() -> Self {
        Hash(0xcbf29ce484222325)
    }
    pub fn f32(&mut self, v: f32) {
        for b in v.to_bits().to_le_bytes() {
            self.0 = (self.0 ^ b as u64).wrapping_mul(0x100000001b3);
        }
    }
    pub fn state(&mut self, s: &ChassisState) {
        let q = s.rotation;
        for v in [s.position, s.linvel, s.angvel] {
            self.f32(v.x);
            self.f32(v.y);
            self.f32(v.z);
        }
        for v in [q.x, q.y, q.z, q.w] {
            self.f32(v);
        }
    }
}

impl Default for Hash {
    fn default() -> Self {
        Self::new()
    }
}

/// Runs the scenario on the Rust API. Returns the hash and the final state.
pub fn native_reference() -> (u64, ChassisState) {
    let mut car = ForcesOnly::new(CarSpec::from_json(SAMPLE_CAR).expect("sample car"));
    let (mass, inertia, gravity) = (car.mass, car.inertia, car.gravity);
    let mut s = start();
    let mut hash = Hash::new();
    let mut contacts = [Contact::default(); 8];
    for t in 0..TICKS {
        let (throttle, brake, steer) = script(t);
        car.input = DriverInput { throttle, brake, steer, handbrake: 0.0, shift: 0 }.quantized();
        let rays = car.wheel_queries(&s);
        let n = rays.len();
        for (c, r) in contacts.iter_mut().zip(rays) {
            *c = match ground_cast(r.origin, r.dir, r.length) {
                Some(d) => Contact {
                    hit: true,
                    position: r.origin + r.dir * d,
                    normal: Vec3::Y,
                    distance: d,
                    surface: 0,
                    velocity: Vec3::ZERO,
                },
                None => Contact::default(),
            };
        }
        car.set_contacts(&contacts[..n]);
        let r = car.step(&s, DT);
        integrate(&mut s, r.force, r.torque, mass, inertia, gravity, DT);
        hash.state(&s);
    }
    let d = &car.vehicle.drivetrain;
    hash.f32(d.rpm);
    hash.f32(d.gear as f32);
    (hash.0, s)
}

/// Rotation helper for hosts: q * v.
pub fn rotate(q: Quat, v: Vec3) -> Vec3 {
    q.rotate(v)
}
