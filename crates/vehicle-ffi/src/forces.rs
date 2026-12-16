//! Forces-only mode: the host engine owns the chassis rigid body. Each step it passes the
//! chassis pose and velocities. The model returns the net force and torque to apply over
//! that step; the host applies them to its own body and integrates.
//!
//! Wheel contacts are two-phase. `wheel_queries` says where each wheel's suspension cast
//! starts, which way it goes and how far. The host casts against its own scene and hands the
//! hits to `set_contacts`, then calls `step(dt)` with any fixed dt. The step runs internal
//! substeps of at most `MAX_SUBSTEP`. Between substeps it predicts the chassis with a simple
//! rigid-body integration and treats each contact as a plane (point + normal), so the
//! suspension sees the wheel move over the ground without new casts.
//!
//! Nothing here allocates after `new`.

use vehicle::{
    CarSpec, ChassisQuery, ChassisState, DriverInput, GroundHit, MAX_WHEELS, Quat, Surface, SuspensionRay, Vec3,
    Vehicle,
};

/// The vehicle model's stable step: 120 Hz ticks x 3 substeps, as in physics-core.
pub const MAX_SUBSTEP: f32 = 1.0 / 360.0;
/// Bound on substeps per call, so a huge dt can't stall the host.
pub const MAX_SUBSTEPS: u32 = 64;

/// What the host's cast for one wheel hit, in our frame.
#[derive(Clone, Copy, Debug, Default)]
pub struct Contact {
    pub hit: bool,
    pub position: Vec3,
    pub normal: Vec3,
    /// From the query's start along its direction, m.
    pub distance: f32,
    pub surface: u8,
    /// Velocity of the body that was hit, at the hit point (zero for static ground).
    pub velocity: Vec3,
}

/// Net force and torque (about the centre of mass) to apply over the step.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct StepResult {
    pub force: Vec3,
    pub torque: Vec3,
    /// Where `force` applies: the centre of mass at the start of the step.
    pub point: Vec3,
    pub substeps: u32,
}

pub struct ForcesOnly {
    pub vehicle: Vehicle,
    pub input: DriverInput,
    /// Gravity used for the prediction between substeps (the host applies its own).
    pub gravity: Vec3,
    pub mass: f32,
    /// Principal moments of inertia in the car frame (box of the chassis, as physics-core uses).
    pub inertia: Vec3,
    contacts: Vec<Contact>,
    rays: Vec<SuspensionRay>,
    /// Each wheel's compression rate (m/s) over the last substep of the previous step.
    rates: [f32; MAX_WHEELS],
    /// Whether `rates` holds a previous step's values.
    has_rates: bool,
}

impl ForcesOnly {
    pub fn new(spec: CarSpec) -> Self {
        let half = spec.chassis.half_extents;
        let (x, y, z) = (2.0 * half[0], 2.0 * half[1], 2.0 * half[2]);
        let m = spec.mass;
        let inertia = Vec3::new(m * (y * y + z * z) / 12.0, m * (x * x + z * z) / 12.0, m * (x * x + y * y) / 12.0);
        let n = spec.wheels.len();
        Self {
            vehicle: Vehicle::new(spec),
            input: DriverInput::default(),
            gravity: Vec3::new(0.0, -9.81, 0.0),
            mass: m,
            inertia,
            contacts: vec![Contact::default(); n],
            rays: vec![SuspensionRay::default(); n],
            rates: [0.0; MAX_WHEELS],
            has_rates: false,
        }
    }

    /// Teleport or respawn at `pose`: the model forgets its motion (wheel spin, compression,
    /// slip, steering, gearbox timers; back in 1st) and the host's previous contacts. Input
    /// goes to neutral until the next `set_input`. Gravity and weather are kept.
    pub fn reset(&mut self, pose: &ChassisState) {
        self.vehicle.reset();
        self.input = DriverInput::default();
        self.contacts.fill(Contact::default());
        self.rays.fill(SuspensionRay::default());
        self.rates = [0.0; MAX_WHEELS];
        self.has_rates = false;
        for (w, ws) in self.vehicle.wheels.iter_mut().zip(&self.vehicle.spec.wheels) {
            let local = Vec3::new(ws.position[0], ws.position[1], ws.position[2]);
            w.center = pose.position + pose.rotation.rotate(local);
        }
    }

    pub fn wheel_count(&self) -> usize {
        self.rays.len()
    }

    /// Phase one: each wheel's cast for this chassis pose.
    pub fn wheel_queries(&mut self, chassis: &ChassisState) -> &[SuspensionRay] {
        for i in 0..self.rays.len() {
            self.rays[i] = self.vehicle.suspension_ray(i, chassis);
        }
        &self.rays
    }

    /// Phase two: the host's hits, in wheel order. Wheels past the slice have no contact.
    pub fn set_contacts(&mut self, contacts: &[Contact]) {
        for (i, slot) in self.contacts.iter_mut().enumerate() {
            *slot = contacts.get(i).copied().unwrap_or_default();
        }
    }

    /// Advances the model by `dt` from `chassis` and returns the mean force and torque.
    pub fn step(&mut self, chassis: &ChassisState, dt: f32) -> StepResult {
        let n = if dt > 0.0 { libm::ceilf(dt / MAX_SUBSTEP).clamp(1.0, MAX_SUBSTEPS as f32) as u32 } else { 0 };
        let mut result = StepResult { point: chassis.position, substeps: n, ..Default::default() };
        if n == 0 {
            return result;
        }
        let h = dt / n as f32;
        let mut state = *chassis;
        let query = PlaneContacts { contacts: &self.contacts };
        // The host's integrator doesn't land exactly where our prediction did. The suspension
        // damper differentiates compression over a substep, so a millimetre of mismatch would
        // read as a velocity spike: re-base each wheel's previous compression on the host's
        // pose, keeping the rate it had.
        if self.has_rates {
            for i in 0..self.rays.len() {
                let ray = self.vehicle.suspension_ray(i, &state);
                let rest = self.vehicle.spec.wheels[i].suspension.rest_length;
                if let Some(hit) = query.cast_wheel(i, ray.origin, ray.dir, ray.length) {
                    let compression = (ray.length - hit.distance).clamp(0.0, rest * 2.0);
                    self.vehicle.wheels[i].compression = compression - self.rates[i] * h;
                }
            }
        }
        let mut before = [0.0f32; MAX_WHEELS];
        for _ in 0..n {
            for (b, w) in before.iter_mut().zip(&self.vehicle.wheels) {
                *b = w.compression;
            }
            let mut force = Vec3::ZERO;
            let mut torque = Vec3::ZERO;
            for f in self.vehicle.step(h, &self.input, &state, &query) {
                force += f.force;
                torque += (f.point - state.position).cross(f.force);
            }
            result.force += force * h;
            result.torque += torque * h;
            integrate(&mut state, force, torque, self.mass, self.inertia, self.gravity, h);
        }
        for (i, w) in self.vehicle.wheels.iter().enumerate() {
            self.rates[i] = (w.compression - before[i]) / h;
        }
        self.has_rates = true;
        result.force = result.force * (1.0 / dt);
        result.torque = result.torque * (1.0 / dt);
        result
    }
}

/// The host's contacts as planes: wheel i's cast meets the plane through its hit point.
struct PlaneContacts<'a> {
    contacts: &'a [Contact],
}

impl ChassisQuery for PlaneContacts<'_> {
    fn cast_suspension(&self, _: Vec3, _: Vec3, _: f32) -> Option<GroundHit> {
        None
    }

    fn cast_wheel(&self, wheel: usize, origin: Vec3, dir: Vec3, max_distance: f32) -> Option<GroundHit> {
        let c = self.contacts.get(wheel).filter(|c| c.hit)?;
        let facing = dir.dot(c.normal);
        if facing > -1e-4 {
            return None;
        }
        let distance = ((c.position - origin).dot(c.normal) / facing).max(0.0);
        (distance <= max_distance).then_some(GroundHit {
            distance,
            normal: c.normal,
            surface: Surface::from_id(c.surface),
            ground_velocity: c.velocity,
        })
    }
}

fn conjugate(q: Quat) -> Quat {
    Quat { x: -q.x, y: -q.y, z: -q.z, w: q.w }
}

/// Semi-implicit Euler (the prediction between substeps, and the reference host): velocities from forces (and
/// gravity), then pose from velocities. Angular motion in the car frame with its principal
/// inertia, gyroscopic term included.
pub fn integrate(s: &mut ChassisState, force: Vec3, torque: Vec3, mass: f32, inertia: Vec3, gravity: Vec3, h: f32) {
    s.linvel += (force * (1.0 / mass) + gravity) * h;
    let inv = conjugate(s.rotation);
    let w = inv.rotate(s.angvel);
    let t = inv.rotate(torque);
    let iw = Vec3::new(inertia.x * w.x, inertia.y * w.y, inertia.z * w.z);
    let net = t - w.cross(iw);
    let wb = w + Vec3::new(net.x / inertia.x, net.y / inertia.y, net.z / inertia.z) * h;
    s.angvel = s.rotation.rotate(wb);
    s.position += s.linvel * h;
    let (q, w) = (s.rotation, s.angvel);
    // dq/dt = 0.5 * (w, 0) * q
    let dq = Quat {
        x: 0.5 * (w.x * q.w + w.y * q.z - w.z * q.y),
        y: 0.5 * (w.y * q.w + w.z * q.x - w.x * q.z),
        z: 0.5 * (w.z * q.w + w.x * q.y - w.y * q.x),
        w: 0.5 * (-w.x * q.x - w.y * q.y - w.z * q.z),
    };
    let r = Quat { x: q.x + dq.x * h, y: q.y + dq.y * h, z: q.z + dq.z * h, w: q.w + dq.w * h };
    let len = (r.x * r.x + r.y * r.y + r.z * r.z + r.w * r.w).sqrt();
    s.rotation = Quat { x: r.x / len, y: r.y / len, z: r.z / len, w: r.w / len };
}
