//! Tyre load sensitivity, temperature and wear: a load sweep on the model, and warm-up and
//! wear on a skidpad on the full simulation.
use physics_core::{SAMPLE_CAR, Simulation, TICK_RATE};
use vehicle::{CarSpec, DriverInput, Surface, TyreThermal, TyreWear, tyre};

const DT: f32 = 1.0 / TICK_RATE as f32;

fn tyre_car() -> CarSpec {
    let mut spec = CarSpec::from_json(SAMPLE_CAR).unwrap();
    spec.tyre.load_sensitivity = 0.15;
    spec.tyre.thermal = Some(TyreThermal { friction_heat: 0.5, ..Default::default() });
    spec.tyre.wear = Some(TyreWear::default());
    spec
}

/// Per lap of a 14 m/s skidpad: lap time, mean tread temperature, mean core temperature,
/// mean wear at the end of the lap, mean thermal grip factor.
fn skidpad(spec: CarSpec, laps: usize, steer: f32, start_wear: f32) -> Vec<(f32, f32, f32, f32, f32)> {
    let mut sim = Simulation::new();
    sim.add_ground(4000.0, Surface::Asphalt);
    let thermal = spec.tyre.thermal.unwrap();
    let car = sim.spawn_car(spec, [0.0, 0.6, 0.0], 0.0);
    for w in &mut sim.vehicle_mut(car).unwrap().wheels {
        w.tyre.wear = start_wear;
    }
    let target = 14.0;
    let mut out = Vec::new();
    let (mut yaw, mut t, mut lap_t) = (0.0f32, 0.0f32, 0.0f32);
    let (mut ts, mut tc, mut g, mut n) = (0.0, 0.0, 0.0, 0.0);
    // Get up to speed on the circle first.
    for _ in 0..(6.0 / DT) as usize {
        let v = sim.vehicle(car).unwrap().drivetrain.speed;
        sim.set_input(car, DriverInput { throttle: ((target - v) * 0.5).clamp(0.0, 1.0), steer, ..Default::default() });
        sim.step();
    }
    while out.len() < laps && t < 600.0 {
        let v = sim.vehicle(car).unwrap().drivetrain.speed;
        let throttle = ((target - v) * 0.5).clamp(0.0, 1.0);
        let brake = ((v - target) * 0.5).clamp(0.0, 1.0);
        sim.set_input(car, DriverInput { throttle, brake, steer, ..Default::default() });
        sim.step();
        t += DT;
        lap_t += DT;
        yaw += sim.chassis(car).unwrap().angvel.y * DT;
        let w = &sim.vehicle(car).unwrap().wheels;
        for wheel in w {
            ts += wheel.tyre.surface_temp;
            tc += wheel.tyre.core_temp;
            g += thermal.grip(&wheel.tyre);
            n += 1.0;
        }
        if yaw.abs() >= core::f32::consts::TAU {
            let wear = w.iter().map(|w| w.tyre.wear).sum::<f32>() / w.len() as f32;
            out.push((lap_t, ts / n, tc / n, wear, g / n));
            yaw = 0.0;
            lap_t = 0.0;
            (ts, tc, g, n) = (0.0, 0.0, 0.0, 0.0);
        }
    }
    out
}

#[test]
fn warm_up_and_wear_over_laps() {
    let laps = skidpad(tyre_car(), 12, 0.3, 0.0);
    for (i, l) in laps.iter().enumerate() {
        eprintln!("lap {i}: {:.2} s, tread {:.1} °C, core {:.1} °C, wear {:.5}, grip {:.3}", l.0, l.1, l.2, l.3, l.4);
    }
    // From 20 °C the tread and then the core warm lap after lap, the thermal grip factor
    // climbs towards 1 and the laps get quicker.
    for w in laps.windows(2) {
        assert!(w[1].1 > w[0].1 && w[1].2 > w[0].2, "temperatures rise: {w:?}");
        assert!(w[1].4 >= w[0].4, "grip rises: {w:?}");
        assert!(w[1].0 <= w[0].0 + 0.02, "laps get quicker: {w:?}");
    }
    let (first, last) = (laps[0], laps[laps.len() - 1]);
    assert!(first.1 > 30.0 && last.1 > first.1 + 20.0 && last.1 < 85.0 + 20.0, "{first:?} {last:?}");
    assert!(first.4 < 0.92 && last.4 > 0.98, "{first:?} {last:?}");
    assert!(last.0 < first.0 * 0.92, "{first:?} {last:?}");
    // Wear grows steadily with the friction work: each lap within 25 % of the average.
    let per_lap: Vec<f32> = laps.windows(2).map(|w| w[1].3 - w[0].3).collect();
    let mean = per_lap.iter().sum::<f32>() / per_lap.len() as f32;
    assert!(mean > 0.0);
    assert!(per_lap.iter().all(|d| (d - mean).abs() < mean * 0.25), "{per_lap:?}");
}

/// Stopping distance from 90 km/h with ABS (so the tyres work at their peak), tyres at
/// their optimal temperature and `wear` worn.
fn stop_distance(wear: f32) -> f32 {
    let mut spec = tyre_car();
    let thermal = spec.tyre.thermal.as_mut().unwrap();
    thermal.ambient = thermal.optimal;
    spec.assists.abs = vehicle::AssistLevel::High;
    let mut sim = Simulation::new();
    sim.add_ground(4000.0, Surface::Asphalt);
    let car = sim.spawn_car(spec, [0.0, 0.6, 0.0], 0.0);
    for w in &mut sim.vehicle_mut(car).unwrap().wheels {
        w.tyre.wear = wear;
    }
    while sim.vehicle(car).unwrap().drivetrain.speed < 25.0 {
        sim.set_input(car, DriverInput { throttle: 1.0, ..Default::default() });
        sim.step();
    }
    let z0 = sim.chassis(car).unwrap().position.z;
    while sim.vehicle(car).unwrap().drivetrain.speed > 0.3 {
        sim.set_input(car, DriverInput { brake: 1.0, ..Default::default() });
        sim.step();
    }
    sim.chassis(car).unwrap().position.z - z0
}

#[test]
fn worn_tyres_stop_longer() {
    let (new, half, worn) = (stop_distance(0.0), stop_distance(0.5), stop_distance(1.0));
    eprintln!("stopping from 90 km/h: new {new:.2} m, half worn {half:.2} m, worn out {worn:.2} m");
    // A worn-out tyre has 25 % less grip: about a third longer to stop.
    assert!(half > new * 1.08 && worn > half * 1.08, "{new} {half} {worn}");
    assert!(worn < new * 1.6, "{new} {worn}");
}

#[test]
fn load_sensitivity_sweep() {
    let nominal = 3500.0;
    let mut last_mu = f32::INFINITY;
    let mut last_force = 0.0;
    for load in (500..=9000).step_by(500) {
        let load = load as f32;
        let mu = tyre::load_factor(load, nominal, 0.15);
        // The friction coefficient falls with load, but the force a tyre can give still rises.
        assert!(mu < last_mu, "{load}");
        assert!(mu * load > last_force, "{load}");
        (last_mu, last_force) = (mu, mu * load);
    }
    assert_eq!(tyre::load_factor(nominal, nominal, 0.15), 1.0);
    assert_eq!(tyre::load_factor(1e6, nominal, 0.15), 0.4);
    // So moving load across an axle costs grip overall: 2 x 3500 N beats 1500 + 5500 N.
    let axle = |a: f32, b: f32| a * tyre::load_factor(a, nominal, 0.15) + b * tyre::load_factor(b, nominal, 0.15);
    assert!(axle(1500.0, 5500.0) < axle(3500.0, 3500.0) * 0.97);
}

#[test]
fn temperature_window() {
    let th = TyreThermal::default();
    let at = |t: f32| th.grip(&vehicle::TyreState { surface_temp: t, core_temp: t, wear: 0.0 });
    assert_eq!(at(th.optimal), 1.0);
    assert_eq!(at(th.optimal + th.window * 0.9), 1.0);
    assert!(at(20.0) < 0.9 && at(20.0) > 1.0 - th.max_loss - 1e-6, "cold {}", at(20.0));
    assert!(at(150.0) < 0.9, "overheated {}", at(150.0));
    assert_eq!(at(400.0), 1.0 - th.max_loss);
    // Wear takes grip away linearly.
    let w = TyreWear::default();
    assert_eq!(w.grip(&vehicle::TyreState { wear: 1.0, ..Default::default() }), 1.0 - w.grip_loss);
}
