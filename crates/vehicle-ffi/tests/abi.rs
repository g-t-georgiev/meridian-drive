//! The reference scenario through the C ABI (as a host would call it) must match the Rust
//! API bit for bit; plus the ABI's error handling.
use meridian_vehicle::reference::{DT, Hash, SAMPLE_CAR, TICKS, ground_cast, native_reference, script, start};
use meridian_vehicle::*;
use vehicle::{ChassisState, Quat, Vec3};

const fn sz<T>() -> u32 {
    size_of::<T>() as u32
}

fn mv(v: Vec3) -> MvVec3 {
    MvVec3 { x: v.x, y: v.y, z: v.z }
}
fn v(m: MvVec3) -> Vec3 {
    Vec3::new(m.x, m.y, m.z)
}

fn mv_state(s: &ChassisState) -> MvChassisState {
    let q = s.rotation;
    MvChassisState {
        size: sz::<MvChassisState>(),
        position: mv(s.position),
        rotation: MvQuat { x: q.x, y: q.y, z: q.z, w: q.w },
        linvel: mv(s.linvel),
        angvel: mv(s.angvel),
    }
}

fn create() -> *mut MvVehicle {
    let mut h = core::ptr::null_mut();
    assert_eq!(unsafe { mv_vehicle_create(SAMPLE_CAR.as_ptr(), SAMPLE_CAR.len(), &mut h) }, MV_OK);
    h
}

#[test]
fn reference_scenario_through_the_abi_matches_the_rust_api() {
    assert_eq!(mv_abi_version(), MV_ABI_VERSION);
    let h = create();
    let mut mp = MvMassProperties { size: sz::<MvMassProperties>(), ..Default::default() };
    assert_eq!(unsafe { mv_vehicle_mass_properties(h, &mut mp) }, MV_OK);
    let gravity = Vec3::new(0.0, -9.81, 0.0);
    let mut s = start();
    let mut hash = Hash::new();
    let mut queries = [MvWheelQuery { size: sz::<MvWheelQuery>(), ..Default::default() }; 8];
    let mut contacts = [MvWheelContact { size: sz::<MvWheelContact>(), ..Default::default() }; 8];
    for t in 0..TICKS {
        let (throttle, brake, steer) = script(t);
        let input = MvInput { size: sz::<MvInput>(), throttle, brake, steer, handbrake: 0.0, shift: 0 };
        assert_eq!(unsafe { mv_vehicle_set_input(h, &input) }, MV_OK);
        let state = mv_state(&s);
        let mut n = 0;
        assert_eq!(unsafe { mv_vehicle_wheel_queries(h, &state, queries.as_mut_ptr(), 8, &mut n) }, MV_OK);
        for i in 0..n as usize {
            let q = queries[i];
            let c = &mut contacts[i];
            match ground_cast(v(q.start), v(q.direction), q.length) {
                Some(d) => {
                    c.hit = 1;
                    c.position = mv(v(q.start) + v(q.direction) * d);
                    c.normal = MvVec3 { x: 0.0, y: 1.0, z: 0.0 };
                    c.distance = d;
                }
                None => c.hit = 0,
            }
        }
        assert_eq!(unsafe { mv_vehicle_set_contacts(h, contacts.as_ptr(), n) }, MV_OK);
        let mut r = MvStepResult { size: sz::<MvStepResult>(), ..Default::default() };
        assert_eq!(unsafe { mv_vehicle_step(h, &state, DT, &mut r) }, MV_OK);
        assert_eq!(r.substeps, 6);
        meridian_vehicle::forces::integrate(&mut s, v(r.force), v(r.torque), mp.mass, v(mp.inertia), gravity, DT);
        hash.state(&s);
    }
    let mut tel = MvTelemetry { size: sz::<MvTelemetry>(), ..Default::default() };
    let mut wheels = [MvWheelTelemetry { size: sz::<MvWheelTelemetry>(), ..Default::default() }; 4];
    assert_eq!(unsafe { mv_vehicle_telemetry(h, &mut tel, wheels.as_mut_ptr(), 4) }, MV_OK);
    hash.f32(tel.rpm);
    hash.f32(tel.gear as f32);
    let (native, end) = native_reference();
    assert_eq!(hash.0, native, "ABI and Rust API agree");
    assert_eq!(s.position, end.position);
    // The car drove off, turned, braked and now sits on its wheels.
    assert!(end.position.z > 10.0 && end.position.x.abs() > 2.0, "{:?}", end.position);
    assert_eq!(tel.wheel_count, 4);
    assert!(wheels.iter().all(|w| w.in_contact == 1 && w.load > 1000.0 && w.temperature == 0.0));
    assert!(tel.brake > 0.7 && tel.throttle == 0.0);
    unsafe { mv_vehicle_destroy(h) };
}

#[test]
fn bad_calls_return_codes() {
    let mut h = core::ptr::null_mut();
    assert_eq!(unsafe { mv_vehicle_create(b"{}".as_ptr(), 2, &mut h) }, MV_ERR_SPEC);
    assert_eq!(unsafe { mv_vehicle_create(core::ptr::null(), 0, &mut h) }, MV_ERR_NULL);
    let h = create();
    let mut state = mv_state(&start());
    let mut r = MvStepResult { size: sz::<MvStepResult>(), ..Default::default() };
    assert_eq!(unsafe { mv_vehicle_step(h, &state, f32::NAN, &mut r) }, MV_ERR_ARG);
    let mut buf = [0 as core::ffi::c_char; 64];
    let len = unsafe { mv_vehicle_last_error(h, buf.as_mut_ptr(), buf.len()) };
    assert!(len > 0 && buf[0] != 0);
    state.size -= 4;
    assert_eq!(unsafe { mv_vehicle_step(h, &state, DT, &mut r) }, MV_ERR_SIZE);
    let state = mv_state(&start());
    let mut few = [MvWheelQuery { size: sz::<MvWheelQuery>(), ..Default::default() }; 2];
    let mut n = 0;
    assert_eq!(unsafe { mv_vehicle_wheel_queries(h, &state, few.as_mut_ptr(), 2, &mut n) }, MV_ERR_CAPACITY);
    assert_eq!(n, 4);
    assert_eq!(unsafe { mv_vehicle_set_contacts(h, core::ptr::null(), 5) }, MV_ERR_ARG);
    assert_eq!(unsafe { mv_vehicle_step(core::ptr::null_mut(), &state, DT, &mut r) }, MV_ERR_NULL);
    // Any dt works; zero is a no-op.
    assert_eq!(unsafe { mv_vehicle_step(h, &state, 0.0, &mut r) }, MV_OK);
    assert_eq!(r.substeps, 0);
    assert_eq!(unsafe { mv_vehicle_step(h, &state, 0.05, &mut r) }, MV_OK);
    assert_eq!(r.substeps, 18);
    assert_eq!(unsafe { mv_vehicle_destroy(h) }, MV_OK);
    assert_eq!(unsafe { mv_vehicle_destroy(core::ptr::null_mut()) }, MV_OK);
}

#[test]
fn handles_are_independent_across_threads() {
    let run = || {
        let h = create();
        let state = mv_state(&ChassisState {
            position: Vec3::new(0.0, 0.6, 0.0),
            rotation: Quat::IDENTITY,
            ..Default::default()
        });
        let mut r = MvStepResult { size: sz::<MvStepResult>(), ..Default::default() };
        for _ in 0..50 {
            assert_eq!(unsafe { mv_vehicle_step(h, &state, DT, &mut r) }, MV_OK);
        }
        unsafe { mv_vehicle_destroy(h) };
        (r.force.x.to_bits(), r.force.y.to_bits(), r.torque.z.to_bits())
    };
    let threads: Vec<_> = (0..4).map(|_| std::thread::spawn(run)).collect();
    let results: Vec<_> = threads.into_iter().map(|t| t.join().unwrap()).collect();
    assert!(results.windows(2).all(|w| w[0] == w[1]));
}

#[test]
fn conversions_round_trip_through_the_abi() {
    let p = MvVec3 { x: 1.0, y: 2.0, z: 3.0 };
    assert_eq!(mv_ue_position(p), MvVec3 { x: 300.0, y: -100.0, z: 200.0 });
    assert_eq!(mv_ue_position_from(mv_ue_position(p)), p);
    assert_eq!(mv_ue_angular_velocity_from(mv_ue_angular_velocity(p)), p);
    let q = MvQuat { x: 0.0, y: 0.247_404, z: 0.0, w: 0.968_912 };
    assert_eq!(mv_ue_quat_from(mv_ue_quat(q)), q);
}

/// A host that owns the chassis body: semi-implicit Euler on the returned force and torque
/// at its own rate, flat ground at y = 0, driving through the ABI.
struct Host {
    h: *mut MvVehicle,
    s: ChassisState,
    mass: f32,
    inertia: Vec3,
    queries: [MvWheelQuery; 8],
    contacts: [MvWheelContact; 8],
}

impl Host {
    fn new() -> Self {
        Self::new_on(create())
    }

    /// Buffers only; the caller fills h, s, mass and inertia.
    fn new_parts() -> Self {
        Host {
            h: core::ptr::null_mut(),
            s: start(),
            mass: 0.0,
            inertia: Vec3::ZERO,
            queries: [MvWheelQuery { size: sz::<MvWheelQuery>(), ..Default::default() }; 8],
            contacts: [MvWheelContact { size: sz::<MvWheelContact>(), ..Default::default() }; 8],
        }
    }

    fn new_on(h: *mut MvVehicle) -> Self {
        let mut mp = MvMassProperties { size: sz::<MvMassProperties>(), ..Default::default() };
        assert_eq!(unsafe { mv_vehicle_mass_properties(h, &mut mp) }, MV_OK);
        Host {
            h,
            s: start(),
            mass: mp.mass,
            inertia: v(mp.inertia),
            queries: [MvWheelQuery { size: sz::<MvWheelQuery>(), ..Default::default() }; 8],
            contacts: [MvWheelContact { size: sz::<MvWheelContact>(), ..Default::default() }; 8],
        }
    }

    fn tick(&mut self, throttle: f32, brake: f32, handbrake: f32, dt: f32) {
        self.tick_steer(throttle, brake, 0.0, handbrake, dt);
    }

    fn tick_steer(&mut self, throttle: f32, brake: f32, steer: f32, handbrake: f32, dt: f32) {
        let input = MvInput { size: sz::<MvInput>(), throttle, brake, steer, handbrake, shift: 0 };
        let state = mv_state(&self.s);
        let mut n = 0;
        let mut r = MvStepResult { size: sz::<MvStepResult>(), ..Default::default() };
        unsafe {
            assert_eq!(mv_vehicle_set_input(self.h, &input), MV_OK);
            assert_eq!(mv_vehicle_wheel_queries(self.h, &state, self.queries.as_mut_ptr(), 8, &mut n), MV_OK);
            for i in 0..n as usize {
                let q = self.queries[i];
                let c = &mut self.contacts[i];
                c.hit = 0;
                if let Some(d) = ground_cast(v(q.start), v(q.direction), q.length) {
                    c.hit = 1;
                    c.position = mv(v(q.start) + v(q.direction) * d);
                    c.normal = MvVec3 { x: 0.0, y: 1.0, z: 0.0 };
                    c.distance = d;
                }
            }
            assert_eq!(mv_vehicle_set_contacts(self.h, self.contacts.as_ptr(), n), MV_OK);
            assert_eq!(mv_vehicle_step(self.h, &state, dt, &mut r), MV_OK);
        }
        let g = Vec3::new(0.0, -9.81, 0.0);
        meridian_vehicle::forces::integrate(&mut self.s, v(r.force), v(r.torque), self.mass, self.inertia, g, dt);
    }
}

impl Drop for Host {
    fn drop(&mut self) {
        // Null when the handle belongs to the caller (destroy accepts null).
        unsafe { mv_vehicle_destroy(self.h) };
    }
}

/// Measurements of one run: resting height, bounce amplitude in seconds 2-3 and 4-5 of
/// sitting parked, 0-100 km/h time, then time and distance braking to a stop.
#[derive(Debug)]
struct Run {
    rest: f32,
    bounce_early: f32,
    bounce_late: f32,
    zero_to_100: f32,
    stop_time: f32,
    stop_distance: f32,
}

const KMH_100: f32 = 100.0 / 3.6;

/// Drives a scripted run with `tick(throttle, brake, handbrake)` stepping `dt` and
/// `state()` reading the chassis.
fn measure(dt: f32, mut tick: impl FnMut(f32, f32, f32), state: impl Fn() -> ChassisState) -> Run {
    let span = |from: f32, to: f32, ys: &[(f32, f32)]| {
        let w: Vec<f32> = ys.iter().filter(|(t, _)| (from..to).contains(t)).map(|p| p.1).collect();
        w.iter().cloned().fold(f32::MIN, f32::max) - w.iter().cloned().fold(f32::MAX, f32::min)
    };
    let mut ys = Vec::new();
    let mut t = 0.0;
    while t < 5.0 {
        tick(0.0, 0.0, 1.0);
        t += dt;
        ys.push((t, state().position.y));
    }
    let rest = state().position.y;
    let start = t;
    while state().linvel.z < KMH_100 && t - start < 20.0 {
        tick(1.0, 0.0, 0.0);
        t += dt;
    }
    let zero_to_100 = t - start;
    let (brake_t, brake_z) = (t, state().position.z);
    while state().linvel.z > 0.5 && t - brake_t < 20.0 {
        tick(0.0, 1.0, 0.0);
        t += dt;
    }
    Run {
        rest,
        bounce_early: span(2.0, 3.0, &ys),
        bounce_late: span(4.0, 5.0, &ys),
        zero_to_100,
        stop_time: t - brake_t,
        stop_distance: state().position.z - brake_z,
    }
}

fn native_run() -> Run {
    use physics_core::{Simulation, TICK_RATE};
    use std::cell::RefCell;
    let sim = RefCell::new(Simulation::new());
    sim.borrow_mut().add_ground(2000.0, vehicle::Surface::Asphalt);
    let spec = vehicle::CarSpec::from_json(SAMPLE_CAR).unwrap();
    let car = sim.borrow_mut().spawn_car(spec, [0.0, 0.6, 0.0], 0.0);
    measure(
        1.0 / TICK_RATE as f32,
        |throttle, brake, handbrake| {
            let mut s = sim.borrow_mut();
            s.set_input(car, vehicle::DriverInput { throttle, brake, steer: 0.0, handbrake, shift: 0 });
            s.step();
        },
        || sim.borrow().chassis(car).unwrap(),
    )
}

fn host_run(hz: f32) -> Run {
    let host = std::cell::RefCell::new(Host::new());
    measure(1.0 / hz, |a, b, c| host.borrow_mut().tick(a, b, c, 1.0 / hz), || host.borrow().s)
}

#[test]
fn host_steps_at_30_60_and_120_hz_match_the_native_reference() {
    let native = native_run();
    eprintln!("native 120/360 Hz: {native:?}");
    let rel = |a: f32, b: f32| (a - b).abs() / b;
    for hz in [120.0, 60.0, 30.0] {
        let r = host_run(hz);
        eprintln!("host {hz} Hz: {r:?}");
        // Parked: settled, not ringing, at the same ride height.
        assert!(r.bounce_late <= r.bounce_early + 1e-5 && r.bounce_late < 1e-3, "{hz} Hz bounce {r:?}");
        assert!((r.rest - native.rest).abs() < 0.01, "{hz} Hz ride height {} vs {}", r.rest, native.rest);
        // Performance within 5 % of the native model.
        assert!(rel(r.zero_to_100, native.zero_to_100) < 0.05, "{hz} Hz 0-100 {r:?} vs {native:?}");
        assert!(rel(r.stop_distance, native.stop_distance) < 0.05, "{hz} Hz braking {r:?} vs {native:?}");
        assert!(rel(r.stop_time, native.stop_time) < 0.05, "{hz} Hz braking time {r:?} vs {native:?}");
    }
    // Below the supported range, for the record (`cargo test -- --nocapture`).
    for hz in [20.0, 15.0] {
        eprintln!("host {hz} Hz (unsupported): {:?}", host_run(hz));
    }
}

#[test]
fn mass_properties_describe_the_body_to_build() {
    let h = create();
    let mut mp = MvMassProperties { size: sz::<MvMassProperties>(), ..Default::default() };
    assert_eq!(unsafe { mv_vehicle_mass_properties(h, &mut mp) }, MV_OK);
    assert_eq!(mp.mass, 1450.0);
    assert_eq!(mp.half_extents, MvVec3 { x: 0.9, y: 0.4, z: 2.2 });
    // The box sits 0.15 m above the centre of mass.
    assert_eq!(mp.collider_offset, MvVec3 { x: 0.0, y: 0.15, z: 0.0 });
    // Box inertia: m (b² + c²) / 12 with full extents.
    let i = |a: f32, b: f32| 1450.0 * ((2.0 * a).powi(2) + (2.0 * b).powi(2)) / 12.0;
    assert!((mp.inertia.y - i(0.9, 2.2)).abs() < 1e-2);
    unsafe { mv_vehicle_destroy(h) };
}

/// Runs the reference scenario on `h` from `start()` and returns its hash (as the first test).
fn scenario_hash(h: *mut MvVehicle) -> u64 {
    let mut mp = MvMassProperties { size: sz::<MvMassProperties>(), ..Default::default() };
    assert_eq!(unsafe { mv_vehicle_mass_properties(h, &mut mp) }, MV_OK);
    let mut host = Host { h, s: start(), mass: mp.mass, inertia: v(mp.inertia), ..Host::new_parts() };
    let mut hash = Hash::new();
    for t in 0..TICKS {
        let (throttle, brake, steer) = script(t);
        host.tick_steer(throttle, brake, steer, 0.0, DT);
        hash.state(&host.s);
    }
    let mut tel = MvTelemetry { size: sz::<MvTelemetry>(), ..Default::default() };
    assert_eq!(unsafe { mv_vehicle_telemetry(h, &mut tel, core::ptr::null_mut(), 0) }, MV_OK);
    hash.f32(tel.rpm);
    hash.f32(tel.gear as f32);
    host.h = core::ptr::null_mut(); // the caller owns h
    hash.0
}

#[test]
fn reset_returns_to_a_fresh_car_and_weather_is_kept_apart() {
    let (native, _) = native_reference();
    let h = create();
    // Drive off for 5.5 s, turning at the end (into 2nd or higher), go wet, then respawn and go back to dry.
    {
        let mut host = Host::new_on(h);
        for t in 0..330 {
            host.tick_steer(1.0, 0.0, if t < 300 { 0.0 } else { 0.2 }, 0.0, DT);
        }
        assert_eq!(unsafe { mv_vehicle_set_weather(h, 0.8, 1.1) }, MV_OK);
        let mut tel = MvTelemetry { size: sz::<MvTelemetry>(), ..Default::default() };
        let mut w = [MvWheelTelemetry { size: sz::<MvWheelTelemetry>(), ..Default::default() }; 4];
        assert_eq!(unsafe { mv_vehicle_telemetry(h, &mut tel, w.as_mut_ptr(), 4) }, MV_OK);
        assert!(tel.gear >= 2 && tel.rpm > 1000.0, "{tel:?}");
        assert!(w.iter().all(|w| w.spin_rate > 10.0 && w.compression > 0.0), "{w:?}");
        assert!(w[0].steer_angle > 0.0);
        assert!(w.iter().all(|w| (0.0..core::f32::consts::TAU).contains(&w.spin_angle)));
        host.h = core::ptr::null_mut();
    }
    let pose = mv_state(&start());
    assert_eq!(unsafe { mv_vehicle_reset(h, &pose) }, MV_OK);
    let mut tel = MvTelemetry { size: sz::<MvTelemetry>(), ..Default::default() };
    let mut w = [MvWheelTelemetry { size: sz::<MvWheelTelemetry>(), ..Default::default() }; 4];
    assert_eq!(unsafe { mv_vehicle_telemetry(h, &mut tel, w.as_mut_ptr(), 4) }, MV_OK);
    assert_eq!((tel.gear, tel.rpm, tel.throttle), (1, 0.0, 0.0));
    assert!(
        w.iter().all(|w| w.spin_rate == 0.0 && w.spin_angle == 0.0 && w.compression == 0.0 && w.steer_angle == 0.0)
    );
    // Still wet after the reset: the run differs from the reference.
    let wet = scenario_hash(h);
    assert_ne!(wet, native);
    // Dry again, reset, and the run is the reference bit for bit.
    assert_eq!(unsafe { mv_vehicle_set_weather(h, 0.0, 0.0) }, MV_OK);
    assert_eq!(unsafe { mv_vehicle_reset(h, &pose) }, MV_OK);
    assert_eq!(scenario_hash(h), native);
    // Bad arguments.
    assert_eq!(unsafe { mv_vehicle_set_weather(h, 1.5, 0.0) }, MV_ERR_ARG);
    assert_eq!(unsafe { mv_vehicle_set_weather(h, f32::NAN, 0.0) }, MV_ERR_ARG);
    assert_eq!(unsafe { mv_vehicle_set_weather(h, 0.0, -1.0) }, MV_ERR_ARG);
    assert_eq!(unsafe { mv_vehicle_reset(h, core::ptr::null()) }, MV_ERR_NULL);
    let mut bad = pose;
    bad.position.x = f32::INFINITY;
    assert_eq!(unsafe { mv_vehicle_reset(h, &bad) }, MV_ERR_ARG);
    unsafe { mv_vehicle_destroy(h) };
}

#[test]
fn wet_roads_brake_longer() {
    let stop = |wetness: f32| {
        let h = create();
        assert_eq!(unsafe { mv_vehicle_set_weather(h, wetness, 0.0) }, MV_OK);
        let host = std::cell::RefCell::new(Host::new_on(h));
        let r = measure(1.0 / 60.0, |a, b, c| host.borrow_mut().tick(a, b, c, 1.0 / 60.0), || host.borrow().s);
        r.stop_distance
    };
    let (dry, wet) = (stop(0.0), stop(1.0));
    assert!(wet > dry * 1.15, "dry {dry} m, wet {wet} m");
}

#[test]
fn wheel_desc_describes_the_spec() {
    let h = create();
    let mut d = MvWheelDesc { size: sz::<MvWheelDesc>(), ..Default::default() };
    let names = ["wheel_FL", "wheel_FR", "wheel_RL", "wheel_RR"];
    for (i, name) in names.iter().enumerate() {
        assert_eq!(unsafe { mv_vehicle_wheel_desc(h, i as u32, &mut d) }, MV_OK);
        let got = unsafe { core::ffi::CStr::from_ptr(d.name.as_ptr()) }.to_str().unwrap();
        assert_eq!(got, *name);
        assert_eq!((d.axle, d.steer, d.drive, d.handbrake), if i < 2 { (0, 1, 0, 0) } else { (1, 0, 1, 1) });
    }
    assert_eq!(d.position, MvVec3 { x: -0.8, y: -0.2, z: -1.38 });
    assert_eq!((d.radius, d.width), (0.34, 0.225));
    assert_eq!(unsafe { mv_vehicle_wheel_desc(h, 4, &mut d) }, MV_ERR_ARG);
    d.size = 8;
    assert_eq!(unsafe { mv_vehicle_wheel_desc(h, 0, &mut d) }, MV_ERR_SIZE);
    unsafe { mv_vehicle_destroy(h) };
}

#[test]
fn inertia_converts_for_unreal() {
    let got = mv_ue_inertia(MvVec3 { x: 600.5, y: 820.0, z: 250.25 });
    assert_eq!(got, MvVec3 { x: 2502500.0, y: 6005000.0, z: 8200000.0 });
    assert_eq!(mv_ue_inertia_from(got), MvVec3 { x: 600.5, y: 820.0, z: 250.25 });
}

#[test]
fn assists_set_and_report_through_the_abi() {
    assert_eq!(mv_abi_minor(), MV_ABI_MINOR);
    const { assert!(MV_ABI_MINOR >= 1) };
    let h = create();
    let mut st = MvAssistState { size: sz::<MvAssistState>(), ..Default::default() };
    assert_eq!(unsafe { mv_vehicle_assist_state(h, &mut st) }, MV_OK);
    assert_eq!((st.abs_level, st.tcs_level, st.esc_level), (0, 0, 0), "the sample car ships with assists off");
    assert_eq!(unsafe { mv_vehicle_set_assists(h, 2, 1, 0) }, MV_OK);
    assert_eq!(unsafe { mv_vehicle_set_assists(h, 3, 0, 0) }, MV_ERR_ARG);
    // Launch at full throttle: traction control cuts in.
    let mut host = Host::new_on(h);
    let mut tcs_seen = false;
    for _ in 0..120 {
        host.tick(1.0, 0.0, 0.0, DT);
        assert_eq!(unsafe { mv_vehicle_assist_state(h, &mut st) }, MV_OK);
        tcs_seen |= st.tcs_active == 1;
    }
    assert!(tcs_seen);
    assert_eq!((st.abs_level, st.tcs_level, st.esc_level), (2, 1, 0));
    // Levels survive a respawn.
    let pose = mv_state(&start());
    assert_eq!(unsafe { mv_vehicle_reset(h, &pose) }, MV_OK);
    assert_eq!(unsafe { mv_vehicle_assist_state(h, &mut st) }, MV_OK);
    assert_eq!((st.abs_level, st.tcs_level, st.tcs_active), (2, 1, 0));
}

#[test]
fn tyre_temperature_and_wear_through_the_abi() {
    assert!(MV_ABI_MINOR >= 2 && mv_abi_minor() == MV_ABI_MINOR);
    let mut spec = vehicle::CarSpec::from_json(SAMPLE_CAR).unwrap();
    spec.tyre.thermal = Some(vehicle::TyreThermal { friction_heat: 0.5, ..Default::default() });
    spec.tyre.wear = Some(vehicle::TyreWear::default());
    let json = serde_json::to_string(&spec).unwrap();
    let mut h = core::ptr::null_mut();
    assert_eq!(unsafe { mv_vehicle_create(json.as_ptr(), json.len(), &mut h) }, MV_OK);
    let mut tyres = [MvTyreState { size: sz::<MvTyreState>(), ..Default::default() }; 4];
    assert_eq!(unsafe { mv_vehicle_tyre_state(h, tyres.as_mut_ptr(), 4) }, MV_OK);
    assert!(tyres.iter().all(|t| t.surface_temp == 20.0 && t.core_temp == 20.0 && t.wear == 0.0 && t.grip < 0.95));
    assert_eq!(unsafe { mv_vehicle_tyre_state(h, tyres.as_mut_ptr(), 2) }, MV_ERR_CAPACITY);
    // A hard launch heats and wears the driven tyres.
    let mut host = Host::new_on(h);
    for _ in 0..180 {
        host.tick(1.0, 0.0, 0.0, DT);
    }
    host.h = core::ptr::null_mut();
    assert_eq!(unsafe { mv_vehicle_tyre_state(h, tyres.as_mut_ptr(), 4) }, MV_OK);
    assert!(tyres[2].surface_temp > 25.0 && tyres[2].wear > 0.0, "{:?}", tyres[2]);
    let mut tel = MvTelemetry { size: sz::<MvTelemetry>(), ..Default::default() };
    let mut w = [MvWheelTelemetry { size: sz::<MvWheelTelemetry>(), ..Default::default() }; 4];
    assert_eq!(unsafe { mv_vehicle_telemetry(h, &mut tel, w.as_mut_ptr(), 4) }, MV_OK);
    assert_eq!(w[2].temperature, tyres[2].surface_temp);
    // Same tyres after a respawn; new ones after a pit stop.
    let pose = mv_state(&start());
    assert_eq!(unsafe { mv_vehicle_reset(h, &pose) }, MV_OK);
    let mut after = tyres;
    assert_eq!(unsafe { mv_vehicle_tyre_state(h, after.as_mut_ptr(), 4) }, MV_OK);
    assert_eq!(after[2].wear, tyres[2].wear);
    assert_eq!(unsafe { mv_vehicle_fit_tyres(h) }, MV_OK);
    assert_eq!(unsafe { mv_vehicle_tyre_state(h, after.as_mut_ptr(), 4) }, MV_OK);
    assert!(after.iter().all(|t| t.wear == 0.0 && t.surface_temp == 20.0));
    unsafe { mv_vehicle_destroy(h) };
}
