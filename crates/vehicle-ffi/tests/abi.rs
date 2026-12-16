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
