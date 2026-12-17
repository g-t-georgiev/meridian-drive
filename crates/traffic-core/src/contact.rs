//! A car reaching a pedestrian: layer 3 of their behaviour (docs/pedestrians.md). Whether a car
//! touches a pedestrian, what that does to it (a stagger, a glancing knock or a full hit, and how
//! far and how it is thrown), and how it gets up afterwards. Seeded, so the same seed and the
//! same driving play out the same; the game moves the pedestrian and pushes the car back.
//!
//! - **Contact.** The car is a box (its length and width) about its position; a pedestrian a
//!   circle of `PED_RADIUS`. Only a moving car knocks anyone down.
//! - **Outcome.** The impact speed is the car's speed, less when it only clips the pedestrian
//!   with a corner or its side (a pedestrian part-way out of the way). Under `STAGGER_SEVERITY`
//!   it staggers and keeps its feet; otherwise it is knocked down: thrown along the car's way
//!   (and away to the side it was clipped on), up into the air from a fast car, tumbling and
//!   spinning, then sliding to a stop. How long it stays down grows with the severity.
//! - **Getting up.** With the car still close: it scrambles up and runs. With the car away: it
//!   gets up calmly, then shakes the dust off, rubs an arm, or limps, by how bad the hit was.

use crate::perception::{CarView, PedView, Traits};
use crate::rng::Rng;

/// A pedestrian's radius for contact, metres.
pub const PED_RADIUS: f64 = 0.3;
/// A pedestrian's mass, kg (for the push back on the car).
pub const PED_MASS: f64 = 75.0;
/// Impact speed that is as bad as it gets, m/s.
pub const WORST_SPEED: f64 = 15.0;
/// Below this severity a pedestrian only staggers.
pub const STAGGER_SEVERITY: f64 = 0.2;
/// A car slower than this knocks nobody down (it nudges at most), m/s.
pub const MIN_SPEED: f64 = 1.5;
/// Within this distance of the car, a pedestrian getting up is afraid of it, metres.
pub const AFRAID_WITHIN: f64 = 15.0;

/// A car's size for contact: half its length and half its width, metres.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CarSize {
    pub half_length: f64,
    pub half_width: f64,
}

impl Default for CarSize {
    fn default() -> Self {
        CarSize { half_length: 2.3, half_width: 0.95 }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Outcome {
    /// Pushed, keeps its feet.
    Stagger = 0,
    /// Clipped by a corner or the side: knocked down, not far.
    Glancing = 1,
    /// Hit by the front.
    Hit = 2,
}

/// A car reaching a pedestrian, and what it does to it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Knock {
    pub outcome: Outcome,
    pub car: u32,
    /// 0 .. 1.
    pub severity: f64,
    /// How it is thrown, m/s (x, up, z).
    pub vx: f64,
    pub vy: f64,
    pub vz: f64,
    /// Spin about the vertical, rad/s; tumble (head over heels), rad/s.
    pub spin: f64,
    pub tumble: f64,
    /// Seconds it stays down once it has come to rest (0 for a stagger).
    pub down: f64,
}

/// How a pedestrian gets up, and what it does after.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Recovery {
    /// Scrambles up and runs from the car (it is still close).
    Flee = 0,
    /// Shakes the dust off.
    ShakeOff = 1,
    /// Rubs an arm.
    RubArm = 2,
    /// Limps on for a while.
    Limp = 3,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct GetUp {
    pub recovery: Recovery,
    /// Seconds to get up.
    pub rise: f64,
    /// Seconds of what it does after (running, shaking off, rubbing, limping).
    pub after: f64,
}

/// Where a pedestrian is in the car's frame: along its heading and to its side (+x when it
/// heads +z), metres; and
/// whether they touch.
pub fn touches(ped: &PedView, car: &CarView, size: &CarSize) -> Option<(f64, f64)> {
    let (fx, fz) = (libm::sin(car.heading), libm::cos(car.heading));
    let (rx, rz) = (ped.x - car.x, ped.z - car.z);
    let along = rx * fx + rz * fz;
    let right = rx * fz - rz * fx;
    let inside = along.abs() <= size.half_length + PED_RADIUS && right.abs() <= size.half_width + PED_RADIUS;
    inside.then_some((along, right))
}

/// What car `car` does to a pedestrian it touches (None: it doesn't, or it is too slow).
pub fn knock(ped: &PedView, traits: &Traits, car: &CarView, size: &CarSize, rng: &mut Rng) -> Option<Knock> {
    if car.speed.abs() < MIN_SPEED {
        return None;
    }
    let (along, right) = touches(ped, car, size)?;
    // The way the car goes (backwards when reversing), and which end reaches it.
    let sign = car.speed.signum();
    let ahead = along * sign;
    let front = ahead >= size.half_length - 0.6;
    // Only the end it drives towards, or its side, reaches anyone.
    if ahead < -size.half_length + 0.6 {
        return None;
    }
    let off = right.abs() / size.half_width;
    let (outcome, factor) = if !front {
        (Outcome::Glancing, 0.3)
    } else if off > 0.75 {
        (Outcome::Glancing, 0.6)
    } else {
        (Outcome::Hit, 1.0)
    };
    let v = car.speed.abs();
    let severity = ((v * factor) / WORST_SPEED).clamp(0.0, 1.0);
    let (fx, fz) = (libm::sin(car.heading) * sign, libm::cos(car.heading) * sign);
    // To its side: the side of the car it is on.
    let side = if right >= 0.0 { 1.0 } else { -1.0 };
    let (sx, sz) = (libm::cos(car.heading) * side, -libm::sin(car.heading) * side);
    if severity < STAGGER_SEVERITY {
        // Pushed aside and along a little.
        let push = v * factor * rng.range(0.5, 0.8) + 0.8;
        let (dx, dz) = (fx * 0.5 + sx, fz * 0.5 + sz);
        let n = libm::hypot(dx, dz);
        return Some(Knock {
            outcome: Outcome::Stagger,
            car: car.id,
            severity,
            vx: dx / n * push,
            vy: 0.0,
            vz: dz / n * push,
            spin: rng.range(-2.0, 2.0),
            tumble: 0.0,
            down: 0.0,
        });
    }
    // Thrown along the car's way, to the side by how far off its middle it was.
    let lateral = match outcome {
        Outcome::Hit => 0.25 * off + rng.range(0.0, 0.2),
        _ => rng.range(0.5, 0.9),
    };
    let (dx, dz) = (fx * (1.0 - lateral) + sx * lateral, fz * (1.0 - lateral) + sz * lateral);
    let n = libm::hypot(dx, dz);
    let speed = v * factor * rng.range(0.7, 1.0);
    // Up into the air from a fast front hit (over the bonnet), barely otherwise.
    let vy =
        if outcome == Outcome::Hit && speed > 7.0 { 0.22 * speed * rng.range(0.7, 1.1) } else { rng.range(0.3, 1.2) };
    let spin = rng.range(-1.0, 1.0) * (2.0 + 6.0 * severity);
    let tumble =
        if outcome == Outcome::Hit { (4.0 + 6.0 * severity) * rng.range(0.7, 1.2) } else { rng.range(1.5, 3.5) };
    // Down longer the worse the hit, and the less agile it is.
    let down = (0.8 + 6.0 * severity * rng.range(0.7, 1.3)) * (1.3 - 0.5 * traits.agility);
    Some(Knock { outcome, car: car.id, severity, vx: dx / n * speed, vy, vz: dz / n * speed, spin, tumble, down })
}

/// How a pedestrian knocked down with `severity` gets up, `car_distance` metres from the car.
pub fn get_up(severity: f64, car_distance: f64, traits: &Traits, rng: &mut Rng) -> GetUp {
    if car_distance < AFRAID_WITHIN {
        // Scrambling up, then away as fast as it can.
        let rise = rng.range(0.5, 0.9) * (1.2 - 0.4 * traits.agility) * (1.0 + severity);
        return GetUp { recovery: Recovery::Flee, rise, after: rng.range(2.5, 4.5) };
    }
    let rise = rng.range(1.2, 2.2) * (1.0 + severity) * (1.2 - 0.4 * traits.agility);
    let weights = if severity < 0.3 {
        [0.6, 0.4, 0.0]
    } else if severity < 0.6 {
        [0.2, 0.4, 0.4]
    } else {
        [0.15, 0.15, 0.7]
    };
    let (recovery, after) = match rng.weighted(&weights) {
        0 => (Recovery::ShakeOff, rng.range(1.5, 3.0)),
        1 => (Recovery::RubArm, rng.range(2.0, 4.0)),
        _ => (Recovery::Limp, rng.range(10.0, 25.0) * (0.5 + severity)),
    };
    GetUp { recovery, rise, after }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::evasion::roll;
    use std::f64::consts::PI;

    const T: Traits = Traits { reaction: 0.5, attentiveness: 1.0, on_phone: false, agility: 0.7, temperament: 0.0 };

    /// A car heading north (+z) at `v`, its centre 2.4 m south of a pedestrian `right` metres to
    /// its side (at x = −right).
    fn hit(v: f64, right: f64, n: u32) -> Option<Knock> {
        let ped = PedView { id: 1, x: -right, z: 2.4, facing: PI };
        let car = CarView { id: 5, x: 0.0, z: 0.0, heading: 0.0, speed: v, horn: false };
        knock(&ped, &T, &car, &CarSize::default(), &mut roll(1, 1, 5, n))
    }

    #[test]
    fn only_a_moving_car_touching_it_knocks_it() {
        assert!(hit(10.0, 0.0, 0).is_some());
        assert!(hit(1.0, 0.0, 0).is_none());
        assert!(hit(10.0, 2.0, 0).is_none());
        // Behind a car driving away: nothing.
        let ped = PedView { id: 1, x: 0.0, z: -2.4, facing: 0.0 };
        let car = CarView { id: 5, x: 0.0, z: 0.0, heading: 0.0, speed: 10.0, horn: false };
        assert!(knock(&ped, &T, &car, &CarSize::default(), &mut roll(1, 1, 5, 0)).is_none());
        // Unless it reverses.
        let back = CarView { speed: -4.0, ..car };
        assert!(knock(&ped, &T, &back, &CarSize::default(), &mut roll(1, 1, 5, 0)).is_some());
    }

    #[test]
    fn slow_staggers_fast_throws_and_a_corner_only_clips() {
        let slow = hit(2.5, 0.0, 0).unwrap();
        assert_eq!(slow.outcome, Outcome::Stagger);
        assert_eq!(slow.down, 0.0);
        let fast = hit(16.0, 0.0, 0).unwrap();
        assert_eq!(fast.outcome, Outcome::Hit);
        assert!(fast.severity > 0.9 && fast.vy > 2.0 && fast.vz > 10.0, "{fast:?}");
        // The worse the hit, the longer down.
        assert!(fast.down > hit(6.0, 0.0, 0).unwrap().down);
        // By the corner: glancing, less severe, thrown more to the side.
        let corner = hit(16.0, 1.0, 0).unwrap();
        assert_eq!(corner.outcome, Outcome::Glancing);
        assert!(corner.severity < fast.severity);
        assert!(corner.vx.abs() / corner.vz.abs() > fast.vx.abs() / fast.vz.abs());
        // Clipped on the car's −x side: thrown that way.
        assert!(corner.vx < 0.0);
    }

    #[test]
    fn the_same_roll_gives_the_same_knock_and_rolls_vary() {
        assert_eq!(hit(12.0, 0.0, 3), hit(12.0, 0.0, 3));
        let downs: Vec<f64> = (0..20).map(|n| hit(12.0, 0.0, n).unwrap().down).collect();
        assert!(downs.iter().any(|d| (d - downs[0]).abs() > 0.3));
    }

    #[test]
    fn it_flees_a_car_still_close_and_takes_a_bad_hit_worse() {
        let mut fled = 0;
        for n in 0..50 {
            let g = get_up(0.5, 6.0, &T, &mut roll(1, 1, 5, n));
            fled += usize::from(g.recovery == Recovery::Flee);
            assert!(g.rise < 2.0);
        }
        assert_eq!(fled, 50);
        let count = |severity: f64, r: Recovery| {
            (0..400).filter(|&n| get_up(severity, 40.0, &T, &mut roll(2, 1, 5, n)).recovery == r).count()
        };
        assert!(count(0.9, Recovery::Limp) > count(0.2, Recovery::Limp));
        assert_eq!(count(0.2, Recovery::Limp), 0);
        assert!(count(0.2, Recovery::ShakeOff) > 150);
        assert_eq!(count(0.5, Recovery::Flee), 0);
        // Getting up calmly is slower after a worse hit.
        let rise = |s: f64| (0..100).map(|n| get_up(s, 40.0, &T, &mut roll(3, 1, 5, n)).rise).sum::<f64>();
        assert!(rise(0.9) > rise(0.2));
    }
}
