//! The one place that converts between Meridian Drive's frame and Unreal Engine's.
//!
//! Ours: right-handed, Y up, +Z forward, +X left, metres (glTF). The world uses the same
//! axes (the importer puts east at +X and south at +Z), so a car with no yaw faces south.
//! Unreal: left-handed, Z up, X forward, Y right, centimetres. In a world exported to Unreal,
//! +X is therefore south and +Y west.
//!
//! The axis map is `ue = (z, -x, y)`: forward to forward, left to -right, up to up. It has
//! determinant -1 (it flips handedness), which is what makes pseudovectors (angular
//! velocity, torque) and quaternion axes pick up a sign. `vectors.json` holds test vectors
//! that the TypeScript side (world-import's Unreal export) checks against too.

/// Centimetres per metre.
pub const UE_SCALE: f64 = 100.0;

/// The axis map alone (no scale): ours to Unreal.
#[inline]
pub fn map_axes(v: [f64; 3]) -> [f64; 3] {
    [v[2], -v[0], v[1]]
}

/// The inverse axis map: Unreal to ours.
#[inline]
pub fn unmap_axes(u: [f64; 3]) -> [f64; 3] {
    [-u[1], u[2], u[0]]
}

/// A position (or displacement), metres to centimetres.
pub fn position_to_ue(p: [f64; 3]) -> [f64; 3] {
    map_axes(p).map(|c| c * UE_SCALE)
}

pub fn position_from_ue(u: [f64; 3]) -> [f64; 3] {
    unmap_axes(u).map(|c| c / UE_SCALE)
}

/// A unit direction or normal: axes only.
pub fn direction_to_ue(d: [f64; 3]) -> [f64; 3] {
    map_axes(d)
}

pub fn direction_from_ue(d: [f64; 3]) -> [f64; 3] {
    unmap_axes(d)
}

/// Linear velocity, m/s to cm/s (and force, N to kg·cm/s², the same factor).
pub fn velocity_to_ue(v: [f64; 3]) -> [f64; 3] {
    position_to_ue(v)
}

pub fn velocity_from_ue(u: [f64; 3]) -> [f64; 3] {
    position_from_ue(u)
}

/// Angular velocity (rad/s, a pseudovector): the axis map and a sign flip for handedness.
/// Unreal's physics also uses rad/s; Blueprint "deg/s" values need a separate conversion.
pub fn angular_velocity_to_ue(w: [f64; 3]) -> [f64; 3] {
    map_axes(w).map(|c| -c)
}

pub fn angular_velocity_from_ue(u: [f64; 3]) -> [f64; 3] {
    unmap_axes(u).map(|c| -c)
}

/// Torque, N·m to kg·cm²/s²: a pseudovector like angular velocity, scaled by 100².
pub fn torque_to_ue(t: [f64; 3]) -> [f64; 3] {
    angular_velocity_to_ue(t).map(|c| c * UE_SCALE * UE_SCALE)
}

pub fn torque_from_ue(u: [f64; 3]) -> [f64; 3] {
    angular_velocity_from_ue(u).map(|c| c / (UE_SCALE * UE_SCALE))
}

/// Principal moments of inertia, kg·m² to kg·cm²: a permutation of the diagonal (moments
/// are magnitudes about an axis, so the handedness flip changes no sign), scaled by 100².
pub fn inertia_to_ue(i: [f64; 3]) -> [f64; 3] {
    map_axes(i).map(|c| c.abs() * UE_SCALE * UE_SCALE)
}

pub fn inertia_from_ue(u: [f64; 3]) -> [f64; 3] {
    unmap_axes(u).map(|c| c.abs() / (UE_SCALE * UE_SCALE))
}

/// A rotation as a unit quaternion `[x, y, z, w]` (Unreal's FQuat order). The rotated frame
/// maps across, so `rotate(q_ue, to_ue(v)) == to_ue(rotate(q, v))`.
pub fn quat_to_ue(q: [f64; 4]) -> [f64; 4] {
    let v = map_axes([q[0], q[1], q[2]]);
    [-v[0], -v[1], -v[2], q[3]]
}

pub fn quat_from_ue(u: [f64; 4]) -> [f64; 4] {
    let v = unmap_axes([u[0], u[1], u[2]]);
    [-v[0], -v[1], -v[2], u[3]]
}

/// f32 conveniences for the FFI.
pub fn f32x3(f: fn([f64; 3]) -> [f64; 3], v: [f32; 3]) -> [f32; 3] {
    f(v.map(f64::from)).map(|c| c as f32)
}

pub fn f32x4(f: fn([f64; 4]) -> [f64; 4], v: [f32; 4]) -> [f32; 4] {
    f(v.map(f64::from)).map(|c| c as f32)
}

#[cfg(test)]
mod tests;
