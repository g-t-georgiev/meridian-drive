//! A step allocates nothing: queries, contacts, step and telemetry run under a counting
//! allocator. Only this test's own thread is counted: the test harness's other threads may
//! allocate at any time (output capture, timers), which made a process-wide count flaky.
use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use meridian_vehicle::reference::{DT, SAMPLE_CAR};
use meridian_vehicle::*;

struct Counting;

thread_local! {
    // `const` init: reading it never allocates, so it is safe inside the allocator.
    static ALLOCATIONS: Cell<usize> = const { Cell::new(0) };
}

fn allocations() -> usize {
    ALLOCATIONS.with(Cell::get)
}

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let _ = ALLOCATIONS.try_with(|n| n.set(n.get() + 1));
        unsafe { System.alloc(layout) }
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        unsafe { System.dealloc(ptr, layout) }
    }
}

#[global_allocator]
static GLOBAL: Counting = Counting;

#[test]
fn stepping_allocates_nothing() {
    let mut h = core::ptr::null_mut();
    assert_eq!(unsafe { mv_vehicle_create(SAMPLE_CAR.as_ptr(), SAMPLE_CAR.len(), &mut h) }, MV_OK);
    let state = MvChassisState {
        size: size_of::<MvChassisState>() as u32,
        position: MvVec3 { x: 0.0, y: 0.45, z: 0.0 },
        rotation: MvQuat { x: 0.0, y: 0.0, z: 0.0, w: 1.0 },
        linvel: MvVec3 { x: 0.0, y: 0.0, z: 5.0 },
        angvel: MvVec3::default(),
    };
    let input =
        MvInput { size: size_of::<MvInput>() as u32, throttle: 1.0, brake: 0.0, steer: 0.3, handbrake: 0.0, shift: 0 };
    let mut queries = [MvWheelQuery { size: size_of::<MvWheelQuery>() as u32, ..Default::default() }; 4];
    let mut contacts = [MvWheelContact { size: size_of::<MvWheelContact>() as u32, ..Default::default() }; 4];
    let mut r = MvStepResult { size: size_of::<MvStepResult>() as u32, ..Default::default() };
    let mut tel = MvTelemetry { size: size_of::<MvTelemetry>() as u32, ..Default::default() };
    let mut wheels = [MvWheelTelemetry { size: size_of::<MvWheelTelemetry>() as u32, ..Default::default() }; 4];
    let before = allocations();
    for _ in 0..100 {
        let mut n = 0;
        unsafe {
            assert_eq!(mv_vehicle_set_input(h, &input), MV_OK);
            assert_eq!(mv_vehicle_wheel_queries(h, &state, queries.as_mut_ptr(), 4, &mut n), MV_OK);
            for (c, q) in contacts.iter_mut().zip(&queries) {
                c.hit = 1;
                c.distance = q.start.y;
                c.position = MvVec3 { x: q.start.x, y: 0.0, z: q.start.z };
                c.normal = MvVec3 { x: 0.0, y: 1.0, z: 0.0 };
            }
            assert_eq!(mv_vehicle_set_contacts(h, contacts.as_ptr(), n), MV_OK);
            assert_eq!(mv_vehicle_step(h, &state, DT, &mut r), MV_OK);
            assert_eq!(mv_vehicle_telemetry(h, &mut tel, wheels.as_mut_ptr(), 4), MV_OK);
        }
    }
    assert_eq!(allocations(), before, "a step allocated");
    unsafe { mv_vehicle_destroy(h) };
}
