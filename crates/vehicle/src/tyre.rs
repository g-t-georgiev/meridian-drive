//! Tyre grip beyond the magic formula: load sensitivity, temperature and wear.
//!
//! - **Load sensitivity.** Rubber's friction coefficient falls as the load rises, so the
//!   most grip a tyre gives grows less than linearly with load. This is why weight transfer
//!   costs an axle grip overall. `μ(Fz) = μ · (1 − k · (Fz − Fz₀)/Fz₀)`, floored at 40 % of μ.
//! - **Temperature.** Two nodes per tyre: the surface (tread) heats from the friction power
//!   in the contact patch and cools to the air (more with speed) and the core; the core heats
//!   from rolling (carcass flexing) and from the surface. Grip follows a blend of both: full
//!   inside the optimal window, falling off quadratically outside it (cold and overheated).
//! - **Wear.** Tread wears with the friction energy, and grip falls linearly with wear.
//!
//! All three are off unless the car spec's `tyre` block asks for them, so cars without
//! these settings behave exactly as before.

use serde::{Deserialize, Serialize};

/// The two-node thermal model's settings (all optional, defaults for a road tyre).
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct TyreThermal {
    /// °C, air and starting temperature.
    pub ambient: f32,
    /// °C, centre of the optimal window.
    pub optimal: f32,
    /// °C, half width of the window with full grip.
    pub window: f32,
    /// Grip lost one window-width outside the window (quadratic), 0..1.
    pub falloff: f32,
    /// Most grip temperature can take away, 0..1.
    pub max_loss: f32,
    /// J/K of the tread surface.
    pub surface_capacity: f32,
    /// J/K of the carcass and air inside.
    pub core_capacity: f32,
    /// Share of the contact patch's friction power that heats the tread, 0..1.
    pub friction_heat: f32,
    /// W per N of load per m/s of rolling speed heating the core (carcass flexing).
    pub rolling_heat: f32,
    /// W/K between surface and core.
    pub conduction: f32,
    /// W/K from the surface to the air at rest, plus `convection_speed` per m/s.
    pub convection: f32,
    pub convection_speed: f32,
    /// Share of the grip temperature taken from the surface (the rest from the core).
    pub surface_weight: f32,
}

impl Default for TyreThermal {
    fn default() -> Self {
        Self {
            ambient: 20.0,
            optimal: 85.0,
            window: 20.0,
            falloff: 0.04,
            max_loss: 0.3,
            surface_capacity: 1500.0,
            core_capacity: 9000.0,
            friction_heat: 0.08,
            rolling_heat: 0.0012,
            conduction: 60.0,
            convection: 6.0,
            convection_speed: 1.2,
            surface_weight: 0.6,
        }
    }
}

/// Wear settings.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct TyreWear {
    /// Tread fraction worn per MJ of friction energy in the contact patch.
    pub rate: f32,
    /// Grip lost when fully worn, 0..1.
    pub grip_loss: f32,
}

impl Default for TyreWear {
    fn default() -> Self {
        Self { rate: 0.02, grip_loss: 0.25 }
    }
}

/// Per-tyre thermal and wear state.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct TyreState {
    /// °C, tread surface.
    pub surface_temp: f32,
    /// °C, carcass.
    pub core_temp: f32,
    /// 0 new .. 1 worn out.
    pub wear: f32,
}

impl TyreThermal {
    /// Grip factor for the tyre's temperatures.
    pub fn grip(&self, t: &TyreState) -> f32 {
        let temp = self.surface_weight * t.surface_temp + (1.0 - self.surface_weight) * t.core_temp;
        let outside = ((temp - self.optimal).abs() - self.window).max(0.0) / self.window.max(1.0);
        1.0 - (self.falloff * outside * outside).min(self.max_loss)
    }

    /// Advances the two nodes by `dt` with `friction_power` W in the contact patch, `load` N
    /// and rolling `speed` m/s.
    pub fn step(&self, t: &mut TyreState, friction_power: f32, load: f32, speed: f32, dt: f32) {
        let conduct = self.conduction * (t.surface_temp - t.core_temp);
        let air = (self.convection + self.convection_speed * speed.abs()) * (t.surface_temp - self.ambient);
        let surface_in = self.friction_heat * friction_power - conduct - air;
        let core_in = conduct + self.rolling_heat * load * speed.abs();
        t.surface_temp += surface_in / self.surface_capacity * dt;
        t.core_temp += core_in / self.core_capacity * dt;
    }
}

impl TyreWear {
    pub fn grip(&self, t: &TyreState) -> f32 {
        1.0 - self.grip_loss * t.wear
    }

    pub fn step(&self, t: &mut TyreState, friction_power: f32, dt: f32) {
        t.wear = (t.wear + self.rate * 1e-6 * friction_power * dt).min(1.0);
    }
}

/// Load sensitivity: the friction coefficient's factor at `load` for nominal load `nominal`
/// and sensitivity `k`.
pub fn load_factor(load: f32, nominal: f32, k: f32) -> f32 {
    (1.0 - k * (load - nominal) / nominal).max(0.4)
}
