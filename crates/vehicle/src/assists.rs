//! Driver assists: ABS, traction control (TCS) and stability control (ESC).
//!
//! A layer between [`DriverInput`](crate::DriverInput) and the tyre model. Each substep it
//! reads what the car did on the previous substep (wheel slip, yaw rate, speed) and the
//! pedals, and hands the model an [`AssistOutput`]: a throttle cut, a per-wheel scale on the
//! brake pedal's torque (ABS releasing a locking wheel) and extra per-wheel brake torque (ESC
//! braking one corner). It only uses `f32` arithmetic and `libm`, so it is deterministic like
//! the rest of the model. With every assist off the output is the identity and the model's
//! results are bit-identical to a car without this layer.

use serde::{Deserialize, Serialize};

use crate::spec::{CarSpec, MAX_WHEELS};
use crate::{ChassisState, Vec3, WheelState};

/// How strongly an assist intervenes.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
#[repr(u32)]
pub enum AssistLevel {
    #[default]
    Off = 0,
    /// Lets the car slide more before stepping in (for experienced drivers).
    Low = 1,
    High = 2,
}

impl AssistLevel {
    /// The FFI's numbering: 0 off, 1 low, 2 high.
    pub fn from_id(id: u32) -> Option<Self> {
        match id {
            0 => Some(Self::Off),
            1 => Some(Self::Low),
            2 => Some(Self::High),
            _ => None,
        }
    }
}

/// Assist levels; the car spec's `assists` block, and settable at runtime.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AssistLevels {
    #[serde(default)]
    pub abs: AssistLevel,
    #[serde(default)]
    pub tcs: AssistLevel,
    #[serde(default)]
    pub esc: AssistLevel,
}

impl AssistLevels {
    pub fn is_off(&self) -> bool {
        self.abs == AssistLevel::Off && self.tcs == AssistLevel::Off && self.esc == AssistLevel::Off
    }
}

/// What the assists ask of the model for one substep.
#[derive(Clone, Copy, Debug)]
pub struct AssistOutput {
    /// Throttle after the traction-control cut, 0..1.
    pub throttle: f32,
    /// Scale on each wheel's brake-pedal torque (ABS), 0..1. The handbrake is never scaled.
    pub brake_scale: [f32; MAX_WHEELS],
    /// Extra brake torque on each wheel (ESC), N·m.
    pub extra_brake: [f32; MAX_WHEELS],
}

impl AssistOutput {
    pub fn identity(throttle: f32) -> Self {
        Self { throttle, brake_scale: [1.0; MAX_WHEELS], extra_brake: [0.0; MAX_WHEELS] }
    }
}

/// Which assists acted on the last substep (for the HUD's warning lights).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct AssistActivity {
    pub abs: bool,
    pub tcs: bool,
    pub esc: bool,
}

/// Below this road speed (m/s) ABS and ESC stand down: the car must be able to stop.
const MIN_SPEED: f32 = 2.0;
const GRAVITY: f32 = 9.81;

/// Tuning per level: (target slip, gain per unit slip error per second, release rate /s,
/// re-apply rate /s).
fn abs_tuning(level: AssistLevel) -> (f32, f32, f32, f32) {
    match level {
        AssistLevel::Low => (0.18, 40.0, 30.0, 6.0),
        _ => (0.12, 60.0, 40.0, 8.0),
    }
}

/// (target slip, gain, cut rate /s, restore rate /s).
fn tcs_tuning(level: AssistLevel) -> (f32, f32, f32, f32) {
    match level {
        AssistLevel::Low => (0.25, 12.0, 8.0, 2.0),
        _ => (0.12, 20.0, 12.0, 2.5),
    }
}

/// (yaw-rate deadband rad/s, N·m per rad/s of error, torque cap as a share of max brake).
fn esc_tuning(level: AssistLevel) -> (f32, f32, f32) {
    match level {
        AssistLevel::Low => (0.12, 4000.0, 0.3),
        _ => (0.05, 6000.0, 0.45),
    }
}

/// The assists' state between substeps.
#[derive(Clone, Copy, Debug)]
pub struct Assists {
    pub levels: AssistLevels,
    /// ABS modulation per wheel, 1 = full pedal.
    abs: [f32; MAX_WHEELS],
    /// Traction-control throttle factor.
    tcs: f32,
    pub active: AssistActivity,
}

impl Default for Assists {
    fn default() -> Self {
        Self::new(AssistLevels::default())
    }
}

impl Assists {
    pub fn new(levels: AssistLevels) -> Self {
        Self { levels, abs: [1.0; MAX_WHEELS], tcs: 1.0, active: AssistActivity::default() }
    }

    /// Forgets all modulation (a respawn); the levels stay.
    pub fn reset(&mut self) {
        *self = Self::new(self.levels);
    }

    /// One substep. `pedals` are the throttle and brake after the reverse swap; `wheels`
    /// is the wheel state the previous substep left; `gear` the selected gear.
    pub fn update(
        &mut self,
        dt: f32,
        pedals: (f32, f32),
        spec: &CarSpec,
        wheels: &[WheelState],
        chassis: &ChassisState,
        gear: i8,
    ) -> AssistOutput {
        let (throttle, brake) = pedals;
        let mut out = AssistOutput::identity(throttle);
        self.active = AssistActivity::default();
        if self.levels.is_off() {
            return out;
        }
        let rot = chassis.rotation;
        let up = rot.rotate(Vec3::Y);
        let forward = rot.rotate(Vec3::Z);
        let speed = chassis.linvel.dot(forward);
        let moving = speed.abs() > MIN_SPEED;
        let n = wheels.len();

        // ABS: hold each braked wheel near the target slip. Slip is negative when the wheel
        // turns slower than the road (forward); flip it when rolling backwards.
        if self.levels.abs != AssistLevel::Off {
            let (target, gain, release, apply) = abs_tuning(self.levels.abs);
            let dir = if speed >= 0.0 { 1.0 } else { -1.0 };
            for i in 0..n {
                let w = &wheels[i];
                let m = &mut self.abs[i];
                if brake > 0.0 && moving && w.in_contact {
                    let error = w.slip_ratio * dir + target;
                    *m = (*m + (error * gain).clamp(-release, apply) * dt).clamp(0.0, 1.0);
                } else {
                    *m = (*m + apply * 4.0 * dt).min(1.0);
                }
                out.brake_scale[i] = *m;
                self.active.abs |= *m < 0.999;
            }
        }

        // TCS: cut the throttle while a driven wheel spins past the target slip.
        if self.levels.tcs != AssistLevel::Off {
            let (target, gain, cut, restore) = tcs_tuning(self.levels.tcs);
            let spin = (0..n)
                .filter(|&i| spec.wheels[i].drive && wheels[i].in_contact)
                .map(|i| wheels[i].slip_ratio)
                .fold(0.0f32, f32::max);
            if gear >= 1 && throttle > 0.0 {
                let error = target - spin;
                self.tcs = (self.tcs + (error * gain).clamp(-cut, restore) * dt).clamp(0.0, 1.0);
            } else {
                self.tcs = (self.tcs + restore * 4.0 * dt).min(1.0);
            }
            out.throttle = throttle * self.tcs;
            self.active.tcs = self.tcs < 0.999 && throttle > 0.0;
        }

        // ESC: compare the yaw rate with what a car on the limit of grip could do for this
        // steering angle and speed, and brake one corner to pull it back.
        if self.levels.esc != AssistLevel::Off && speed > MIN_SPEED * 2.5 {
            let (deadband, gain, cap) = esc_tuning(self.levels.esc);
            let (mut front_z, mut rear_z, mut nf, mut nr, mut steer, mut ns) = (0.0, 0.0, 0.0f32, 0.0f32, 0.0, 0.0f32);
            for (ws, w) in spec.wheels.iter().zip(wheels) {
                if ws.axle == 0 {
                    front_z += ws.position[2];
                    nf += 1.0;
                } else {
                    rear_z += ws.position[2];
                    nr += 1.0;
                }
                if ws.steer {
                    steer += w.steer_angle;
                    ns += 1.0;
                }
            }
            let wheelbase = (front_z / nf.max(1.0) - rear_z / nr.max(1.0)).abs().max(0.5);
            let steer = steer / ns.max(1.0);
            // Kinematic yaw rate with a mild understeer gradient, capped at the grip limit.
            let k_us = 0.0025;
            let kinematic = speed * steer / (wheelbase * (1.0 + k_us * speed * speed));
            let limit = spec.tyre.mu * GRAVITY / speed;
            let reference = kinematic.clamp(-limit, limit);
            let yaw = chassis.angvel.dot(up);
            let oversteer =
                yaw.abs() > reference.abs() + deadband && (yaw * reference >= 0.0 || yaw.abs() > deadband * 3.0);
            let understeer = yaw.abs() + deadband < reference.abs() && yaw * reference >= 0.0;
            if oversteer || understeer {
                let error = reference - yaw;
                // A positive error asks for more left yaw: brake a left wheel (x > 0).
                let left = error > 0.0;
                let axle = if oversteer { 0 } else { 1 };
                let torque = ((error.abs() - deadband) * gain).clamp(0.0, cap * spec.brakes.max_torque);
                if let Some(i) =
                    (0..n).find(|&i| spec.wheels[i].axle == axle && (spec.wheels[i].position[0] > 0.0) == left)
                {
                    out.extra_brake[i] = torque;
                    self.active.esc = torque > 0.0;
                    if oversteer {
                        out.throttle *= 0.5;
                    }
                }
            }
        }
        out
    }
}
