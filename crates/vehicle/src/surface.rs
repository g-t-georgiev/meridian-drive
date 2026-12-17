use serde::{Deserialize, Serialize};

/// Ground surface under a wheel. Colliders carry this id; the world importer and editor
/// assign it from OSM surface tags and painted zones.
///
/// The numeric ids are a stable, public contract: the C ABI (`MV_SURFACE_*`), saved worlds
/// and the Unreal plugin use them. NEVER renumber or reuse a value; only append new ones.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
#[repr(u8)]
pub enum Surface {
    Asphalt = 0,
    Concrete = 1,
    Cobbles = 2,
    Gravel = 3,
    Dirt = 4,
    Grass = 5,
    Sand = 6,
    Snow = 7,
    Ice = 8,
    Kerb = 9,
    /// Forest floor: soil under leaves and needles, softer and looser than packed dirt.
    ForestFloor = 10,
}

impl Surface {
    pub fn from_id(id: u8) -> Surface {
        use Surface::*;
        [Asphalt, Concrete, Cobbles, Gravel, Dirt, Grass, Sand, Snow, Ice, Kerb, ForestFloor]
            .get(id as usize)
            .copied()
            .unwrap_or(Asphalt)
    }

    /// Grip multiplier, rolling resistance coefficient and how much water costs grip.
    /// Loose surfaces also get a lower slip stiffness (wider, softer peak), which is what
    /// makes gravel slide progressively instead of snapping.
    pub fn params(self) -> SurfaceParams {
        use Surface::*;
        let (grip, rolling, wet_loss, stiffness) = match self {
            Asphalt => (1.00, 0.012, 0.30, 1.00),
            Concrete => (0.95, 0.012, 0.30, 1.00),
            Kerb => (0.85, 0.015, 0.45, 1.00),
            Cobbles => (0.80, 0.020, 0.40, 0.90),
            Gravel => (0.65, 0.030, 0.10, 0.55),
            Dirt => (0.60, 0.035, 0.35, 0.55),
            Grass => (0.50, 0.050, 0.35, 0.50),
            ForestFloor => (0.55, 0.060, 0.40, 0.50),
            Sand => (0.45, 0.120, 0.00, 0.45),
            Snow => (0.35, 0.040, 0.00, 0.50),
            Ice => (0.12, 0.010, 0.00, 0.80),
        };
        SurfaceParams { grip, rolling, wet_loss, stiffness }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct SurfaceParams {
    pub grip: f32,
    pub rolling: f32,
    pub wet_loss: f32,
    pub stiffness: f32,
}

/// Conditions that apply to the whole car (later: per wheel from puddles and snow cover).
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize)]
pub struct Weather {
    /// 0 dry .. 1 standing water
    pub wetness: f32,
    /// kg/m^3; 0 means sea-level default (1.225)
    pub air_density: f32,
}
