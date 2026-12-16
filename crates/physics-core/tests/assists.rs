//! Driver assists on the full simulation (Rapier body, flat asphalt): each against the same
//! car with the assist off.
use physics_core::{SAMPLE_CAR, Simulation, TICK_RATE};
use vehicle::{AssistLevel, AssistLevels, CarSpec, DriverInput, Surface};

const DT: f32 = 1.0 / TICK_RATE as f32;

struct Run {
    sim: Simulation,
    car: u32,
}

impl Run {
    fn new(levels: AssistLevels) -> Self {
        let mut sim = Simulation::new();
        sim.add_ground(4000.0, Surface::Asphalt);
        let mut spec = CarSpec::from_json(SAMPLE_CAR).unwrap();
        spec.assists = levels;
        let car = sim.spawn_car(spec, [0.0, 0.6, 0.0], 0.0);
        let mut r = Run { sim, car };
        // Settle on the springs.
        r.drive(DriverInput { handbrake: 1.0, ..Default::default() }, 1.0);
        r
    }

    fn tick(&mut self, input: DriverInput) {
        self.sim.set_input(self.car, input);
        self.sim.step();
    }

    fn drive(&mut self, input: DriverInput, seconds: f32) {
        for _ in 0..(seconds / DT) as usize {
            self.tick(input);
        }
    }

    fn speed(&self) -> f32 {
        self.sim.vehicle(self.car).unwrap().drivetrain.speed
    }

    /// Accelerates straight to `v` m/s, assists off for the run-up so both cars start alike.
    fn run_up(&mut self, v: f32) {
        let levels = self.sim.vehicle(self.car).unwrap().assists.levels;
        self.sim.vehicle_mut(self.car).unwrap().assists.levels = AssistLevels::default();
        while self.speed() < v {
            self.tick(DriverInput { throttle: 1.0, ..Default::default() });
        }
        self.sim.vehicle_mut(self.car).unwrap().assists.levels = levels;
    }
}

fn abs(level: AssistLevel) -> AssistLevels {
    AssistLevels { abs: level, ..Default::default() }
}

/// Stopping distance from 100 km/h at full brake, and the share of that time a wheel was locked.
fn brake_test(levels: AssistLevels) -> (f32, f32) {
    let mut r = Run::new(levels);
    r.run_up(100.0 / 3.6);
    let z0 = r.sim.chassis(r.car).unwrap().position.z;
    let (mut ticks, mut locked) = (0, 0);
    while r.speed() > 0.3 && ticks < 2000 {
        r.tick(DriverInput { brake: 1.0, ..Default::default() });
        ticks += 1;
        let v = r.sim.vehicle(r.car).unwrap();
        if r.speed() > 3.0 && v.wheels.iter().any(|w| w.in_contact && w.slip_ratio < -0.8) {
            locked += 1;
        }
    }
    (r.sim.chassis(r.car).unwrap().position.z - z0, locked as f32 / ticks as f32)
}

#[test]
fn abs_stops_shorter_without_locking() {
    let (off_d, off_lock) = brake_test(AssistLevels::default());
    let (low_d, low_lock) = brake_test(abs(AssistLevel::Low));
    let (high_d, high_lock) = brake_test(abs(AssistLevel::High));
    eprintln!(
        "ABS off {off_d:.2} m locked {off_lock:.2}; low {low_d:.2} m {low_lock:.2}; high {high_d:.2} m {high_lock:.2}"
    );
    // Without ABS the wheels lock for most of the stop and the car slides on locked tyres.
    assert!(off_lock > 0.5, "{off_lock}");
    // With it they never lock, and the car stops at least 15 % shorter.
    assert!(low_lock < 0.02 && high_lock < 0.02, "{low_lock} {high_lock}");
    assert!(low_d < off_d * 0.85 && high_d < off_d * 0.85, "{off_d} {low_d} {high_d}");
    assert!(high_d <= low_d * 1.02);
}

/// Launch from rest at full throttle: the peak driven-wheel slip, the time spent above 0.3
/// slip, and the time to 50 km/h.
fn launch_test(levels: AssistLevels) -> (f32, f32, f32) {
    let mut r = Run::new(levels);
    let (mut peak, mut spinning, mut t) = (0.0f32, 0.0, 0.0);
    while r.speed() < 50.0 / 3.6 && t < 10.0 {
        r.tick(DriverInput { throttle: 1.0, ..Default::default() });
        t += DT;
        let v = r.sim.vehicle(r.car).unwrap();
        let slip =
            v.wheels.iter().zip(&v.spec.wheels).filter(|(_, s)| s.drive).map(|(w, _)| w.slip_ratio).fold(0.0, f32::max);
        peak = peak.max(slip);
        if slip > 0.3 {
            spinning += DT;
        }
    }
    (peak, spinning, t)
}

#[test]
fn tcs_limits_wheelspin_at_launch() {
    let off = launch_test(AssistLevels::default());
    let low = launch_test(AssistLevels { tcs: AssistLevel::Low, ..Default::default() });
    let high = launch_test(AssistLevels { tcs: AssistLevel::High, ..Default::default() });
    eprintln!("TCS off {off:?}; low {low:?}; high {high:?}");
    // Peak slip and time spent spinning fall with each level, and the launch gets quicker.
    assert!(off.0 > 3.0 && low.0 < off.0 * 0.6 && high.0 < low.0 * 0.6, "peak slip {off:?} {low:?} {high:?}");
    assert!(off.1 > 2.0 && low.1 < off.1 * 0.4 && high.1 < 0.2, "time spinning {off:?} {low:?} {high:?}");
    assert!(low.2 < off.2 && high.2 < low.2, "time to 50 km/h {off:?} {low:?} {high:?}");
}

/// Step steer at 90 km/h: peak yaw rate, the yaw rate it settles to, and the largest body
/// slip angle.
fn step_steer(levels: AssistLevels) -> (f32, f32, f32) {
    let mut r = Run::new(levels);
    r.run_up(90.0 / 3.6);
    let (mut peak, mut late, mut n_late, mut beta) = (0.0f32, 0.0, 0, 0.0f32);
    let ticks = (3.0 / DT) as usize;
    for t in 0..ticks {
        r.tick(DriverInput { throttle: 0.3, steer: 0.6, ..Default::default() });
        let s = r.sim.chassis(r.car).unwrap();
        let yaw = s.angvel.y;
        peak = peak.max(yaw.abs());
        if t > ticks - (0.5 / DT) as usize {
            late += yaw.abs();
            n_late += 1;
        }
        let fwd = s.rotation.rotate(vehicle::Vec3::Z);
        let left = s.rotation.rotate(vehicle::Vec3::X);
        beta = beta.max(libm::atan2f(s.linvel.dot(left), s.linvel.dot(fwd).abs()).abs());
    }
    (peak, late / n_late as f32, beta)
}

#[test]
fn esc_limits_yaw_overshoot_in_a_step_steer() {
    let off = step_steer(AssistLevels::default());
    let low = step_steer(AssistLevels { esc: AssistLevel::Low, ..Default::default() });
    let high = step_steer(AssistLevels { esc: AssistLevel::High, ..Default::default() });
    eprintln!("ESC off {off:?}; low {low:?}; high {high:?}");
    // Overshoot: peak yaw rate over the rate the car settles to.
    let overshoot = |r: (f32, f32, f32)| r.0 / r.1;
    assert!(overshoot(off) > 1.5, "{off:?}");
    assert!(overshoot(low) < overshoot(off) * 0.9, "{off:?} {low:?}");
    assert!(overshoot(high) < overshoot(off) * 0.8, "{off:?} {high:?}");
    // And the car slides less (body slip angle).
    assert!(high.2 < off.2 * 0.9, "{off:?} {high:?}");
}
