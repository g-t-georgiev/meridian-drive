use serde::{Deserialize, Serialize};

/// What a driver asks of a car this tick. Players, AI racers, traffic, network peers and
/// replays all produce this and nothing else, so every car is driven the same way.
///
/// Values are quantised before use (`quantized`), so a replay or a remote peer that sends
/// the 6-byte wire form reproduces the simulation bit for bit.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct DriverInput {
    /// 0..1
    pub throttle: f32,
    /// 0..1
    pub brake: f32,
    /// -1 (full right) .. 1 (full left)
    pub steer: f32,
    /// 0..1
    pub handbrake: f32,
    /// -1 shift down, 0 none, 1 shift up (manual gearbox only; ignored by automatic).
    pub shift: i8,
}

impl DriverInput {
    /// The 6-byte wire form: throttle, brake, handbrake as u8, steer as i16, shift as i8.
    pub fn to_wire(&self) -> [u8; 6] {
        let q = |v: f32| (v.clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
        let s = (self.steer.clamp(-1.0, 1.0) * 32767.0).round() as i16;
        let [s0, s1] = s.to_le_bytes();
        [q(self.throttle), q(self.brake), q(self.handbrake), s0, s1, self.shift.clamp(-1, 1) as u8]
    }

    pub fn from_wire(b: [u8; 6]) -> Self {
        Self {
            throttle: b[0] as f32 / 255.0,
            brake: b[1] as f32 / 255.0,
            handbrake: b[2] as f32 / 255.0,
            steer: i16::from_le_bytes([b[3], b[4]]) as f32 / 32767.0,
            shift: b[5] as i8,
        }
    }

    /// The input as the simulation sees it (round-tripped through the wire form).
    pub fn quantized(&self) -> Self {
        Self::from_wire(self.to_wire())
    }
}
