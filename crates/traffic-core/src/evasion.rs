//! Pedestrians getting out of a car's way: layer 2 of their behaviour (docs/pedestrians.md),
//! built on what layer 1 (perception.rs) makes of each car.
//!
//! Once a pedestrian has reacted to a car that scares it, it picks one move by utility: each
//! move's preference (by the scare and its agility) times how well the move clears the car's
//! path in the time it has (the margin), with some randomness so no two pedestrians do quite the
//! same:
//!
//! - **Freeze**: stands there (for a moment, or until it's too late). Most likely when the
//!   pedestrian is slow and nothing else would work.
//! - **Step back** and **sidestep**: a calm way out of a slow car's path.
//! - **Run** clear, a little away from the car as well as out of its path.
//! - **Jump** clear: short, quick, and it lands on its feet.
//! - **Dive** (throws itself away): the furthest in the least time, but it ends on the ground
//!   for a moment.
//!
//! The way it goes is out of the car's path, to the side it is already on unless that side is
//! worse: the hint (on a sidewalk, away from the road) pulls, and so does free space (another
//! car's path pushes it away). Every choice is seeded, so the same seed and the same moves
//! play out the same.

use crate::perception::{CarView, HIT_HALF_WIDTH, NEAR_MISS, PedView, Threat, Traits};
use crate::rng::Rng;

/// A pedestrian evades a car that scares it at least this much (once it has reacted).
pub const EVADE_SCARE: f64 = 0.15;
/// How far beyond a car's half-width it means to be, metres.
pub const CLEARANCE: f64 = 0.6;

/// The moves, in the order of their `u8` code.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Move {
    Freeze = 0,
    StepBack = 1,
    Sidestep = 2,
    Run = 3,
    Jump = 4,
    Dive = 5,
}

pub const MOVES: [Move; 6] = [Move::Freeze, Move::StepBack, Move::Sidestep, Move::Run, Move::Jump, Move::Dive];

/// One evasion: which move, which way, and how.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Evasion {
    pub action: Move,
    /// The car it gets away from.
    pub car: u32,
    /// Unit direction it moves in (x, z); none for a freeze.
    pub dir_x: f64,
    pub dir_z: f64,
    /// Seconds before it moves (a hesitation).
    pub delay: f64,
    /// m/s, and metres it goes.
    pub speed: f64,
    pub distance: f64,
    /// Seconds it holds afterwards: frozen, or on the ground after a dive.
    pub hold: f64,
    /// Highest point of a jump or dive, metres above the ground.
    pub lift: f64,
}

impl Evasion {
    /// Seconds from its start to the end of its move (not its hold).
    pub fn moving(&self) -> f64 {
        self.delay + if self.speed > 0.0 { self.distance / self.speed } else { 0.0 }
    }
}

/// Whether a threat calls for getting out of the way.
pub fn should_evade(t: &Threat) -> bool {
    t.reacted && t.scare >= EVADE_SCARE && (t.ttc.is_finite() || t.miss < NEAR_MISS)
}

/// The seed for one pedestrian's `n`th evasion from a car, in a world seeded `seed`.
pub fn roll(seed: u32, ped: u32, car: u32, n: u32) -> Rng {
    let mut h = seed ^ 0x2545_f491;
    for v in [ped, car, n] {
        h = (h ^ v).wrapping_mul(0x9e37_79b1);
        h ^= h >> 15;
    }
    Rng::new(h)
}

/// How a move goes for a pedestrian of `agility`: (speed, distance range, hesitation scale,
/// preference at this `scare` and `margin`).
fn shape(m: Move, agility: f64, scare: f64, margin: f64) -> (f64, (f64, f64), f64, f64) {
    let a = agility;
    let s = scare;
    match m {
        // Rooted to the spot: more likely the slower it is and the less time it has.
        Move::Freeze => {
            let stunned = 0.12 + 0.9 * (1.0 - margin).clamp(0.0, 1.0) * (1.0 - a);
            (0.0, (0.0, 0.0), 0.0, stunned * s * (1.2 - a))
        }
        Move::StepBack => (1.6 + 0.6 * a, (0.8, 1.6), 1.0, 1.2 * (1.0 - s)),
        Move::Sidestep => (2.4 + 1.2 * a, (1.2, 2.5), 0.8, 0.9 * (1.0 - (s - 0.45).abs())),
        Move::Run => (3.5 + 3.5 * a, (4.0, 8.0), 0.6, s * (0.4 + a) * ((margin - 0.5) / 1.0).clamp(0.0, 1.0)),
        Move::Jump => (3.0 + 2.5 * a, (1.4, 2.8), 0.3, if margin < 1.4 { 1.2 * s * (0.3 + a) } else { 0.0 }),
        Move::Dive => (3.0 + 4.0 * a, (2.2, 3.5), 0.2, if margin < 1.0 { s * s * (0.4 + a) } else { 0.0 }),
    }
}

/// The evasion a pedestrian picks from `threat` (by `car`), with the other cars about it,
/// `hint` the way it would rather go (a unit vector; (0, 0) for none), and its roll.
pub fn choose(
    ped: &PedView,
    traits: &Traits,
    threat: &Threat,
    car: &CarView,
    others: &[CarView],
    hint: (f64, f64),
    rng: &mut Rng,
) -> Evasion {
    let a = traits.agility;
    let s = threat.scare;
    // The time it has, and how far it must get from the car's path.
    let (margin, need) = if threat.ttc.is_finite() {
        (threat.margin, (HIT_HALF_WIDTH + CLEARANCE - threat.miss).max(0.3))
    } else {
        // A near miss: there is time, and a little way to go.
        (2.0, (0.5 * (NEAR_MISS - threat.miss)).max(0.3))
    };
    let mut best = (f64::NEG_INFINITY, Move::Freeze, 0.0, 0.0, 0.0);
    let mut best_fit: f64 = 0.0;
    let mut picks = [(Move::Freeze, 0.0, 0.0, 0.0, 0.0); 6];
    for (k, &m) in MOVES.iter().enumerate() {
        let (speed, (lo, hi), hesitate, pref) = shape(m, a, s, margin);
        let delay = rng.uniform() * 0.25 * (1.2 - a) * hesitate;
        let distance = if m == Move::Freeze { 0.0 } else { rng.range(lo, hi).max(lo.min(need)) };
        let fit = if m == Move::Freeze {
            0.0
        } else {
            let reach = (speed * (margin - delay).max(0.0)).min(distance);
            (reach / need).clamp(0.0, 1.0)
        };
        if m != Move::Freeze {
            best_fit = best_fit.max(fit);
        }
        picks[k] = (m, pref, fit, delay, distance);
    }
    for &(m, pref, fit, delay, distance) in &picks {
        // Freezing wins when nothing else would work, more so when scared.
        let score = if m == Move::Freeze {
            pref + if best_fit < 0.35 { 0.6 * s * (1.2 - a) } else { 0.0 }
        } else {
            pref * fit * fit
        } * rng.range(0.7, 1.3);
        if score > best.0 {
            best = (score, m, delay, distance, 0.0);
        }
    }
    let (_, action, delay, distance, _) = best;
    let (speed, _, _, _) = shape(action, a, s, margin);
    let (dir_x, dir_z) =
        if action == Move::Freeze { (0.0, 0.0) } else { direction(ped, car, others, hint, action, distance, rng) };
    let hold = match action {
        Move::Freeze => rng.range(0.4, 1.2),
        Move::Dive => rng.range(0.8, 2.0) * (1.4 - 0.6 * a),
        _ => 0.0,
    };
    let lift = match action {
        Move::Jump => 0.3 + 0.3 * a,
        Move::Dive => 0.4 + 0.2 * a,
        _ => 0.0,
    };
    Evasion { action, car: car.id, dir_x, dir_z, delay, speed, distance, hold, lift }
}

/// Out of the car's path: to the side it is on, or the other if that one is better (the hint,
/// free of other cars' paths). Running and diving also take it a little away from the car.
fn direction(
    ped: &PedView,
    car: &CarView,
    others: &[CarView],
    hint: (f64, f64),
    action: Move,
    distance: f64,
    rng: &mut Rng,
) -> (f64, f64) {
    let (hx, hz) = (libm::sin(car.heading), libm::cos(car.heading));
    let (rx, rz) = (ped.x - car.x, ped.z - car.z);
    let side = rx * hz - rz * hx;
    let d = libm::hypot(rx, rz).max(1e-6);
    let away = match action {
        Move::Run => 0.35,
        Move::Dive => 0.2,
        _ => 0.0,
    };
    let mut best = (f64::NEG_INFINITY, (0.0, 0.0));
    for sign in [1.0, -1.0] {
        let (px, pz) = (hz * sign, -hx * sign);
        // A little away from the car too: along r, but never back into its path.
        let (mut x, mut z) = (px + away * rx / d, pz + away * rz / d);
        let n = libm::hypot(x, z).max(1e-6);
        (x, z) = (x / n, z / n);
        let mut score = if side.abs() < 0.3 {
            0.7
        } else if side * sign > 0.0 {
            1.0
        } else {
            0.35
        };
        score += 0.8 * (x * hint.0 + z * hint.1);
        // Its way there: not into another car's way in the next 3 s.
        for o in others {
            if o.id == car.id || o.speed.abs() < 1.0 {
                continue;
            }
            let (ox, oz) = (libm::sin(o.heading) * o.speed, libm::cos(o.heading) * o.speed);
            let v2 = ox * ox + oz * oz;
            let crosses = (1..=4).any(|k| {
                let f = distance * f64::from(k) / 4.0;
                let (qx, qz) = (ped.x + x * f - o.x, ped.z + z * f - o.z);
                let t = ((qx * ox + qz * oz) / v2).clamp(0.0, 3.0);
                libm::hypot(qx - ox * t, qz - oz * t) < 2.5
            });
            if crosses {
                score -= 1.0;
            }
        }
        score += rng.uniform() * 0.2;
        if score > best.0 {
            best = (score, (x, z));
        }
    }
    best.1
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::perception::threat;
    use std::f64::consts::PI;

    fn traits(agility: f64) -> Traits {
        Traits { reaction: 0.3, attentiveness: 1.0, on_phone: false, agility, temperament: 0.0 }
    }

    /// A pedestrian at the origin; a car `d` m to the south (+z) coming north at `v`, `lateral`
    /// to the side of its line; the threat as reacted to.
    fn scene(d: f64, v: f64, lateral: f64, t: &Traits) -> (PedView, CarView, Threat) {
        let ped = PedView { id: 1, x: 0.0, z: 0.0, facing: 0.0 };
        let car = CarView { id: 7, x: lateral, z: d, heading: PI, speed: v, horn: false };
        let th = threat(&ped, &car, t, 10.0);
        (ped, car, th)
    }

    /// How often each move is picked over many rolls.
    fn tally(d: f64, v: f64, lateral: f64, agility: f64) -> [usize; 6] {
        let t = traits(agility);
        let (ped, car, th) = scene(d, v, lateral, &t);
        let mut out = [0; 6];
        for n in 0..1000 {
            let e = choose(&ped, &t, &th, &car, &[], (0.0, 0.0), &mut roll(1, 1, 7, n));
            out[e.action as usize] += 1;
        }
        out
    }

    #[test]
    fn evades_only_a_scary_car_once_it_has_reacted() {
        let t = traits(0.8);
        let (_, _, th) = scene(30.0, 15.0, 0.0, &t);
        assert!(should_evade(&th));
        assert!(!should_evade(&Threat { reacted: false, ..th }));
        let (_, _, far) = scene(30.0, 15.0, 9.0, &t);
        assert!(!should_evade(&far));
    }

    #[test]
    fn a_slow_car_gets_a_step_aside_a_fast_close_one_a_jump_or_dive_and_far_off_a_run() {
        // Slow and some way off: stepping back or aside.
        let slow = tally(15.0, 4.0, 0.0, 0.8);
        assert!(slow[1] + slow[2] > 800, "{slow:?}");
        // Fast and near (under a second): jumping and diving, and some freeze.
        let close = tally(14.0, 18.0, 0.0, 0.8);
        assert!(close[4] + close[5] > 600, "{close:?}");
        // Fast but with time: mostly running.
        let early = tally(45.0, 16.0, 0.0, 0.8);
        assert!(early[3] > 500, "{early:?}");
    }

    #[test]
    fn the_slow_freeze_more_and_the_agile_dive_more() {
        let slow = tally(12.0, 20.0, 0.0, 0.2);
        let agile = tally(12.0, 20.0, 0.0, 1.0);
        assert!(slow[0] > agile[0], "{slow:?} {agile:?}");
        assert!(agile[4] + agile[5] > slow[4] + slow[5], "{slow:?} {agile:?}");
        // Some of each: it varies.
        assert!(agile.iter().filter(|&&n| n > 0).count() >= 2, "{agile:?}");
    }

    #[test]
    fn it_goes_out_of_the_path_to_its_own_side_unless_the_hint_or_another_car_says_otherwise() {
        let t = traits(0.8);
        // The car's line passes 1 m to its west (x +1 is east): it goes west.
        let (ped, car, th) = scene(30.0, 12.0, 1.0, &t);
        for n in 0..50 {
            let e = choose(&ped, &t, &th, &car, &[], (0.0, 0.0), &mut roll(1, 1, 7, n));
            if e.action != Move::Freeze {
                assert!(e.dir_x < -0.5, "{e:?}");
            }
        }
        // A strong hint east (away from a road) wins over its side.
        let mut east = 0;
        for n in 0..50 {
            let e = choose(&ped, &t, &th, &car, &[], (1.0, 0.0), &mut roll(1, 1, 7, n));
            east += usize::from(e.dir_x > 0.5);
        }
        assert!(east > 35, "{east}");
        // Another car coming along the west: it goes east.
        let other = CarView { id: 9, x: -3.0, z: -30.0, heading: 0.0, speed: 12.0, horn: false };
        for n in 0..50 {
            let e = choose(&ped, &t, &th, &car, &[other], (0.0, 0.0), &mut roll(1, 1, 7, n));
            if e.action != Move::Freeze {
                assert!(e.dir_x > 0.5, "{e:?}");
            }
        }
    }

    #[test]
    fn moves_have_their_shape_and_the_same_roll_gives_the_same_move() {
        let t = traits(0.7);
        let (ped, car, th) = scene(14.0, 18.0, 0.0, &t);
        let a = choose(&ped, &t, &th, &car, &[], (0.0, 0.0), &mut roll(3, 1, 7, 0));
        assert_eq!(a, choose(&ped, &t, &th, &car, &[], (0.0, 0.0), &mut roll(3, 1, 7, 0)));
        for n in 0..200 {
            let e = choose(&ped, &t, &th, &car, &[], (0.0, 0.0), &mut roll(3, 1, 7, n));
            match e.action {
                Move::Freeze => assert!(e.speed == 0.0 && e.hold > 0.0),
                Move::Dive => assert!(e.hold > 0.0 && e.lift > 0.0 && e.distance >= 2.2),
                Move::Jump => assert!(e.hold == 0.0 && e.lift > 0.0),
                _ => assert!(e.lift == 0.0 && e.hold == 0.0),
            }
            if e.action != Move::Freeze {
                assert!((libm::hypot(e.dir_x, e.dir_z) - 1.0).abs() < 1e-9);
            }
        }
    }
}
