//! C ABI for the Meridian Drive vehicle model, for the Unreal plugin and any other host
//! that owns its own rigid bodies. See README.md for the call sequence.
//!
//! Rules of the ABI:
//! - Every struct passed across starts with `size`, the struct's size in bytes as the
//!   caller compiled it. It must equal the size in this header (`MV_ERR_SIZE` otherwise), so
//!   a host built against another version fails loudly instead of reading garbage.
//! - Every function returns an `MV_*` status code (0 is success) and never unwinds into the
//!   host. A panic is caught and reported as `MV_ERR_PANIC`.
//! - Handles are independent: no global state. A handle may be used from one thread at a
//!   time; different handles may step on different threads at once.
//! - Values are in Meridian's frame (Y up, +Z forward, +X left, metres, radians). The
//!   `mv_ue_*` functions convert to and from Unreal's (see the `coords` crate).
//! - After `mv_vehicle_create`, nothing allocates (errors aside).

#![allow(clippy::missing_safety_doc)]

pub mod forces;
pub mod reference;

use core::ffi::c_char;
use std::panic::{AssertUnwindSafe, catch_unwind};

use forces::{Contact, ForcesOnly};
use vehicle::{CarSpec, ChassisState, DriverInput, Quat, Vec3};

/// Bumped on any breaking change to the ABI: a changed function, struct layout or meaning.
/// Additions bump `MV_ABI_MINOR` instead.
pub const MV_ABI_VERSION: u32 = 1;

/// Additions within ABI version 1 (see CHANGELOG.md): 0 = 1.0.0, 1 = 1.1.0 (assists),
/// 2 = 1.2.0 (tyre temperature and wear), 3 = 1.3.0 (the forest floor surface).
/// A host built against a newer header can check `mv_abi_minor()` before calling newer exports.
pub const MV_ABI_MINOR: u32 = 3;

pub const MV_OK: i32 = 0;
/// A required pointer was null.
pub const MV_ERR_NULL: i32 = -1;
/// A struct's `size` didn't match this library's.
pub const MV_ERR_SIZE: i32 = -2;
/// The car spec JSON didn't parse or validate.
pub const MV_ERR_SPEC: i32 = -3;
/// An argument was out of range (negative or non-finite dt, too many contacts...).
pub const MV_ERR_ARG: i32 = -4;
/// The library panicked; the handle should be destroyed.
pub const MV_ERR_PANIC: i32 = -5;
/// An output array was too small (`count` says how many were needed).
pub const MV_ERR_CAPACITY: i32 = -6;

/// Surface ids for `MvWheelContact::surface` and `MvWheelTelemetry::surface`: a stable
/// table. These values must NEVER be renumbered or reused, only appended to (they mirror
/// `vehicle::Surface`). Unknown ids are treated as asphalt.
pub const MV_SURFACE_ASPHALT: u32 = 0;
pub const MV_SURFACE_CONCRETE: u32 = 1;
pub const MV_SURFACE_COBBLES: u32 = 2;
pub const MV_SURFACE_GRAVEL: u32 = 3;
pub const MV_SURFACE_DIRT: u32 = 4;
pub const MV_SURFACE_GRASS: u32 = 5;
pub const MV_SURFACE_SAND: u32 = 6;
pub const MV_SURFACE_SNOW: u32 = 7;
pub const MV_SURFACE_ICE: u32 = 8;
pub const MV_SURFACE_KERB: u32 = 9;
/// Since 1.3.0.
pub const MV_SURFACE_FOREST_FLOOR: u32 = 10;

/// Most wheels a car may have; size wheel arrays to this.
pub const MV_MAX_WHEELS: u32 = 8;

#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct MvVec3 {
    pub x: f32,
    pub y: f32,
    pub z: f32,
}

/// Unit quaternion, (x, y, z, w).
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MvQuat {
    pub x: f32,
    pub y: f32,
    pub z: f32,
    pub w: f32,
}

/// The chassis rigid body as the host has it, in world space. `position` is the centre of
/// mass (not the collider's centre or the actor origin); the body's frame is the car frame,
/// so `rotation` maps car axes (Y up, +Z forward, +X left) to world.
#[repr(C)]
#[derive(Clone, Copy, Debug)]
pub struct MvChassisState {
    pub size: u32,
    pub position: MvVec3,
    pub rotation: MvQuat,
    pub linvel: MvVec3,
    /// rad/s
    pub angvel: MvVec3,
}

#[repr(C)]
#[derive(Clone, Copy, Debug)]
pub struct MvInput {
    pub size: u32,
    /// 0..1
    pub throttle: f32,
    /// 0..1
    pub brake: f32,
    /// -1 (full right) .. 1 (full left)
    pub steer: f32,
    /// 0..1
    pub handbrake: f32,
    /// -1 shift down, 0 none, 1 shift up (manual gearboxes).
    pub shift: i32,
}

/// One wheel's suspension cast: a ray from `start` along `direction` for `length` metres.
/// A sphere sweep of `radius` works too: report the distance the ray would have, i.e. the
/// sweep distance plus `radius`.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub struct MvWheelQuery {
    pub size: u32,
    pub start: MvVec3,
    pub direction: MvVec3,
    pub length: f32,
    pub radius: f32,
}

/// What the host's cast for one wheel hit.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub struct MvWheelContact {
    pub size: u32,
    /// 0: no hit (the wheel hangs free); the other fields are ignored.
    pub hit: u32,
    pub position: MvVec3,
    /// Unit surface normal.
    pub normal: MvVec3,
    /// From the query's start, m.
    pub distance: f32,
    /// Surface id, one of `MV_SURFACE_*` (a stable table: never renumbered).
    pub surface: u32,
    /// Velocity of the hit body at the hit point (zero for static ground), m/s.
    pub velocity: MvVec3,
}

/// The step's result: apply `force` at `point` and `torque`, over the step's dt.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub struct MvStepResult {
    pub size: u32,
    /// N, world.
    pub force: MvVec3,
    /// N·m about the centre of mass, world.
    pub torque: MvVec3,
    /// The centre of mass at the start of the step.
    pub point: MvVec3,
    /// Internal substeps run (dt / (1/360 s), rounded up).
    pub substeps: u32,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub struct MvTelemetry {
    pub size: u32,
    pub rpm: f32,
    /// -1 reverse, 0 neutral, 1.. forward.
    pub gear: i32,
    /// Pedals as applied (in reverse the automatic swaps them).
    pub throttle: f32,
    pub brake: f32,
    /// m/s along the car's forward axis.
    pub speed: f32,
    pub wheel_count: u32,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub struct MvWheelTelemetry {
    pub size: u32,
    /// N
    pub load: f32,
    pub slip_ratio: f32,
    /// rad
    pub slip_angle: f32,
    /// °C, tread surface; 0 when the car spec has no tyre thermal model.
    pub temperature: f32,
    pub surface: u32,
    pub in_contact: u32,
    /// m, 0 = fully extended.
    pub compression: f32,
    /// rad/s
    pub spin_rate: f32,
    /// rad, positive = left.
    pub steer_angle: f32,
    /// rad, wrapped to [0, 2π), integrated per substep: the angle to draw the wheel at.
    pub spin_angle: f32,
}

/// A tyre's temperatures, wear and resulting grip. Since 1.2.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub struct MvTyreState {
    pub size: u32,
    /// °C, tread surface (0 without a thermal model).
    pub surface_temp: f32,
    /// °C, carcass (0 without a thermal model).
    pub core_temp: f32,
    /// 0 new .. 1 worn out (0 without a wear model).
    pub wear: f32,
    /// Grip factor from temperature and wear, 0..1 (1 without either model).
    pub grip: f32,
}

/// Assist levels (0 off, 1 low, 2 high) and which assists acted on the last substep.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub struct MvAssistState {
    pub size: u32,
    pub abs_level: u32,
    pub tcs_level: u32,
    pub esc_level: u32,
    /// 1 if ABS released a brake on the last substep.
    pub abs_active: u32,
    /// 1 if traction control cut the throttle.
    pub tcs_active: u32,
    /// 1 if stability control braked a wheel.
    pub esc_active: u32,
}

/// A wheel as the car spec describes it (static; read once to set up the wheel meshes).
#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub struct MvWheelDesc {
    pub size: u32,
    /// glTF node name (wheel_FL, wheel_FR, ...), NUL-terminated, at most 31 bytes.
    pub name: [c_char; 32],
    /// Hub centre at suspension rest length, relative to the centre of mass, car frame, m.
    pub position: MvVec3,
    /// m
    pub radius: f32,
    /// m
    pub width: f32,
    /// 0 front, 1 rear.
    pub axle: u32,
    /// 1 if the wheel steers.
    pub steer: u32,
    /// 1 if the engine drives it.
    pub drive: u32,
    /// 1 if the handbrake acts on it.
    pub handbrake: u32,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub struct MvMassProperties {
    pub size: u32,
    /// kg
    pub mass: f32,
    /// Principal moments in the car frame, kg·m², about the centre of mass.
    pub inertia: MvVec3,
    /// Chassis collision box half extents in the car frame, m.
    pub half_extents: MvVec3,
    /// The box's centre relative to the centre of mass, car frame, m (usually above it: the
    /// centre of mass sits low). Build the collider here and put the body's centre of mass
    /// at the body origin.
    pub collider_offset: MvVec3,
}

/// A car: the vehicle model in forces-only mode. Opaque to the host.
pub struct MvVehicle {
    sim: ForcesOnly,
    error: String,
}

fn v3(v: MvVec3) -> Vec3 {
    Vec3::new(v.x, v.y, v.z)
}

fn mv3(v: Vec3) -> MvVec3 {
    MvVec3 { x: v.x, y: v.y, z: v.z }
}

fn chassis(s: &MvChassisState) -> ChassisState {
    let q = s.rotation;
    ChassisState {
        position: v3(s.position),
        rotation: Quat { x: q.x, y: q.y, z: q.z, w: q.w },
        linvel: v3(s.linvel),
        angvel: v3(s.angvel),
    }
}

/// Runs `f`, turning a panic into `MV_ERR_PANIC`.
pub fn guard(f: impl FnOnce() -> i32) -> i32 {
    catch_unwind(AssertUnwindSafe(f)).unwrap_or(MV_ERR_PANIC)
}

/// Checks a struct's leading size field.
fn sized<T>(size: u32) -> Result<(), i32> {
    if size as usize == size_of::<T>() { Ok(()) } else { Err(MV_ERR_SIZE) }
}

macro_rules! tri {
    ($e:expr) => {
        match $e {
            Ok(v) => v,
            Err(code) => return code,
        }
    };
}

unsafe fn handle<'a>(h: *mut MvVehicle) -> Result<&'a mut MvVehicle, i32> {
    unsafe { h.as_mut() }.ok_or(MV_ERR_NULL)
}

/// The ABI version this library implements (`MV_ABI_VERSION`). Check it before anything else.
#[unsafe(no_mangle)]
pub extern "C" fn mv_abi_version() -> u32 {
    MV_ABI_VERSION
}

/// The minor version within `MV_ABI_VERSION` (`MV_ABI_MINOR`): which additive exports exist.
#[unsafe(no_mangle)]
pub extern "C" fn mv_abi_minor() -> u32 {
    MV_ABI_MINOR
}

/// Creates a car from its spec JSON (UTF-8, `len` bytes, no terminator needed).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn mv_vehicle_create(spec_json: *const u8, len: usize, out: *mut *mut MvVehicle) -> i32 {
    guard(|| {
        if spec_json.is_null() || out.is_null() {
            return MV_ERR_NULL;
        }
        let bytes = unsafe { core::slice::from_raw_parts(spec_json, len) };
        let Ok(text) = core::str::from_utf8(bytes) else { return MV_ERR_SPEC };
        match CarSpec::from_json(text) {
            Ok(spec) => {
                let v = Box::new(MvVehicle { sim: ForcesOnly::new(spec), error: String::new() });
                unsafe { *out = Box::into_raw(v) };
                MV_OK
            }
            Err(_) => MV_ERR_SPEC,
        }
    })
}

/// Frees a car. Null is allowed.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn mv_vehicle_destroy(h: *mut MvVehicle) -> i32 {
    guard(|| {
        if !h.is_null() {
            drop(unsafe { Box::from_raw(h) });
        }
        MV_OK
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn mv_vehicle_wheel_count(h: *mut MvVehicle, out: *mut u32) -> i32 {
    guard(|| {
        let v = tri!(unsafe { handle(h) });
        let Some(out) = (unsafe { out.as_mut() }) else { return MV_ERR_NULL };
        *out = v.sim.wheel_count() as u32;
        MV_OK
    })
}

/// Mass and principal inertia the model assumes; give the host's body the same.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn mv_vehicle_mass_properties(h: *mut MvVehicle, out: *mut MvMassProperties) -> i32 {
    guard(|| {
        let v = tri!(unsafe { handle(h) });
        let Some(out) = (unsafe { out.as_mut() }) else { return MV_ERR_NULL };
        tri!(sized::<MvMassProperties>(out.size));
        out.mass = v.sim.mass;
        out.inertia = mv3(v.sim.inertia);
        let c = &v.sim.vehicle.spec.chassis;
        out.half_extents = MvVec3 { x: c.half_extents[0], y: c.half_extents[1], z: c.half_extents[2] };
        out.collider_offset = MvVec3 { x: c.offset[0], y: c.offset[1], z: c.offset[2] };
        MV_OK
    })
}

/// Wheel `index`'s static description (name, hub position, size, flags).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn mv_vehicle_wheel_desc(h: *mut MvVehicle, index: u32, out: *mut MvWheelDesc) -> i32 {
    guard(|| {
        let v = tri!(unsafe { handle(h) });
        let Some(out) = (unsafe { out.as_mut() }) else { return MV_ERR_NULL };
        tri!(sized::<MvWheelDesc>(out.size));
        let Some(w) = v.sim.vehicle.spec.wheels.get(index as usize) else {
            "wheel index out of range".clone_into(&mut v.error);
            return MV_ERR_ARG;
        };
        // Spec validation keeps names to 31 bytes with no NUL.
        out.name = [0; 32];
        for (o, b) in out.name.iter_mut().zip(w.name.bytes().take(31)) {
            *o = b as c_char;
        }
        out.position = MvVec3 { x: w.position[0], y: w.position[1], z: w.position[2] };
        out.radius = w.radius;
        out.width = w.width;
        out.axle = w.axle as u32;
        out.steer = w.steer as u32;
        out.drive = w.drive as u32;
        out.handbrake = w.handbrake as u32;
        MV_OK
    })
}

/// Teleport or respawn. The host moves its body to `pose` itself; the model zeroes wheel
/// spin, suspension compression, slip and steering, clears shift timers, puts the gearbox in
/// 1st and forgets the previous contacts. Input is neutral until the next `set_input`;
/// gravity and weather are kept.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn mv_vehicle_reset(h: *mut MvVehicle, pose: *const MvChassisState) -> i32 {
    guard(|| {
        let v = tri!(unsafe { handle(h) });
        let Some(p) = (unsafe { pose.as_ref() }) else { return MV_ERR_NULL };
        tri!(sized::<MvChassisState>(p.size));
        let s = chassis(p);
        let r = s.rotation;
        if ![s.position.x, s.position.y, s.position.z, r.x, r.y, r.z, r.w].iter().all(|c| c.is_finite()) {
            "pose must be finite".clone_into(&mut v.error);
            return MV_ERR_ARG;
        }
        v.sim.reset(&s);
        MV_OK
    })
}

/// Weather for the whole car: `wetness` 0 (dry) to 1 (standing water) lowers grip by each
/// surface's wet loss; `air_density` in kg/m³ sets drag and downforce (0 = sea level, 1.225).
/// Default 0 and 0. Kept across `mv_vehicle_reset`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn mv_vehicle_set_weather(h: *mut MvVehicle, wetness: f32, air_density: f32) -> i32 {
    guard(|| {
        let v = tri!(unsafe { handle(h) });
        if !(0.0..=1.0).contains(&wetness) || !air_density.is_finite() || air_density < 0.0 {
            "wetness must be in [0, 1] and air_density finite and not negative".clone_into(&mut v.error);
            return MV_ERR_ARG;
        }
        v.sim.vehicle.weather = vehicle::Weather { wetness, air_density };
        MV_OK
    })
}

/// Sets the driver assists: ABS, traction control and stability control, each 0 (off),
/// 1 (low) or 2 (high). They start from the car spec's `assists` block and are kept across
/// `mv_vehicle_reset`. Since 1.1.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn mv_vehicle_set_assists(h: *mut MvVehicle, abs: u32, tcs: u32, esc: u32) -> i32 {
    guard(|| {
        let v = tri!(unsafe { handle(h) });
        let (Some(abs), Some(tcs), Some(esc)) = (
            vehicle::AssistLevel::from_id(abs),
            vehicle::AssistLevel::from_id(tcs),
            vehicle::AssistLevel::from_id(esc),
        ) else {
            "assist levels are 0 (off), 1 (low) or 2 (high)".clone_into(&mut v.error);
            return MV_ERR_ARG;
        };
        v.sim.vehicle.assists.levels = vehicle::AssistLevels { abs, tcs, esc };
        MV_OK
    })
}

/// The assist levels and which assists acted on the last substep (HUD lights). Since 1.1.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn mv_vehicle_assist_state(h: *mut MvVehicle, out: *mut MvAssistState) -> i32 {
    guard(|| {
        let v = tri!(unsafe { handle(h) });
        let Some(out) = (unsafe { out.as_mut() }) else { return MV_ERR_NULL };
        tri!(sized::<MvAssistState>(out.size));
        let a = &v.sim.vehicle.assists;
        out.abs_level = a.levels.abs as u32;
        out.tcs_level = a.levels.tcs as u32;
        out.esc_level = a.levels.esc as u32;
        out.abs_active = a.active.abs as u32;
        out.tcs_active = a.active.tcs as u32;
        out.esc_active = a.active.esc as u32;
        MV_OK
    })
}

/// Each tyre's temperatures, wear and grip factor, in wheel order. `tyres` holds `capacity`
/// elements with their `size` set. Since 1.2.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn mv_vehicle_tyre_state(h: *mut MvVehicle, tyres: *mut MvTyreState, capacity: u32) -> i32 {
    guard(|| {
        let v = tri!(unsafe { handle(h) });
        if tyres.is_null() {
            return MV_ERR_NULL;
        }
        let veh = &v.sim.vehicle;
        if (capacity as usize) < veh.wheels.len() {
            return MV_ERR_CAPACITY;
        }
        let out = unsafe { core::slice::from_raw_parts_mut(tyres, veh.wheels.len()) };
        if out.iter().any(|t| sized::<MvTyreState>(t.size).is_err()) {
            return MV_ERR_SIZE;
        }
        let spec = &veh.spec.tyre;
        for (o, w) in out.iter_mut().zip(&veh.wheels) {
            o.surface_temp = w.tyre.surface_temp;
            o.core_temp = w.tyre.core_temp;
            o.wear = w.tyre.wear;
            o.grip = spec.thermal.map_or(1.0, |t| t.grip(&w.tyre)) * spec.wear.map_or(1.0, |t| t.grip(&w.tyre));
        }
        MV_OK
    })
}

/// New tyres at ambient temperature (a pit stop). `mv_vehicle_reset` keeps temperatures
/// and wear: a respawned car still has the same tyres. Since 1.2.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn mv_vehicle_fit_tyres(h: *mut MvVehicle) -> i32 {
    guard(|| {
        let v = tri!(unsafe { handle(h) });
        v.sim.vehicle.fit_new_tyres();
        MV_OK
    })
}

/// Gravity for the model's prediction between substeps (default 0, -9.81, 0).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn mv_vehicle_set_gravity(h: *mut MvVehicle, gravity: MvVec3) -> i32 {
    guard(|| {
        let v = tri!(unsafe { handle(h) });
        v.sim.gravity = v3(gravity);
        MV_OK
    })
}

/// The driver's input, used from the next step on (quantised as for the network).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn mv_vehicle_set_input(h: *mut MvVehicle, input: *const MvInput) -> i32 {
    guard(|| {
        let v = tri!(unsafe { handle(h) });
        let Some(i) = (unsafe { input.as_ref() }) else { return MV_ERR_NULL };
        tri!(sized::<MvInput>(i.size));
        v.sim.input = DriverInput {
            throttle: i.throttle,
            brake: i.brake,
            steer: i.steer,
            handbrake: i.handbrake,
            shift: i.shift.clamp(-1, 1) as i8,
        }
        .quantized();
        MV_OK
    })
}

/// Phase one: writes each wheel's cast for this chassis state into `out` (set each
/// element's `size` first). `count` receives the wheel count, also on `MV_ERR_CAPACITY`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn mv_vehicle_wheel_queries(
    h: *mut MvVehicle,
    state: *const MvChassisState,
    out: *mut MvWheelQuery,
    capacity: u32,
    count: *mut u32,
) -> i32 {
    guard(|| {
        let v = tri!(unsafe { handle(h) });
        let (Some(s), Some(count)) = (unsafe { state.as_ref() }, unsafe { count.as_mut() }) else {
            return MV_ERR_NULL;
        };
        tri!(sized::<MvChassisState>(s.size));
        let n = v.sim.wheel_count();
        *count = n as u32;
        if (capacity as usize) < n {
            return MV_ERR_CAPACITY;
        }
        if out.is_null() {
            return MV_ERR_NULL;
        }
        let out = unsafe { core::slice::from_raw_parts_mut(out, n) };
        if out.iter().any(|q| sized::<MvWheelQuery>(q.size).is_err()) {
            return MV_ERR_SIZE;
        }
        for (o, r) in out.iter_mut().zip(v.sim.wheel_queries(&chassis(s))) {
            o.start = mv3(r.origin);
            o.direction = mv3(r.dir);
            o.length = r.length;
            o.radius = r.radius;
        }
        MV_OK
    })
}

/// Phase two: the hits for the queries, in wheel order (`count` at most the wheel count;
/// wheels past it hang free).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn mv_vehicle_set_contacts(
    h: *mut MvVehicle,
    contacts: *const MvWheelContact,
    count: u32,
) -> i32 {
    guard(|| {
        let v = tri!(unsafe { handle(h) });
        let n = v.sim.wheel_count();
        if count as usize > n {
            return MV_ERR_ARG;
        }
        if count > 0 && contacts.is_null() {
            return MV_ERR_NULL;
        }
        let given = if count == 0 { &[][..] } else { unsafe { core::slice::from_raw_parts(contacts, count as usize) } };
        if given.iter().any(|c| sized::<MvWheelContact>(c.size).is_err()) {
            return MV_ERR_SIZE;
        }
        // Copied into a fixed array: no allocation.
        let mut buf = [Contact::default(); vehicle::MAX_WHEELS];
        for (b, c) in buf.iter_mut().zip(given) {
            *b = Contact {
                hit: c.hit != 0,
                position: v3(c.position),
                normal: v3(c.normal),
                distance: c.distance,
                surface: c.surface.min(255) as u8,
                velocity: v3(c.velocity),
            };
        }
        v.sim.set_contacts(&buf[..given.len()]);
        MV_OK
    })
}

/// Advances the car by `dt` seconds (any fixed dt; substepped inside) from `state`, and
/// writes the force and torque for the host to apply over that dt.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn mv_vehicle_step(
    h: *mut MvVehicle,
    state: *const MvChassisState,
    dt: f32,
    out: *mut MvStepResult,
) -> i32 {
    guard(|| {
        let v = tri!(unsafe { handle(h) });
        let (Some(s), Some(out)) = (unsafe { state.as_ref() }, unsafe { out.as_mut() }) else {
            return MV_ERR_NULL;
        };
        tri!(sized::<MvChassisState>(s.size));
        tri!(sized::<MvStepResult>(out.size));
        if !dt.is_finite() || dt < 0.0 {
            "dt must be finite and not negative".clone_into(&mut v.error);
            return MV_ERR_ARG;
        }
        let r = v.sim.step(&chassis(s), dt);
        out.force = mv3(r.force);
        out.torque = mv3(r.torque);
        out.point = mv3(r.point);
        out.substeps = r.substeps;
        MV_OK
    })
}

/// Drivetrain and per-wheel state after the last step. `wheels` may be null; otherwise it
/// holds `capacity` elements with their `size` set.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn mv_vehicle_telemetry(
    h: *mut MvVehicle,
    out: *mut MvTelemetry,
    wheels: *mut MvWheelTelemetry,
    capacity: u32,
) -> i32 {
    guard(|| {
        let v = tri!(unsafe { handle(h) });
        let Some(out) = (unsafe { out.as_mut() }) else { return MV_ERR_NULL };
        tri!(sized::<MvTelemetry>(out.size));
        let veh = &v.sim.vehicle;
        let d = &veh.drivetrain;
        out.rpm = d.rpm;
        out.gear = d.gear as i32;
        out.throttle = d.throttle;
        out.brake = d.brake;
        out.speed = d.speed;
        out.wheel_count = veh.wheels.len() as u32;
        if wheels.is_null() {
            return MV_OK;
        }
        if (capacity as usize) < veh.wheels.len() {
            return MV_ERR_CAPACITY;
        }
        let ws = unsafe { core::slice::from_raw_parts_mut(wheels, veh.wheels.len()) };
        if ws.iter().any(|w| sized::<MvWheelTelemetry>(w.size).is_err()) {
            return MV_ERR_SIZE;
        }
        for (o, w) in ws.iter_mut().zip(&veh.wheels) {
            o.load = w.load;
            o.slip_ratio = w.slip_ratio;
            o.slip_angle = w.slip_angle;
            o.temperature = w.tyre.surface_temp;
            o.surface = w.surface as u32;
            o.in_contact = w.in_contact as u32;
            o.compression = w.compression;
            o.spin_rate = w.spin_rate;
            o.steer_angle = w.steer_angle;
            o.spin_angle = w.spin_angle;
        }
        MV_OK
    })
}

/// Copies the handle's last error message (UTF-8, NUL-terminated, truncated to `capacity`).
/// Returns the full message length in bytes (0 if none), or a negative status.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn mv_vehicle_last_error(h: *mut MvVehicle, buf: *mut c_char, capacity: usize) -> i32 {
    guard(|| {
        let v = tri!(unsafe { handle(h) });
        let msg = v.error.as_bytes();
        if !buf.is_null() && capacity > 0 {
            let n = msg.len().min(capacity - 1);
            unsafe {
                core::ptr::copy_nonoverlapping(msg.as_ptr(), buf.cast::<u8>(), n);
                *buf.add(n) = 0;
            }
        }
        msg.len() as i32
    })
}

fn conv3(f: fn([f64; 3]) -> [f64; 3], v: MvVec3) -> MvVec3 {
    let [x, y, z] = coords::f32x3(f, [v.x, v.y, v.z]);
    MvVec3 { x, y, z }
}

/// Position, Meridian (m) to Unreal (cm).
#[unsafe(no_mangle)]
pub extern "C" fn mv_ue_position(v: MvVec3) -> MvVec3 {
    conv3(coords::position_to_ue, v)
}

/// Position, Unreal (cm) to Meridian (m).
#[unsafe(no_mangle)]
pub extern "C" fn mv_ue_position_from(v: MvVec3) -> MvVec3 {
    conv3(coords::position_from_ue, v)
}

/// Unit direction or normal, Meridian to Unreal.
#[unsafe(no_mangle)]
pub extern "C" fn mv_ue_direction(v: MvVec3) -> MvVec3 {
    conv3(coords::direction_to_ue, v)
}

/// Unit direction or normal, Unreal to Meridian.
#[unsafe(no_mangle)]
pub extern "C" fn mv_ue_direction_from(v: MvVec3) -> MvVec3 {
    conv3(coords::direction_from_ue, v)
}

/// Linear velocity or force, Meridian (m/s, N) to Unreal (cm/s, kg·cm/s²).
#[unsafe(no_mangle)]
pub extern "C" fn mv_ue_velocity(v: MvVec3) -> MvVec3 {
    conv3(coords::velocity_to_ue, v)
}

/// Linear velocity or force, Unreal to Meridian.
#[unsafe(no_mangle)]
pub extern "C" fn mv_ue_velocity_from(v: MvVec3) -> MvVec3 {
    conv3(coords::velocity_from_ue, v)
}

/// Angular velocity, rad/s, Meridian to Unreal.
#[unsafe(no_mangle)]
pub extern "C" fn mv_ue_angular_velocity(v: MvVec3) -> MvVec3 {
    conv3(coords::angular_velocity_to_ue, v)
}

/// Angular velocity, rad/s, Unreal to Meridian.
#[unsafe(no_mangle)]
pub extern "C" fn mv_ue_angular_velocity_from(v: MvVec3) -> MvVec3 {
    conv3(coords::angular_velocity_from_ue, v)
}

/// Torque, Meridian (N·m) to Unreal (kg·cm²/s²).
#[unsafe(no_mangle)]
pub extern "C" fn mv_ue_torque(v: MvVec3) -> MvVec3 {
    conv3(coords::torque_to_ue, v)
}

/// Torque, Unreal to Meridian.
#[unsafe(no_mangle)]
pub extern "C" fn mv_ue_torque_from(v: MvVec3) -> MvVec3 {
    conv3(coords::torque_from_ue, v)
}

/// Principal moments of inertia, Meridian (kg·m²) to Unreal (kg·cm²): a permutation of the
/// diagonal, no sign change.
#[unsafe(no_mangle)]
pub extern "C" fn mv_ue_inertia(v: MvVec3) -> MvVec3 {
    conv3(coords::inertia_to_ue, v)
}

/// Principal moments of inertia, Unreal to Meridian.
#[unsafe(no_mangle)]
pub extern "C" fn mv_ue_inertia_from(v: MvVec3) -> MvVec3 {
    conv3(coords::inertia_from_ue, v)
}

/// Rotation, Meridian to Unreal (both (x, y, z, w)).
#[unsafe(no_mangle)]
pub extern "C" fn mv_ue_quat(q: MvQuat) -> MvQuat {
    let [x, y, z, w] = coords::f32x4(coords::quat_to_ue, [q.x, q.y, q.z, q.w]);
    MvQuat { x, y, z, w }
}

/// Rotation, Unreal to Meridian.
#[unsafe(no_mangle)]
pub extern "C" fn mv_ue_quat_from(q: MvQuat) -> MvQuat {
    let [x, y, z, w] = coords::f32x4(coords::quat_from_ue, [q.x, q.y, q.z, q.w]);
    MvQuat { x, y, z, w }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn panics_become_status_codes() {
        assert_eq!(guard(|| panic!("boom")), MV_ERR_PANIC);
        assert_eq!(guard(|| MV_OK), MV_OK);
    }

    #[test]
    fn structs_have_their_documented_sizes() {
        assert_eq!(size_of::<MvChassisState>(), 4 + 12 + 16 + 12 + 12);
        assert_eq!(size_of::<MvWheelContact>(), 4 + 4 + 12 + 12 + 4 + 4 + 12);
        assert_eq!(size_of::<MvStepResult>(), 4 + 36 + 4);
        assert_eq!(size_of::<MvMassProperties>(), 4 + 4 + 36);
        assert_eq!(size_of::<MvAssistState>(), 7 * 4);
        assert_eq!(size_of::<MvTyreState>(), 5 * 4);
        assert_eq!(size_of::<MvWheelTelemetry>(), 4 + 10 * 4);
        assert_eq!(size_of::<MvWheelDesc>(), 4 + 32 + 12 + 4 * 6);
        assert_eq!(MV_MAX_WHEELS as usize, vehicle::MAX_WHEELS);
    }

    #[test]
    fn surface_ids_are_the_stable_table() {
        use vehicle::Surface;
        let table = [
            (MV_SURFACE_ASPHALT, Surface::Asphalt),
            (MV_SURFACE_CONCRETE, Surface::Concrete),
            (MV_SURFACE_COBBLES, Surface::Cobbles),
            (MV_SURFACE_GRAVEL, Surface::Gravel),
            (MV_SURFACE_DIRT, Surface::Dirt),
            (MV_SURFACE_GRASS, Surface::Grass),
            (MV_SURFACE_SAND, Surface::Sand),
            (MV_SURFACE_SNOW, Surface::Snow),
            (MV_SURFACE_ICE, Surface::Ice),
            (MV_SURFACE_KERB, Surface::Kerb),
            (MV_SURFACE_FOREST_FLOOR, Surface::ForestFloor),
        ];
        for (i, (id, surface)) in table.into_iter().enumerate() {
            assert_eq!(id as usize, i);
            assert_eq!(surface as u32, id);
            assert_eq!(Surface::from_id(id as u8), surface);
        }
    }
}
