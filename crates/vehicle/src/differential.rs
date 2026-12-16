//! Differentials: how the gearbox's output torque reaches the driven wheels.
//!
//! The engine is a torque source here, so an open differential splits torque equally and
//! lets the wheels turn at any speed: a wheel on ice spins up and the engine hits the
//! limiter while the wheel with grip still only gets half. A limited-slip or locked
//! differential adds a coupling torque between the two outputs that opposes their speed
//! difference, moving torque from the faster to the slower side, up to a locking limit:
//!
//! - **Clutch LSD**: `preload + ramp * |input torque|`, with separate ramps on power and
//!   coast (engine braking).
//! - **Torsen**: the slower side may carry at most `bias_ratio` times the faster side's
//!   torque. The limit follows the faster wheel's tyre reaction, so a lifted or iced wheel
//!   leaves little to multiply, as on the real thing.
//! - **Locked**: the coupling only stops at equal speeds.
//!
//! The coupling never exceeds what would bring both sides to the same speed within one
//! substep, which keeps the explicit integration stable even for a locked differential.
//! Each driven axle has one (the two driven wheels on it, left and right); a car driving
//! both axles also has a centre differential between them.

use serde::{Deserialize, Serialize};

use crate::spec::MAX_WHEELS;

/// One differential's behaviour.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
pub enum DiffKind {
    #[default]
    Open,
    /// Clutch-type limited slip.
    Lsd {
        /// Locking torque at zero input, N·m.
        #[serde(default)]
        preload: f32,
        /// Extra locking torque per N·m of input torque under power.
        #[serde(default)]
        power_ramp: f32,
        /// The same under engine braking (coast).
        #[serde(default)]
        coast_ramp: f32,
    },
    /// Torque-sensing (gear type).
    Torsen {
        /// The most torque the slower side may carry, as a multiple of the faster side's.
        bias_ratio: f32,
    },
    Locked,
}

impl DiffKind {
    /// The most coupling torque this differential can transmit for `input` N·m going in,
    /// when the faster side's tyres push back with `fast_reaction` N·m.
    fn lock_limit(&self, input: f32, fast_reaction: f32) -> f32 {
        match *self {
            DiffKind::Open => 0.0,
            DiffKind::Lsd { preload, power_ramp, coast_ramp } => {
                preload + if input >= 0.0 { power_ramp * input } else { coast_ramp * -input }
            }
            DiffKind::Torsen { bias_ratio } => {
                let k = (bias_ratio - 1.0).max(0.0);
                // Slow = fast + L and slow <= bias * fast, so L <= (bias - 1) * fast; with the
                // two halves summing to the input, L <= input (bias - 1) / (bias + 1).
                (k * fast_reaction.abs()).min(input.abs() * k / (bias_ratio + 1.0))
            }
            DiffKind::Locked => f32::INFINITY,
        }
    }

    pub fn validate(&self) -> Result<(), String> {
        match *self {
            DiffKind::Lsd { preload, power_ramp, coast_ramp } => {
                if preload < 0.0 || power_ramp < 0.0 || coast_ramp < 0.0 {
                    return Err("lsd preload and ramps must not be negative".into());
                }
            }
            DiffKind::Torsen { bias_ratio } if bias_ratio < 1.0 => {
                return Err("torsen bias_ratio must be at least 1".into());
            }
            _ => {}
        }
        Ok(())
    }
}

/// The car spec's `differentials` block. Missing means open everywhere, with the centre
/// splitting torque by the number of driven wheels on each axle.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DifferentialSpec {
    #[serde(default)]
    pub front: DiffKind,
    #[serde(default)]
    pub rear: DiffKind,
    #[serde(default)]
    pub centre: DiffKind,
    /// Share of the torque the centre differential sends to the front axle, 0..1. Missing
    /// means by driven-wheel count (an even split per wheel).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub front_share: Option<f32>,
}

/// A two-output differential's coupling for one substep: the torque to add to the first
/// output and take from the second (positive speeds the first up).
fn coupling(kind: &DiffKind, input: f32, w: (f32, f32), inertia: (f32, f32), reaction: (f32, f32), dt: f32) -> f32 {
    if *kind == DiffKind::Open {
        return 0.0;
    }
    let diff = w.0 - w.1;
    if diff == 0.0 {
        return 0.0;
    }
    let fast_reaction = if diff > 0.0 { reaction.0 } else { reaction.1 };
    let limit = kind.lock_limit(input, fast_reaction);
    // Enough to bring both outputs to one speed within this substep, and no more.
    let i_eff = inertia.0 * inertia.1 / (inertia.0 + inertia.1);
    let equalise = diff.abs() * i_eff / dt;
    -diff.signum() * limit.min(equalise)
}

/// The driven wheels grouped for the differentials (fixed at spawn).
#[derive(Clone, Debug, Default)]
pub struct Driveline {
    /// Per axle (front, rear): the driven wheels on it; `pair` is (left, right) when there
    /// are exactly two, so the axle differential applies.
    axles: [Vec<usize>; 2],
    pairs: [Option<(usize, usize)>; 2],
    /// Share of the input torque each axle gets.
    shares: [f32; 2],
    /// Whether every differential is open with the default split, in which case the
    /// per-wheel torque is computed exactly as before differentials existed.
    plain: bool,
}

impl Driveline {
    pub fn new(spec: &crate::CarSpec) -> Self {
        let mut axles: [Vec<usize>; 2] = [Vec::new(), Vec::new()];
        for (i, w) in spec.wheels.iter().enumerate() {
            if w.drive {
                axles[w.axle.min(1) as usize].push(i);
            }
        }
        let pair = |a: &Vec<usize>| -> Option<(usize, usize)> {
            if a.len() != 2 {
                return None;
            }
            let (x, y) = (a[0], a[1]);
            // Left is +X.
            if spec.wheels[x].position[0] >= spec.wheels[y].position[0] { Some((x, y)) } else { Some((y, x)) }
        };
        let pairs = [pair(&axles[0]), pair(&axles[1])];
        let n = (axles[0].len() + axles[1].len()).max(1) as f32;
        let d = &spec.differentials;
        let front = match d.front_share {
            Some(s) if !axles[0].is_empty() && !axles[1].is_empty() => s.clamp(0.0, 1.0),
            _ => axles[0].len() as f32 / n,
        };
        let shares = [front, 1.0 - front];
        let plain = d.front == DiffKind::Open
            && d.rear == DiffKind::Open
            && d.centre == DiffKind::Open
            && d.front_share.is_none();
        Self { axles, pairs, shares, plain }
    }

    /// Splits `input` N·m (gearbox output, after efficiency) over the wheels for one substep.
    /// `spin`, `inertia` and `reaction` (tyre torque on the wheel, N·m) are per wheel.
    pub fn split(
        &self,
        spec: &DifferentialSpec,
        input: f32,
        wheels: (&[f32], &[f32], &[f32]),
        dt: f32,
        out: &mut [f32; MAX_WHEELS],
    ) {
        let (spin, inertia, reaction) = wheels;
        out.fill(0.0);
        let driven = self.axles[0].len() + self.axles[1].len();
        if driven == 0 {
            return;
        }
        if self.plain {
            let each = input / driven as f32;
            for &i in self.axles.iter().flatten() {
                out[i] = each;
            }
            return;
        }
        // Centre: between the axles' mean speeds, when both are driven.
        let mut axle_torque = [input * self.shares[0], input * self.shares[1]];
        if !self.axles[0].is_empty() && !self.axles[1].is_empty() {
            let mean = |a: &Vec<usize>, v: &[f32]| a.iter().map(|&i| v[i]).sum::<f32>() / a.len() as f32;
            let sum = |a: &Vec<usize>, v: &[f32]| a.iter().map(|&i| v[i]).sum::<f32>();
            let c = coupling(
                &spec.centre,
                input,
                (mean(&self.axles[0], spin), mean(&self.axles[1], spin)),
                (sum(&self.axles[0], inertia), sum(&self.axles[1], inertia)),
                (sum(&self.axles[0], reaction), sum(&self.axles[1], reaction)),
                dt,
            );
            axle_torque[0] += c;
            axle_torque[1] -= c;
        }
        for (axle, kind) in [(0, &spec.front), (1, &spec.rear)] {
            let wheels = &self.axles[axle];
            if wheels.is_empty() {
                continue;
            }
            let t = axle_torque[axle];
            match self.pairs[axle] {
                Some((l, r)) => {
                    let c =
                        coupling(kind, t, (spin[l], spin[r]), (inertia[l], inertia[r]), (reaction[l], reaction[r]), dt);
                    out[l] = t * 0.5 + c;
                    out[r] = t * 0.5 - c;
                }
                None => {
                    for &i in wheels {
                        out[i] = t / wheels.len() as f32;
                    }
                }
            }
        }
    }
}
