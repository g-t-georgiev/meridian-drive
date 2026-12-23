//! The Meridian Drive vehicle model.
//!
//! Engine-agnostic: it knows nothing about Rapier. Each substep the physics layer hands it
//! the chassis state and a [`ChassisQuery`] for suspension ray casts, and gets back forces
//! to apply at world points. Players, AI racers, traffic and replays all drive it through
//! [`DriverInput`], so every car in the world behaves by the same rules.
//!
//! Frames: world is Y up. Car local is Y up, +Z forward, +X left (glTF); the chassis
//! position passed in is the centre of mass.

pub mod assists;
pub mod differential;
pub mod input;
pub mod math;
pub mod spec;
pub mod surface;
pub mod tyre;

pub use assists::{AssistActivity, AssistLevel, AssistLevels, AssistOutput, Assists};
pub use differential::{DiffKind, DifferentialSpec, Driveline};
pub use input::DriverInput;
pub use math::{Quat, Vec3};
pub use spec::{CAR_SCHEMA_VERSION, CarSpec, MAX_WHEEL_NAME, MAX_WHEELS};
pub use surface::{Surface, Weather};
pub use tyre::{TyreState, TyreThermal, TyreWear};

use spec::MagicFormula;

/// Rigid-body state of the chassis, in world space.
#[derive(Clone, Copy, Debug, Default)]
pub struct ChassisState {
    /// Centre of mass.
    pub position: Vec3,
    pub rotation: Quat,
    pub linvel: Vec3,
    pub angvel: Vec3,
}

/// What a suspension ray hit.
#[derive(Clone, Copy, Debug)]
pub struct GroundHit {
    pub distance: f32,
    pub normal: Vec3,
    pub surface: Surface,
    /// Velocity of the ground at the hit point (moving platforms, other cars). Zero for the world.
    pub ground_velocity: Vec3,
}

/// The physics engine's side of the contract: cast a ray for a wheel's suspension,
/// ignoring the car's own body.
pub trait ChassisQuery {
    fn cast_suspension(&self, origin: Vec3, dir: Vec3, max_distance: f32) -> Option<GroundHit>;

    /// The cast for wheel `wheel` (in spec order). Hosts that resolve contacts per wheel
    /// (see the FFI's two-phase contacts) override this; the default casts a ray.
    fn cast_wheel(&self, wheel: usize, origin: Vec3, dir: Vec3, max_distance: f32) -> Option<GroundHit> {
        let _ = wheel;
        self.cast_suspension(origin, dir, max_distance)
    }
}

/// A wheel's suspension cast: from the top of its travel, along the chassis' down axis.
#[derive(Clone, Copy, Debug, Default)]
pub struct SuspensionRay {
    pub origin: Vec3,
    pub dir: Vec3,
    /// Suspension rest length + wheel radius.
    pub length: f32,
    pub radius: f32,
}

/// A force to apply to the chassis at a world-space point.
#[derive(Clone, Copy, Debug, Default)]
pub struct AppliedForce {
    pub force: Vec3,
    pub point: Vec3,
}

/// Per-wheel state, also what the renderer, audio and HUD read.
#[derive(Clone, Copy, Debug, Default)]
pub struct WheelState {
    pub in_contact: bool,
    /// m, 0 = fully extended
    pub compression: f32,
    /// rad, positive = left
    pub steer_angle: f32,
    /// rad/s
    pub spin_rate: f32,
    /// rad, wrapped, for drawing
    pub spin_angle: f32,
    pub slip_ratio: f32,
    /// rad
    pub slip_angle: f32,
    /// N
    pub load: f32,
    /// Drive torque the differential sent to this wheel on the last substep, N·m.
    pub drive_torque: f32,
    /// Longitudinal tyre force on the last substep, N (positive pushes the car forward).
    pub long_force: f32,
    /// Tyre temperatures and wear (zero when the spec has no thermal or wear model).
    pub tyre: TyreState,
    pub surface: u8,
    /// World-space wheel centre.
    pub center: Vec3,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct DrivetrainState {
    pub rpm: f32,
    /// -1 reverse, 0 neutral, 1.. forward
    pub gear: i8,
    /// m/s along the car's forward axis
    pub speed: f32,
    /// Pedals as applied this step (after quantising, swapped in reverse; the throttle after
    /// the traction-control cut).
    pub throttle: f32,
    pub brake: f32,
    shift_timer: f32,
    reverse_timer: f32,
    last_shift: i8,
}

/// Low-speed floor for slip denominators: keeps the explicit integration stable at 360 Hz.
const SLIP_SPEED_FLOOR: f32 = 3.0;
/// Auto-hold (see `update_hold`): it comes on below the first speed and lets go above the
/// second (something pushes the car), m/s.
const HOLD_SPEED: f32 = 0.5;
const HOLD_RELEASE_SPEED: f32 = 1.0;
/// A pedal pressed less than this isn't pressed.
const HOLD_PEDAL: f32 = 0.02;
/// Seconds it takes to come on fully, and its share of the brakes' torque.
const HOLD_TIME: f32 = 0.4;
const HOLD_BRAKE: f32 = 0.3;
/// Static grip of a held tyre: how much of its load it holds with per metre the contact patch
/// has moved, 1/m (a car on a 10 % slope settles 8 mm down it).
const HOLD_STIFFNESS: f32 = 12.0;
/// Wheel-spin sub-iterations per substep (see `step`).
const WHEEL_ITERATIONS: u32 = 8;
const TAU: f32 = core::f32::consts::TAU;

pub struct Vehicle {
    pub spec: CarSpec,
    pub wheels: Vec<WheelState>,
    pub drivetrain: DrivetrainState,
    pub weather: Weather,
    /// ABS, TCS and ESC; levels start from the spec's `assists` and can change at runtime.
    pub assists: Assists,
    forces: Vec<AppliedForce>,
    /// Mean radius of the driven wheels, for road-speed rpm.
    road_radius: f32,
    /// Indices of the driven wheels (kept so a step allocates nothing).
    driven: Vec<usize>,
    driveline: Driveline,
    /// Load at which the tyre's friction coefficient is `tyre.mu` (load sensitivity).
    nominal_load: f32,
    /// Auto-hold, 0 (off) .. 1 (standing on the brakes).
    hold: f32,
    /// Per wheel, how far its contact patch has moved since it was held (forward, side), metres.
    held: [[f32; 2]; MAX_WHEELS],
}

impl Vehicle {
    pub fn new(spec: CarSpec) -> Self {
        let wheels = vec![Self::fresh_wheel(&spec); spec.wheels.len()];
        let nominal_load =
            spec.tyre.nominal_load.unwrap_or(spec.mass * 9.81 / spec.wheels.len().max(1) as f32).max(1.0);
        let driven: Vec<f32> = spec.wheels.iter().filter(|w| w.drive).map(|w| w.radius).collect();
        let road_radius = driven.iter().sum::<f32>() / driven.len().max(1) as f32;
        let driven = (0..spec.wheels.len()).filter(|&i| spec.wheels[i].drive).collect();
        // Per wheel a tyre force and possibly an anti-roll force, plus aero.
        let forces = Vec::with_capacity(spec.wheels.len() * 2 + 1);
        let spec_assists = spec.assists;
        let driveline = Driveline::new(&spec);
        Self {
            road_radius,
            driven,
            driveline,
            nominal_load,
            spec,
            wheels,
            drivetrain: DrivetrainState { gear: 1, rpm: 0.0, ..Default::default() },
            weather: Weather::default(),
            assists: Assists::new(spec_assists),
            forces,
            hold: 0.0,
            held: [[0.0; 2]; MAX_WHEELS],
        }
    }

    fn fresh_wheel(spec: &CarSpec) -> WheelState {
        let mut w = WheelState::default();
        if let Some(th) = &spec.tyre.thermal {
            w.tyre.surface_temp = th.ambient;
            w.tyre.core_temp = th.ambient;
        }
        w
    }

    /// Back to the state `new` gives: wheels at rest (no spin, compression, slip or steer),
    /// gearbox in 1st with no shift pending. Weather, tyre temperatures and wear are kept
    /// (they are the same tyres); see `fit_new_tyres`. For a teleport or respawn.
    pub fn reset(&mut self) {
        for w in &mut self.wheels {
            *w = WheelState { tyre: w.tyre, ..WheelState::default() };
        }
        self.drivetrain = DrivetrainState { gear: 1, rpm: 0.0, ..Default::default() };
        self.forces.clear();
        self.assists.reset();
        self.hold = 0.0;
        self.held = [[0.0; 2]; MAX_WHEELS];
    }

    /// New tyres at ambient temperature (a pit stop).
    pub fn fit_new_tyres(&mut self) {
        let fresh = Self::fresh_wheel(&self.spec).tyre;
        for w in &mut self.wheels {
            w.tyre = fresh;
        }
    }

    /// Where wheel `i`'s suspension cast starts and goes, for this chassis pose.
    pub fn suspension_ray(&self, i: usize, chassis: &ChassisState) -> SuspensionRay {
        let ws = &self.spec.wheels[i];
        let rot = chassis.rotation;
        let up = rot.rotate(Vec3::Y);
        let local = Vec3::new(ws.position[0], ws.position[1], ws.position[2]);
        SuspensionRay {
            origin: chassis.position + rot.rotate(local + Vec3::Y * ws.suspension.rest_length),
            dir: -up,
            length: ws.suspension.rest_length + ws.radius,
            radius: ws.radius,
        }
    }

    /// Advances the model by `dt` and returns the forces to apply to the chassis.
    pub fn step(
        &mut self,
        dt: f32,
        input: &DriverInput,
        chassis: &ChassisState,
        query: &dyn ChassisQuery,
    ) -> &[AppliedForce] {
        let input = input.quantized();
        self.forces.clear();
        let rot = chassis.rotation;
        let up = rot.rotate(Vec3::Y);
        let forward = rot.rotate(Vec3::Z);
        let speed = chassis.linvel.dot(forward);
        self.drivetrain.speed = speed;

        // Arcade convention: in reverse the brake pedal drives and the throttle brakes.
        let reversing = self.drivetrain.gear < 0;
        let (throttle, brake) = if reversing { (input.brake, input.throttle) } else { (input.throttle, input.brake) };
        self.update_gearbox(dt, &input, speed);
        self.update_hold(dt, &input, chassis);
        let assist =
            self.assists.update(dt, (throttle, brake), &self.spec, &self.wheels, chassis, self.drivetrain.gear);
        let throttle = assist.throttle;
        self.drivetrain.throttle = throttle;
        self.drivetrain.brake = brake;
        let input_torque = self.engine_torque(throttle, dt);
        let mut drive = [0.0f32; MAX_WHEELS];
        {
            let (mut spin, mut inertia, mut reaction) =
                ([0.0f32; MAX_WHEELS], [1.0f32; MAX_WHEELS], [0.0f32; MAX_WHEELS]);
            for (i, (w, ws)) in self.wheels.iter().zip(&self.spec.wheels).enumerate() {
                spin[i] = w.spin_rate;
                inertia[i] = ws.inertia;
                reaction[i] = w.long_force * ws.radius;
            }
            self.driveline.split(&self.spec.differentials, input_torque, (&spin, &inertia, &reaction), dt, &mut drive);
        }

        // Steering, rate-limited.
        let max_steer = self.spec.steering.max_angle_deg.to_radians();
        let target = input.steer.clamp(-1.0, 1.0) * max_steer;
        let rate = self.spec.steering.rate_deg_s.to_radians() * dt;

        let air = if self.weather.air_density > 0.0 { self.weather.air_density } else { 1.225 };
        let n = self.spec.wheels.len();
        let mut compressions = [0.0f32; MAX_WHEELS];

        for i in 0..n {
            let ws = &self.spec.wheels[i];
            let state = &mut self.wheels[i];
            let hold_t = self.hold * HOLD_BRAKE * self.spec.brakes.max_torque * ws.brake_share;
            if ws.steer {
                state.steer_angle += (target - state.steer_angle).clamp(-rate, rate);
            }

            let local = Vec3::new(ws.position[0], ws.position[1], ws.position[2]);
            let mount = chassis.position + rot.rotate(local + Vec3::Y * ws.suspension.rest_length);
            let reach = ws.suspension.rest_length + ws.radius;
            let hit = query.cast_wheel(i, mount, -up, reach);

            let prev_compression = state.compression;
            let Some(hit) = hit else {
                state.in_contact = false;
                state.compression = 0.0;
                state.load = 0.0;
                state.long_force = 0.0;
                self.held[i] = [0.0; 2];
                state.center = mount - up * ws.suspension.rest_length;
                if let Some(th) = &self.spec.tyre.thermal {
                    th.step(&mut state.tyre, 0.0, 0.0, state.spin_rate * ws.radius, dt);
                }
                // Free wheel: drive and brakes act on spin only.
                let brake_t = brake * self.spec.brakes.max_torque * ws.brake_share * assist.brake_scale[i]
                    + assist.extra_brake[i]
                    + if ws.handbrake { input.handbrake * self.spec.brakes.handbrake_torque } else { 0.0 }
                    + hold_t;
                let drive_t = drive[i];
                state.drive_torque = drive_t;
                state.spin_rate += drive_t / ws.inertia * dt;
                apply_brake(&mut state.spin_rate, brake_t / ws.inertia * dt);
                state.spin_angle = wrap(state.spin_angle + state.spin_rate * dt);
                continue;
            };

            let compression = (reach - hit.distance).clamp(0.0, ws.suspension.rest_length * 2.0);
            compressions[i] = compression;
            let contact = mount - up * hit.distance;
            state.in_contact = true;
            state.compression = compression;
            state.surface = hit.surface as u8;
            state.center = contact + up * ws.radius;

            let spring = ws.suspension.stiffness * compression;
            let damper = ws.suspension.damping * (compression - prev_compression) / dt;
            let load = (spring + damper).max(0.0);
            state.load = load;

            // Tyre frame on the contact plane.
            let steer_rot = Quat::from_axis_angle(Vec3::Y, state.steer_angle);
            let heading = rot.rotate(steer_rot.rotate(Vec3::Z));
            let n_ = hit.normal;
            let fwd = (heading - n_ * heading.dot(n_)).normalize_or(forward);
            let side = n_.cross(fwd);

            let r = contact - chassis.position;
            let v = chassis.linvel + chassis.angvel.cross(r) - hit.ground_velocity;
            let v_long = v.dot(fwd);
            let v_lat = v.dot(side);

            let sp = hit.surface.params();
            let mut mu = self.spec.tyre.mu * sp.grip * (1.0 - sp.wet_loss * self.weather.wetness.clamp(0.0, 1.0));
            let tyre = &self.spec.tyre;
            if tyre.load_sensitivity != 0.0 {
                mu *= tyre::load_factor(load, self.nominal_load, tyre.load_sensitivity);
            }
            if let Some(th) = &tyre.thermal {
                mu *= th.grip(&state.tyre);
            }
            if let Some(w) = &tyre.wear {
                mu *= w.grip(&state.tyre);
            }
            let denom = v_long.abs().max(SLIP_SPEED_FLOOR);
            let slip_angle = libm::atanf(v_lat / denom);
            state.slip_angle = slip_angle;

            let peak = mu * load;
            let fy_raw = -peak * magic(&self.spec.tyre.lateral, slip_angle, sp.stiffness);
            let drive_t = drive[i];
            state.drive_torque = drive_t;
            let brake_t = brake * self.spec.brakes.max_torque * ws.brake_share * assist.brake_scale[i]
                + assist.extra_brake[i]
                + if ws.handbrake { input.handbrake * self.spec.brakes.handbrake_torque } else { 0.0 }
                + hold_t;

            // Wheel spin against the longitudinal tyre force. The tyre is far stiffer than
            // the wheel's inertia, so this runs in WHEEL_ITERATIONS smaller steps and the
            // chassis gets the average force.
            let h = dt / WHEEL_ITERATIONS as f32;
            let mut fx_sum = 0.0;
            let mut slip_ratio = 0.0;
            for _ in 0..WHEEL_ITERATIONS {
                slip_ratio = (state.spin_rate * ws.radius - v_long) / denom;
                let fx_long = peak * magic(&self.spec.tyre.longitudinal, slip_ratio, sp.stiffness);
                // Friction circle: the tyre can't give full grip both ways at once.
                let total = (fx_long * fx_long + fy_raw * fy_raw).sqrt();
                let fx = if total > peak && total > 0.0 { fx_long * peak / total } else { fx_long };
                state.spin_rate += (drive_t - fx * ws.radius) / ws.inertia * h;
                apply_brake(&mut state.spin_rate, brake_t / ws.inertia * h);
                fx_sum += fx;
            }
            let fx = fx_sum / WHEEL_ITERATIONS as f32;
            state.long_force = fx;
            state.slip_ratio = slip_ratio;
            let total = (fx * fx + fy_raw * fy_raw).sqrt();
            let fy = if total > peak && total > 0.0 { fy_raw * peak / total } else { fy_raw };
            state.spin_angle = wrap(state.spin_angle + state.spin_rate * dt);
            // Held: the tyre also grips the spot it stands on, up to the same limit. Slip alone
            // gives no force at rest, so on any slope the car would creep.
            let (fx, fy) = if self.hold >= 1.0 && state.spin_rate == 0.0 {
                let moved = &mut self.held[i];
                *moved = [moved[0] + v_long * dt, moved[1] + v_lat * dt];
                let k = HOLD_STIFFNESS * load;
                let (hx, hy) = (fx - k * moved[0], fy - k * moved[1]);
                let total = (hx * hx + hy * hy).sqrt();
                if total > peak {
                    // It slides: the spot it grips comes along.
                    let s = peak / total;
                    *moved = [moved[0] * s, moved[1] * s];
                    (hx * s, hy * s)
                } else {
                    (hx, hy)
                }
            } else {
                self.held[i] = [0.0; 2];
                (fx, fy)
            };
            // Heat and wear from the power the contact patch dissipates sliding.
            if tyre.thermal.is_some() || tyre.wear.is_some() {
                let slide = (fx * (state.spin_rate * ws.radius - v_long)).abs() + (fy * v_lat).abs();
                if let Some(th) = &tyre.thermal {
                    th.step(&mut state.tyre, slide, load, v_long, dt);
                }
                if let Some(w) = &tyre.wear {
                    w.step(&mut state.tyre, slide, dt);
                }
            }
            // Rolling resistance, faded in so a parked car doesn't jitter.
            let roll = -sp.rolling * load * (v_long / 0.5).clamp(-1.0, 1.0);

            let suspension_force = up * load;
            let tyre_force = fwd * (fx + roll) + side * fy;
            self.forces.push(AppliedForce { force: suspension_force + tyre_force, point: contact });
        }

        // Anti-roll bars: pair wheels on each axle as (left, right) by their x sign.
        for axle in 0..2u8 {
            let k = self.spec.anti_roll[axle as usize];
            if k == 0.0 {
                continue;
            }
            let mut left = None;
            let mut right = None;
            for (i, ws) in self.spec.wheels.iter().enumerate() {
                if ws.axle == axle {
                    if ws.position[0] >= 0.0 { left = Some(i) } else { right = Some(i) }
                }
            }
            if let (Some(l), Some(rr)) = (left, right) {
                let f = (compressions[l] - compressions[rr]) * k;
                for (i, sign) in [(l, 1.0f32), (rr, -1.0)] {
                    if self.wheels[i].in_contact {
                        let p = self.wheels[i].center - up * self.spec.wheels[i].radius;
                        self.forces.push(AppliedForce { force: up * (f * sign), point: p });
                    }
                }
            }
        }

        // Aero at the centre of mass.
        let v = chassis.linvel;
        let speed_abs = v.length();
        let aero = &self.spec.aero;
        let drag = v * (-0.5 * air * aero.drag_area * speed_abs);
        let downforce = up * (-0.5 * air * aero.downforce_area * speed * speed);
        self.forces.push(AppliedForce { force: drag + downforce, point: chassis.position });

        &self.forces
    }

    fn total_ratio(&self) -> f32 {
        let g = &self.spec.gearbox;
        match self.drivetrain.gear {
            0 => 0.0,
            x if x < 0 => -g.reverse * g.final_drive,
            x => g.ratios[(x as usize - 1).min(g.ratios.len() - 1)] * g.final_drive,
        }
    }

    /// Engine speed from the driven wheels, and the torque into the differentials.
    fn engine_torque(&mut self, throttle: f32, dt: f32) -> f32 {
        let ratio = self.total_ratio();
        let e = &self.spec.engine;
        let driven = &self.driven;
        let avg_spin = driven.iter().map(|&i| self.wheels[i].spin_rate).sum::<f32>() / driven.len() as f32;
        let rpm = (avg_spin * ratio).abs() * 60.0 / TAU;
        self.drivetrain.rpm = rpm.max(e.idle_rpm);
        let _ = dt;
        if ratio == 0.0 || self.drivetrain.shift_timer > 0.0 {
            return 0.0;
        }
        let drive = if self.drivetrain.rpm >= e.redline_rpm {
            0.0
        } else {
            throttle * curve(&e.torque_curve, self.drivetrain.rpm)
        };
        // Engine braking grows with rpm above idle and always opposes the engine's rotation.
        let above_idle = ((self.drivetrain.rpm - e.idle_rpm) / (e.redline_rpm - e.idle_rpm)).clamp(0.0, 1.0);
        let engine_spin = avg_spin * ratio;
        let braking = (1.0 - throttle) * e.engine_brake * above_idle * if engine_spin > 0.0 { 1.0 } else { -1.0 };
        let engine = drive - braking;
        engine * ratio * self.spec.gearbox.efficiency
    }

    /// Auto-hold: a car with an automatic gearbox that has all but stopped, with neither pedal
    /// pressed, stands on its brakes until one is. Otherwise it would roll off down slopes too
    /// slight to see.
    fn update_hold(&mut self, dt: f32, input: &DriverInput, chassis: &ChassisState) {
        let limit = if self.hold > 0.0 { HOLD_RELEASE_SPEED } else { HOLD_SPEED };
        let pedals = input.throttle > HOLD_PEDAL || input.brake > HOLD_PEDAL;
        self.hold = if !self.spec.gearbox.automatic || pedals || chassis.linvel.length() > limit {
            0.0
        } else {
            (self.hold + dt / HOLD_TIME).min(1.0)
        };
    }

    fn update_gearbox(&mut self, dt: f32, input: &DriverInput, speed: f32) {
        let g = &self.spec.gearbox;
        let top = g.ratios.len() as i8;
        let d = &mut self.drivetrain;
        d.shift_timer = (d.shift_timer - dt).max(0.0);
        if !g.automatic {
            if input.shift != 0 && d.last_shift == 0 && d.shift_timer == 0.0 {
                d.gear = (d.gear + input.shift).clamp(-1, top);
                d.shift_timer = g.shift_time;
            }
            d.last_shift = input.shift;
            return;
        }
        // Automatic: reverse after holding the brake at a standstill, forward again on throttle.
        let stopped = speed.abs() < 1.0;
        if d.gear >= 1 && stopped && input.brake > 0.1 && input.throttle < 0.05 {
            d.reverse_timer += dt;
            if d.reverse_timer > 0.3 {
                d.gear = -1;
                d.reverse_timer = 0.0;
            }
        } else if d.gear < 0 && stopped && input.throttle > 0.1 && input.brake < 0.05 {
            d.reverse_timer += dt;
            if d.reverse_timer > 0.1 {
                d.gear = 1;
                d.reverse_timer = 0.0;
            }
        } else {
            d.reverse_timer = 0.0;
        }
        // Shift on road speed, not wheel speed, so wheelspin doesn't make the box hunt.
        if d.gear >= 1 && d.shift_timer == 0.0 {
            let rpm_at =
                |gear: i8| speed.abs() / self.road_radius * g.ratios[gear as usize - 1] * g.final_drive * 60.0 / TAU;
            let rpm = rpm_at(d.gear);
            if rpm > g.upshift_rpm && d.gear < top {
                d.gear += 1;
                d.shift_timer = g.shift_time;
            } else if d.gear > 1 && rpm < g.downshift_rpm && rpm_at(d.gear - 1) < g.upshift_rpm * 0.9 {
                d.gear -= 1;
                d.shift_timer = g.shift_time;
            }
        }
    }
}

/// Pacejka magic formula, normalised to a peak of `d`. `stiffness` scales B per surface.
fn magic(m: &MagicFormula, x: f32, stiffness: f32) -> f32 {
    let bx = m.b * stiffness * x;
    m.d * libm::sinf(m.c * libm::atanf(bx - m.e * (bx - libm::atanf(bx))))
}

fn curve(points: &[[f32; 2]], x: f32) -> f32 {
    if x <= points[0][0] {
        return points[0][1];
    }
    for w in points.windows(2) {
        if x <= w[1][0] {
            let t = (x - w[0][0]) / (w[1][0] - w[0][0]);
            return w[0][1] + (w[1][1] - w[0][1]) * t;
        }
    }
    points[points.len() - 1][1]
}

/// Slows a wheel toward zero by `amount` rad/s without reversing it.
fn apply_brake(spin: &mut f32, amount: f32) {
    if spin.abs() <= amount {
        *spin = 0.0;
    } else {
        *spin -= amount * spin.signum();
    }
}

fn wrap(a: f32) -> f32 {
    let w = a % TAU;
    if w < 0.0 { w + TAU } else { w }
}

#[cfg(test)]
mod tests;
