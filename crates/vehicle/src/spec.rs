use serde::{Deserialize, Serialize};

/// The car-file schema this crate reads and writes. Files carry it as `schema_version`;
/// older files are stepped up by `migrate`, newer ones are rejected.
pub const CAR_SCHEMA_VERSION: u32 = 1;

/// Most wheels a car may have (the model's fixed per-wheel buffers, and the FFI's).
pub const MAX_WHEELS: usize = 8;

/// Longest wheel name in bytes (the FFI's fixed name buffer holds it plus a NUL).
pub const MAX_WHEEL_NAME: usize = 31;

/// A car's data file: everything the vehicle model needs, in SI units, in the car's local
/// frame (Y up, +Z forward, +X left: the glTF convention, so wheel positions can be read
/// straight off the `wheel_FL`.. nodes of the model). The origin is the centre of mass.
///
/// `overrides` holds per-engine extras (for example an `unreal` block for the Unreal
/// project's Chaos vehicle); this crate ignores it.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CarSpec {
    /// Always `CAR_SCHEMA_VERSION` once loaded.
    #[serde(default = "current_schema")]
    pub schema_version: u32,
    pub id: String,
    pub name: String,
    /// kg
    pub mass: f32,
    pub chassis: ChassisSpec,
    pub wheels: Vec<WheelSpec>,
    pub steering: SteeringSpec,
    pub engine: EngineSpec,
    pub gearbox: GearboxSpec,
    pub brakes: BrakeSpec,
    pub tyre: TyreSpec,
    #[serde(default)]
    pub aero: AeroSpec,
    /// N/m of compression difference, per axle (front, rear).
    #[serde(default)]
    pub anti_roll: [f32; 2],
    /// Axle and centre differentials (open everywhere if missing).
    #[serde(default)]
    pub differentials: crate::DifferentialSpec,
    /// Driver assists the car ships with (all off if missing); changeable at runtime.
    #[serde(default)]
    pub assists: crate::AssistLevels,
    #[serde(default)]
    pub overrides: serde_json::Map<String, serde_json::Value>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ChassisSpec {
    /// Collision box half extents, m.
    pub half_extents: [f32; 3],
    /// Box centre relative to the centre of mass, m (usually above it).
    #[serde(default)]
    pub offset: [f32; 3],
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WheelSpec {
    /// Node name in the glTF model: wheel_FL, wheel_FR, wheel_RL, wheel_RR, ...
    pub name: String,
    /// Wheel centre at rest length, relative to the centre of mass, m.
    pub position: [f32; 3],
    /// 0 front, 1 rear
    pub axle: u8,
    pub radius: f32,
    #[serde(default = "default_width")]
    pub width: f32,
    /// kg m^2 (wheel + tyre + brake disc)
    #[serde(default = "default_wheel_inertia")]
    pub inertia: f32,
    pub steer: bool,
    pub drive: bool,
    #[serde(default)]
    pub handbrake: bool,
    /// Share of the total brake torque on this wheel, 0..1.
    pub brake_share: f32,
    pub suspension: SuspensionSpec,
}

fn default_width() -> f32 {
    0.225
}
fn default_wheel_inertia() -> f32 {
    1.2
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SuspensionSpec {
    /// Travel from fully extended to the rest position, m.
    pub rest_length: f32,
    /// N/m
    pub stiffness: f32,
    /// N s/m
    pub damping: f32,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SteeringSpec {
    pub max_angle_deg: f32,
    /// How fast the wheels turn, degrees per second.
    pub rate_deg_s: f32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EngineSpec {
    pub idle_rpm: f32,
    pub redline_rpm: f32,
    /// (rpm, N m) points, rpm ascending.
    pub torque_curve: Vec<[f32; 2]>,
    /// Drag torque at redline with the throttle closed, N m.
    #[serde(default = "default_engine_brake")]
    pub engine_brake: f32,
}

fn default_engine_brake() -> f32 {
    60.0
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GearboxSpec {
    pub ratios: Vec<f32>,
    pub reverse: f32,
    pub final_drive: f32,
    #[serde(default = "default_efficiency")]
    pub efficiency: f32,
    pub automatic: bool,
    pub upshift_rpm: f32,
    pub downshift_rpm: f32,
    /// Seconds without drive during a shift.
    #[serde(default = "default_shift_time")]
    pub shift_time: f32,
}

fn default_efficiency() -> f32 {
    0.9
}
fn default_shift_time() -> f32 {
    0.15
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BrakeSpec {
    /// Total brake torque at full pedal, N m.
    pub max_torque: f32,
    /// Torque on each handbrake wheel, N m.
    pub handbrake_torque: f32,
}

/// Pacejka "magic formula" coefficients for one direction.
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MagicFormula {
    pub b: f32,
    pub c: f32,
    pub d: f32,
    pub e: f32,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TyreSpec {
    /// Peak friction coefficient on dry asphalt.
    pub mu: f32,
    pub longitudinal: MagicFormula,
    pub lateral: MagicFormula,
    /// Load sensitivity k: μ falls by k per unit of load above `nominal_load` (0 = off).
    #[serde(default, skip_serializing_if = "is_zero")]
    pub load_sensitivity: f32,
    /// N; the load at which μ is `mu`. Missing: the car's weight shared by its wheels.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nominal_load: Option<f32>,
    /// Two-node tyre temperature model (off if missing).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thermal: Option<crate::TyreThermal>,
    /// Tread wear (off if missing).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wear: Option<crate::TyreWear>,
}

fn is_zero(v: &f32) -> bool {
    *v == 0.0
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AeroSpec {
    /// Drag coefficient times frontal area, m^2.
    pub drag_area: f32,
    /// Downforce coefficient times area, m^2.
    pub downforce_area: f32,
}

impl CarSpec {
    pub fn from_json(json: &str) -> Result<CarSpec, String> {
        let doc: serde_json::Value = serde_json::from_str(json).map_err(|e| e.to_string())?;
        let doc = migrate(doc)?;
        let spec: CarSpec = serde_json::from_value(doc).map_err(|e| e.to_string())?;
        spec.validate()?;
        Ok(spec)
    }

    pub fn validate(&self) -> Result<(), String> {
        if self.mass <= 0.0 {
            return Err("mass must be positive".into());
        }
        if self.wheels.is_empty() {
            return Err("a car needs wheels".into());
        }
        if self.wheels.len() > MAX_WHEELS {
            return Err(format!("a car has at most {MAX_WHEELS} wheels, this one has {}", self.wheels.len()));
        }
        if !self.wheels.iter().any(|w| w.drive) {
            return Err("no driven wheel".into());
        }
        if self.gearbox.ratios.is_empty() {
            return Err("gearbox has no forward gears".into());
        }
        if self.engine.torque_curve.len() < 2 || self.engine.torque_curve.windows(2).any(|w| w[1][0] <= w[0][0]) {
            return Err("torque_curve needs two or more points with rising rpm".into());
        }
        let t = &self.tyre;
        if !(0.0..1.0).contains(&t.load_sensitivity) || t.nominal_load.is_some_and(|n| n <= 0.0) {
            return Err("tyre.load_sensitivity must be in 0..1 and nominal_load positive".into());
        }
        if let Some(th) = &t.thermal
            && (th.window <= 0.0 || th.surface_capacity <= 0.0 || th.core_capacity <= 0.0)
        {
            return Err("tyre.thermal window and capacities must be positive".into());
        }
        if let Some(w) = &t.wear
            && (w.rate < 0.0 || !(0.0..=1.0).contains(&w.grip_loss))
        {
            return Err("tyre.wear rate must not be negative and grip_loss must be in 0..1".into());
        }
        let d = &self.differentials;
        for kind in [d.front, d.rear, d.centre] {
            kind.validate()?;
        }
        if let Some(s) = d.front_share
            && !(0.0..=1.0).contains(&s)
        {
            return Err("differentials.front_share must be in 0..1".into());
        }
        for w in &self.wheels {
            if w.name.is_empty() || w.name.len() > MAX_WHEEL_NAME || w.name.contains('\0') {
                return Err(format!("wheel name {:?} must be 1 to {MAX_WHEEL_NAME} bytes with no NUL", w.name));
            }
            if w.radius <= 0.0 || w.suspension.rest_length <= 0.0 {
                return Err(format!("{}: radius and rest_length must be positive", w.name));
            }
            if w.axle > 1 {
                return Err(format!("{}: axle must be 0 (front) or 1 (rear)", w.name));
            }
        }
        Ok(())
    }
}

fn current_schema() -> u32 {
    CAR_SCHEMA_VERSION
}

/// Steps a car file up to `CAR_SCHEMA_VERSION`. Files from before versioning (no
/// `schema_version`) are version 0, which is version 1 without the field.
pub fn migrate(mut doc: serde_json::Value) -> Result<serde_json::Value, String> {
    let obj = doc.as_object_mut().ok_or("a car file is a JSON object")?;
    let mut version = match obj.get("schema_version") {
        None => 0,
        Some(v) => {
            v.as_u64().and_then(|v| u32::try_from(v).ok()).ok_or("schema_version must be a non-negative integer")?
        }
    };
    if version > CAR_SCHEMA_VERSION {
        return Err(format!(
            "car file schema_version {version} is newer than this build ({CAR_SCHEMA_VERSION}): update the game"
        ));
    }
    while version < CAR_SCHEMA_VERSION {
        // 0 -> 1: the field itself.
        version += 1;
    }
    obj.insert("schema_version".into(), version.into());
    Ok(doc)
}
