//! The Intelligent Driver Model (Treiber, Hennecke and Helbing, 2000): one car's acceleration
//! from its speed, the speed it wants, and the gap to the car ahead and how fast it closes.
//! It accelerates gently on a free road, keeps a time gap behind a leader, and brakes harder
//! only as much as the situation needs.

#[derive(Clone, Copy, Debug)]
pub struct IdmParams {
    /// Comfortable acceleration, m/s².
    pub accel: f64,
    /// Comfortable braking, m/s².
    pub brake: f64,
    /// Bumper-to-bumper gap kept when stopped, metres.
    pub min_gap: f64,
    /// Time gap kept behind a leader, seconds.
    pub headway: f64,
    /// Hardest braking it will ever ask for, m/s².
    pub max_brake: f64,
}

pub const IDM: IdmParams = IdmParams { accel: 1.4, brake: 2.2, min_gap: 2.5, headway: 1.3, max_brake: 8.0 };

/// Acceleration for speed `v` wanting `v0`, with `gap` metres to the leader's rear
/// (infinite: none) closing at `dv` m/s (own speed minus the leader's).
pub fn idm_accel(v: f64, v0: f64, gap: f64, dv: f64, p: &IdmParams) -> f64 {
    let r = v.max(0.0) / v0.max(0.1);
    let free = 1.0 - r * r * r * r;
    if !gap.is_finite() {
        return (p.accel * free).max(-p.max_brake);
    }
    let want = p.min_gap + (v * p.headway + (v * dv) / (2.0 * libm::sqrt(p.accel * p.brake))).max(0.0);
    let q = want / gap.max(0.1);
    let a = p.accel * (free - q * q);
    a.max(-p.max_brake).min(p.accel)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn free_road_accelerates_and_a_close_leader_brakes() {
        assert!((idm_accel(0.0, 15.0, f64::INFINITY, 0.0, &IDM) - IDM.accel).abs() < 1e-12);
        assert!(idm_accel(15.0, 15.0, f64::INFINITY, 0.0, &IDM).abs() < 1e-12);
        assert!(idm_accel(15.0, 15.0, 5.0, 10.0, &IDM) <= -IDM.max_brake + 1e-12);
        // Stopped behind a stopped car at the minimum gap: holds still (or nearly).
        assert!(idm_accel(0.0, 15.0, IDM.min_gap, 0.0, &IDM).abs() < 1e-9);
    }
}
