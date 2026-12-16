//! Reference handling scenarios: fixed manoeuvres for the sample car whose results are
//! stored (`tests/handling-reference.json`) and checked in CI, so a change to the vehicle
//! model that moves how the car drives shows up as a failing test with numbers, not as a
//! feeling in playtesting. They are also part of the determinism check: native and WASM
//! builds must give the same [`handling_hash`].
//!
//! Each scenario gives named metrics (the numbers a driver would feel) and a curve sampled
//! every [`CURVE_STEP`] seconds (the shape of the response), both with tolerances in the
//! test. The car uses the shipped spec, with ABS on where the scenario says so.

use vehicle::{AssistLevel, AssistLevels, CarSpec, DriverInput, Surface, Weather};

use crate::{SAMPLE_CAR, Simulation, TICK_RATE};

const DT: f32 = 1.0 / TICK_RATE as f32;
/// Curves are sampled every 0.1 s.
pub const CURVE_STEP: u32 = TICK_RATE / 10;

/// One scenario's results.
#[derive(Clone, Debug, PartialEq)]
pub struct ScenarioResult {
    pub name: &'static str,
    /// What the curve holds (with its unit).
    pub curve_of: &'static str,
    pub metrics: Vec<(&'static str, f32)>,
    pub curve: Vec<f32>,
    /// State hash of the simulation at the end.
    pub hash: u64,
}

fn car(assists: AssistLevels) -> CarSpec {
    let mut spec = CarSpec::from_json(SAMPLE_CAR).expect("sample car");
    spec.assists = assists;
    spec
}

fn yaw_rate(sim: &Simulation, id: u32) -> f32 {
    sim.chassis(id).map_or(0.0, |s| s.angvel.y)
}

fn speed(sim: &Simulation, id: u32) -> f32 {
    sim.vehicle(id).map_or(0.0, |v| v.drivetrain.speed)
}

/// Holds `target` m/s with a simple throttle/brake controller.
fn cruise(sim: &Simulation, id: u32, target: f32, steer: f32) -> DriverInput {
    let v = speed(sim, id);
    DriverInput {
        throttle: ((target - v) * 0.5).clamp(0.0, 1.0),
        brake: ((v - target) * 0.5).clamp(0.0, 1.0),
        steer,
        ..Default::default()
    }
}

/// Steady-state cornering: the car holds 16 m/s at a fixed steer on dry asphalt for 15 s.
/// Metrics: lateral acceleration (g), turn radius (m), body roll (deg), understeer gradient
/// proxy (steer angle over the kinematic Ackermann angle).
pub fn skidpad() -> ScenarioResult {
    let mut sim = Simulation::new();
    sim.add_ground(4000.0, Surface::Asphalt);
    let id = sim.spawn_car(car(AssistLevels::default()), [0.0, 0.6, 0.0], 0.0);
    let steer = 0.3;
    let mut curve = Vec::new();
    let (mut lat, mut roll, mut n) = (0.0, 0.0, 0.0);
    let total = 15 * TICK_RATE;
    for t in 0..total {
        let input = cruise(&sim, id, 16.0, steer);
        sim.set_input(id, input);
        sim.step();
        if t % CURVE_STEP == 0 {
            curve.push(yaw_rate(&sim, id));
        }
        if t >= total - 5 * TICK_RATE {
            let s = sim.chassis(id).unwrap();
            let v = s.linvel.length();
            lat += v * s.angvel.y.abs();
            let up = s.rotation.rotate(vehicle::Vec3::Y);
            let fwd = s.rotation.rotate(vehicle::Vec3::Z);
            let right = fwd.cross(up);
            roll += libm::asinf(right.y.clamp(-1.0, 1.0)).abs();
            n += 1.0;
        }
    }
    let v = sim.vehicle(id).unwrap();
    let s = sim.chassis(id).unwrap();
    let lat_acc = lat / n;
    let radius = s.linvel.length() / s.angvel.y.abs().max(1e-3);
    let wheelbase = v.spec.wheels[0].position[2] - v.spec.wheels[2].position[2];
    let steer_angle = v.wheels[0].steer_angle.abs().max(v.wheels[1].steer_angle.abs());
    let ackermann = libm::atanf(wheelbase / radius);
    ScenarioResult {
        name: "skidpad",
        curve_of: "yaw rate (rad/s)",
        metrics: vec![
            ("lateral_g", lat_acc / 9.81),
            ("radius_m", radius),
            ("roll_deg", (roll / n).to_degrees()),
            ("steer_over_ackermann", steer_angle / ackermann),
        ],
        curve,
        hash: sim.state_hash(),
    }
}

/// Step steer at 25 m/s: the steer goes from 0 to 0.06 in one tick (about 2 degrees at the
/// wheels, inside the tyres' linear range) and stays. Metrics: steady yaw rate, time to 90 %
/// of it, overshoot (peak over steady, minus one).
pub fn step_steer() -> ScenarioResult {
    let mut sim = Simulation::new();
    sim.add_ground(4000.0, Surface::Asphalt);
    let id = sim.spawn_car(car(AssistLevels::default()), [0.0, 0.6, 0.0], 0.0);
    // Up to speed in a straight line.
    let mut t = 0;
    while speed(&sim, id) < 25.0 && t < 30 * TICK_RATE {
        let input = cruise(&sim, id, 25.5, 0.0);
        sim.set_input(id, input);
        sim.step();
        t += 1;
    }
    let mut curve = Vec::new();
    let mut yaw = Vec::new();
    for t in 0..4 * TICK_RATE {
        let mut input = cruise(&sim, id, 25.0, 0.06);
        input.throttle = input.throttle.min(0.6);
        sim.set_input(id, input);
        sim.step();
        let r = yaw_rate(&sim, id);
        yaw.push(r);
        if t % CURVE_STEP == 0 {
            curve.push(r);
        }
    }
    let tail = &yaw[yaw.len() - TICK_RATE as usize..];
    let steady = tail.iter().sum::<f32>() / tail.len() as f32;
    let peak = yaw.iter().fold(0.0f32, |m, r| m.max(r.abs())) * steady.signum();
    let rise = yaw.iter().position(|r| r.abs() >= 0.9 * steady.abs()).unwrap_or(yaw.len()) as f32 * DT;
    ScenarioResult {
        name: "step_steer",
        curve_of: "yaw rate (rad/s)",
        metrics: vec![("steady_yaw_rate", steady), ("rise_time_s", rise), ("overshoot", peak / steady - 1.0)],
        curve,
        hash: sim.state_hash(),
    }
}

/// Braking from 100 km/h with ABS (High) on `surface` at `wetness`: full brake pedal, steer
/// straight. Metrics: stopping distance (m), stopping time (s), mean deceleration (g).
pub fn braking(name: &'static str, surface: Surface, wetness: f32) -> ScenarioResult {
    let mut sim = Simulation::new();
    sim.weather = Weather { wetness, ..Default::default() };
    sim.add_ground(4000.0, surface);
    let assists = AssistLevels { abs: AssistLevel::High, ..Default::default() };
    let id = sim.spawn_car(car(assists), [0.0, 0.6, -1500.0], 0.0);
    let start = 100.0 / 3.6;
    let mut t = 0;
    while speed(&sim, id) < start && t < 60 * TICK_RATE {
        sim.set_input(id, DriverInput { throttle: 1.0, ..Default::default() });
        sim.step();
        t += 1;
    }
    let z0 = sim.chassis(id).unwrap().position.z;
    let v0 = speed(&sim, id);
    let mut curve = Vec::new();
    let mut ticks = 0;
    while speed(&sim, id) > 0.3 && ticks < 30 * TICK_RATE {
        sim.set_input(id, DriverInput { brake: 1.0, ..Default::default() });
        sim.step();
        if ticks % CURVE_STEP == 0 {
            curve.push(speed(&sim, id));
        }
        ticks += 1;
    }
    let distance = sim.chassis(id).unwrap().position.z - z0;
    let time = ticks as f32 * DT;
    ScenarioResult {
        name,
        curve_of: "speed (m/s)",
        metrics: vec![("distance_m", distance), ("time_s", time), ("mean_decel_g", v0 / time / 9.81)],
        curve,
        hash: sim.state_hash(),
    }
}

/// A jump: 20 m/s at a 12 m concrete ramp (lip 1.2 m up), flat landing. Metrics: airtime,
/// jump length (lip to first touchdown), peak suspension compression at landing (metres;
/// the bump stop is at twice the rest length) and how long until the body settles
/// (vertical speed under 0.05 m/s).
pub fn jump() -> ScenarioResult {
    let mut sim = Simulation::new();
    sim.add_ground(4000.0, Surface::Asphalt);
    // A ramp rising 1.2 m over 12 m, its lip at z = 6.
    let pitch = libm::atan2f(1.2, 12.0);
    let half_len = 6.0 / libm::cosf(pitch);
    sim.add_box([0.0, 0.6 - 0.5 * libm::cosf(pitch), 0.0], [3.0, 0.5, half_len], 0.0, -pitch, Surface::Concrete);
    let id = sim.spawn_car(car(AssistLevels::default()), [0.0, 0.6, -150.0], 0.0);
    let lip = 6.0;
    let mut curve = Vec::new();
    let (mut takeoff, mut landing, mut land_z) = (None, None, 0.0);
    let (mut peak_comp, mut settled) = (0.0f32, None);
    for t in 0..20 * TICK_RATE {
        let mut input = cruise(&sim, id, 20.0, 0.0);
        if takeoff.is_some() {
            input.throttle = 0.0;
        }
        sim.set_input(id, input);
        sim.step();
        let s = sim.chassis(id).unwrap();
        let v = sim.vehicle(id).unwrap();
        let airborne = v.wheels.iter().all(|w| !w.in_contact);
        if t % CURVE_STEP == 0 {
            curve.push(s.position.y);
        }
        if takeoff.is_none() && airborne && s.position.z > lip - 3.0 {
            takeoff = Some(t);
        }
        if let Some(t0) = takeoff {
            if landing.is_none() && t > t0 + 2 && v.wheels.iter().any(|w| w.in_contact) {
                landing = Some(t);
                land_z = s.position.z;
            }
            if let Some(t1) = landing {
                if t < t1 + TICK_RATE / 2 {
                    peak_comp = v.wheels.iter().fold(peak_comp, |m, w| m.max(w.compression));
                }
                if settled.is_none() && t > t1 + 10 && s.linvel.y.abs() < 0.05 {
                    settled = Some(t);
                }
            }
        }
        if settled.is_some() && t > settled.unwrap() + TICK_RATE {
            break;
        }
    }
    let (t0, t1) = (takeoff.unwrap_or(0), landing.unwrap_or(0));
    ScenarioResult {
        name: "jump",
        curve_of: "body height (m)",
        metrics: vec![
            ("airtime_s", (t1 - t0) as f32 * DT),
            ("length_m", land_z - lip),
            ("peak_compression", peak_comp),
            ("settle_s", settled.map_or(99.0, |s| (s - t1) as f32 * DT)),
        ],
        curve,
        hash: sim.state_hash(),
    }
}

/// Every scenario, in a fixed order.
pub fn run_all() -> Vec<ScenarioResult> {
    vec![
        skidpad(),
        step_steer(),
        braking("braking_dry", Surface::Asphalt, 0.0),
        braking("braking_wet", Surface::Asphalt, 0.8),
        braking("braking_gravel", Surface::Gravel, 0.0),
        jump(),
    ]
}

/// One hash over every scenario's end state, metrics and curve: native and WASM must agree.
pub fn handling_hash(results: &[ScenarioResult]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    let mut mix = |bytes: &[u8]| {
        for b in bytes {
            h ^= *b as u64;
            h = h.wrapping_mul(0x0100_0000_01b3);
        }
    };
    for r in results {
        mix(&r.hash.to_le_bytes());
        for (_, m) in &r.metrics {
            mix(&m.to_bits().to_le_bytes());
        }
        for c in &r.curve {
            mix(&c.to_bits().to_le_bytes());
        }
    }
    h
}
