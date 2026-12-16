//! Differentials on the full simulation: torque split with one driven wheel on ice, and
//! turn-in with each rear differential; plus the centre differential's split on an AWD car.
use physics_core::{SAMPLE_CAR, Simulation, TICK_RATE};
use vehicle::{CarSpec, DiffKind, DriverInput, Surface};

const DT: f32 = 1.0 / TICK_RATE as f32;
const LSD: DiffKind = DiffKind::Lsd { preload: 80.0, power_ramp: 0.5, coast_ramp: 0.25 };
const TORSEN: DiffKind = DiffKind::Torsen { bias_ratio: 3.0 };

fn spec_with(rear: DiffKind) -> CarSpec {
    let mut spec = CarSpec::from_json(SAMPLE_CAR).unwrap();
    spec.differentials.rear = rear;
    spec
}

fn world(ice_left: bool) -> Simulation {
    let mut sim = Simulation::new();
    sim.add_ground(2000.0, Surface::Asphalt);
    if ice_left {
        // An ice sheet under the left wheels (+X), 2 mm thick, from x = 0.3 to 3 m.
        sim.add_box([1.65, 0.001, 100.0], [1.35, 0.001, 110.0], 0.0, 0.0, Surface::Ice);
    }
    sim
}

fn settle(sim: &mut Simulation, car: u32) {
    for _ in 0..TICK_RATE {
        sim.set_input(car, DriverInput { handbrake: 1.0, ..Default::default() });
        sim.step();
    }
}

/// Two seconds of full throttle from rest with the rear-left wheel on ice: mean drive torque
/// to the grippy and the iced rear wheel, and the speed reached.
fn ice_launch(rear: DiffKind) -> (f32, f32, f32) {
    let mut sim = world(true);
    let car = sim.spawn_car(spec_with(rear), [0.0, 0.6, 0.0], 0.0);
    settle(&mut sim, car);
    let (rl, rr) = (2, 3);
    let (mut grip, mut ice, mut n) = (0.0, 0.0, 0.0);
    for _ in 0..2 * TICK_RATE {
        sim.set_input(car, DriverInput { throttle: 1.0, ..Default::default() });
        sim.step();
        let v = sim.vehicle(car).unwrap();
        assert_eq!(v.wheels[rl].surface, Surface::Ice as u8);
        grip += v.wheels[rr].drive_torque;
        ice += v.wheels[rl].drive_torque;
        n += 1.0;
    }
    (grip / n, ice / n, sim.vehicle(car).unwrap().drivetrain.speed)
}

#[test]
fn one_wheel_on_ice_torque_split() {
    let open = ice_launch(DiffKind::Open);
    let lsd = ice_launch(LSD);
    let torsen = ice_launch(TORSEN);
    let locked = ice_launch(DiffKind::Locked);
    let ratio = |r: (f32, f32, f32)| r.0 / r.1;
    eprintln!("(grip N m, ice N m, speed m/s) open {open:?} lsd {lsd:?} torsen {torsen:?} locked {locked:?}");
    // Open: equal torque both sides, so the grippy wheel gets only what the iced one can take
    // and the car barely moves while the iced wheel spins at the limiter.
    assert!((ratio(open) - 1.0).abs() < 0.01, "{open:?}");
    assert!(open.2 < 1.5, "{open:?}");
    // Clutch LSD and locked move most of the torque to the wheel with grip.
    assert!(ratio(lsd) > 3.0 && ratio(locked) > 3.0, "{lsd:?} {locked:?}");
    assert!(lsd.2 > open.2 * 2.5 && locked.2 > open.2 * 2.5, "{open:?} {lsd:?} {locked:?}");
    // Torsen multiplies the iced wheel's small reaction: better than open, within its bias.
    assert!(ratio(torsen) > ratio(open) * 1.1 && ratio(torsen) <= 3.0 + 1e-3, "{torsen:?}");
    assert!(torsen.2 > open.2, "{open:?} {torsen:?}");
}

/// A steering step at 50 km/h with the throttle at `throttle`: the yaw rate after 0.8 s.
fn turn_in(rear: DiffKind, throttle: f32) -> f32 {
    let mut sim = world(false);
    let car = sim.spawn_car(spec_with(rear), [0.0, 0.6, 0.0], 0.0);
    settle(&mut sim, car);
    while sim.vehicle(car).unwrap().drivetrain.speed < 50.0 / 3.6 {
        sim.set_input(car, DriverInput { throttle: 1.0, ..Default::default() });
        sim.step();
    }
    for _ in 0..(0.8 / DT) as usize {
        sim.set_input(car, DriverInput { throttle, steer: 0.5, ..Default::default() });
        sim.step();
    }
    sim.chassis(car).unwrap().angvel.y
}

#[test]
fn turn_in_yaw_by_differential() {
    let coast = |k| turn_in(k, 0.0);
    let power = |k| turn_in(k, 0.6);
    // Off the throttle a coupled rear axle resists turning in (the outer wheel has to turn
    // faster): the tighter the coupling, the less the car rotates.
    let (open, lsd, torsen, locked) = (coast(DiffKind::Open), coast(LSD), coast(TORSEN), coast(DiffKind::Locked));
    assert!(locked < lsd && lsd < open && torsen < open, "coast {open} {lsd} {torsen} {locked}");
    assert!(locked < open * 0.85, "coast {open} {locked}");
    // On the throttle the open differential spins its unloaded inner wheel; a coupled one puts
    // the power down on the outer wheel and the car rotates more.
    let (open, lsd, locked) = (power(DiffKind::Open), power(LSD), power(DiffKind::Locked));
    assert!(lsd > open * 1.1 && locked > open * 1.1, "power {open} {lsd} {locked}");
}

#[test]
fn centre_differential_splits_torque_between_axles() {
    let mut spec = CarSpec::from_json(SAMPLE_CAR).unwrap();
    for w in &mut spec.wheels {
        w.drive = true;
    }
    spec.differentials.front_share = Some(0.4);
    spec.differentials.centre = DiffKind::Open;
    let mut sim = world(false);
    let car = sim.spawn_car(spec, [0.0, 0.6, 0.0], 0.0);
    settle(&mut sim, car);
    for _ in 0..TICK_RATE {
        sim.set_input(car, DriverInput { throttle: 0.3, ..Default::default() });
        sim.step();
        let w = &sim.vehicle(car).unwrap().wheels;
        let front = w[0].drive_torque + w[1].drive_torque;
        let total = front + w[2].drive_torque + w[3].drive_torque;
        if total.abs() > 1.0 {
            assert!((front / total - 0.4).abs() < 1e-4, "front share {}", front / total);
        }
    }
    // Validation catches bad differential settings.
    let mut bad = CarSpec::from_json(SAMPLE_CAR).unwrap();
    bad.differentials.rear = DiffKind::Torsen { bias_ratio: 0.5 };
    assert!(bad.validate().is_err());
    bad.differentials.rear = DiffKind::Open;
    bad.differentials.front_share = Some(1.5);
    assert!(bad.validate().is_err());
}
