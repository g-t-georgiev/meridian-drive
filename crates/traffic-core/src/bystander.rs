//! Bystanders: layer 4 of the pedestrians' behaviour (docs/pedestrians.md). When a car knocks
//! someone down, the pedestrians who witness it each take a role, weighted by their temperament,
//! their distance and some randomness, so that no two scenes play out alike.
//!
//! - **Witnessing.** Within `NEAR` metres everyone notices (the noise); out to `FAR`, those
//!   facing it (their view cone, narrower on a phone).
//! - **While the car is close or still moving.** Most scatter (run from the car); some stop and
//!   watch, a few film it.
//! - **Once the car has stopped.** Those still about take a second role: the calm and near come
//!   to help the one knocked down; the hot-headed come at the car (yelling, gesturing, banging
//!   on it); others watch or film, or walk off.
//! - **Once the car has gone** (driven off): the same, but nobody to confront.

use crate::perception::{PHONE_VIEW_HALF, PedView, Traits, VIEW_HALF};
use crate::rng::Rng;

/// Everyone within this distance of a knock notices it, metres.
pub const NEAR: f64 = 18.0;
/// Those facing it notice it out to this distance, metres.
pub const FAR: f64 = 40.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Role {
    /// Runs from the car.
    Scatter = 0,
    /// Stops, faces the scene and watches.
    Watch = 1,
    /// Stops and films it on its phone.
    Film = 2,
    /// Goes to the one knocked down, kneels by it and helps it up.
    Help = 3,
    /// Goes to the car: yells, gestures, bangs on it.
    Confront = 4,
    /// Walks off, wanting nothing to do with it.
    Leave = 5,
}

/// A bystander's role, and how it plays it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Part {
    pub role: Role,
    /// Seconds before it acts (a reaction, a hesitation).
    pub delay: f64,
    /// m/s it moves at (running, hurrying, walking).
    pub speed: f64,
    /// Seconds it keeps at it (watching, filming, confronting) unless the scene ends first.
    pub duration: f64,
}

/// Whether a pedestrian witnesses a knock at (x, z).
pub fn witnesses(ped: &PedView, traits: &Traits, x: f64, z: f64) -> bool {
    let (rx, rz) = (x - ped.x, z - ped.z);
    let d = libm::hypot(rx, rz);
    if d <= NEAR {
        return true;
    }
    let half = if traits.on_phone { PHONE_VIEW_HALF } else { VIEW_HALF };
    let off = libm::atan2(libm::sin(libm::atan2(rx, rz) - ped.facing), libm::cos(libm::atan2(rx, rz) - ped.facing));
    d <= FAR && off.abs() <= half
}

/// Where the car is, for the bystanders.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Scene {
    /// Still about: close, or moving near.
    CarAbout = 0,
    /// Stopped by the one it knocked down.
    Stopped = 1,
    /// Driven off.
    Gone = 2,
}

/// The role a witness takes: `to_victim` and `to_car` metres away, in `scene`.
pub fn part(traits: &Traits, to_victim: f64, to_car: f64, scene: Scene, rng: &mut Rng) -> Part {
    // -1 calm .. 1 hot-headed, to 0 .. 1.
    let hot = (traits.temperament + 1.0) / 2.0;
    let near = (1.0 - to_victim / FAR).clamp(0.0, 1.0);
    let weights = if scene != Scene::CarAbout {
        let confront = scene == Scene::Stopped && hot > 0.6;
        [
            0.0,
            0.6,
            if traits.on_phone { 0.6 } else { 0.25 },
            (0.3 + 1.2 * near) * (1.2 - hot),
            if confront { 2.2 * (hot - 0.5) * (0.4 + near) } else { 0.0 },
            0.25,
        ]
    } else {
        // The closer the car, the more scatter.
        let danger = (1.0 - to_car / FAR).clamp(0.0, 1.0);
        [1.0 + 2.5 * danger, 0.8, if traits.on_phone { 0.5 } else { 0.15 }, 0.0, 0.0, 0.0]
    };
    let role = match rng.weighted(&weights) {
        0 => Role::Scatter,
        1 => Role::Watch,
        2 => Role::Film,
        3 => Role::Help,
        4 => Role::Confront,
        _ => Role::Leave,
    };
    let a = traits.agility;
    let delay = traits.reaction * rng.range(0.8, 1.6) + rng.range(0.0, 0.6);
    let (speed, duration) = match role {
        Role::Scatter => ((3.5 + 3.0 * a) * rng.range(0.85, 1.0), rng.range(1.5, 3.0)),
        Role::Watch => (0.0, rng.range(6.0, 15.0)),
        Role::Film => (0.0, rng.range(8.0, 20.0)),
        // Hurrying to help.
        Role::Help => ((2.5 + 2.0 * a) * rng.range(0.8, 1.0), rng.range(20.0, 40.0)),
        // Striding to the car, then at it for a while.
        Role::Confront => ((1.8 + 1.2 * a) * rng.range(0.9, 1.1), rng.range(5.0, 12.0) * (0.6 + hot)),
        Role::Leave => (1.4 * rng.range(0.9, 1.1), 0.0),
    };
    Part { role, delay, speed, duration }
}

/// Seconds until a confronting bystander's next bang on the car.
pub fn next_bang(traits: &Traits, rng: &mut Rng) -> f64 {
    let hot = (traits.temperament + 1.0) / 2.0;
    rng.range(0.6, 1.8) * (1.3 - 0.6 * hot)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::evasion::roll;

    fn traits(temperament: f64, on_phone: bool) -> Traits {
        Traits { reaction: 0.5, attentiveness: 1.0, on_phone, agility: 0.7, temperament }
    }

    fn tally(t: &Traits, to_victim: f64, to_car: f64, scene: Scene) -> [usize; 6] {
        let mut out = [0; 6];
        for n in 0..1000 {
            out[part(t, to_victim, to_car, scene, &mut roll(1, n, 7, 0)).role as usize] += 1;
        }
        out
    }

    #[test]
    fn near_it_everyone_notices_further_only_those_facing_it() {
        let t = traits(0.0, false);
        let ped = PedView { id: 1, x: 0.0, z: 0.0, facing: 0.0 };
        assert!(witnesses(&ped, &t, 10.0, -10.0));
        assert!(witnesses(&ped, &t, 0.0, 30.0));
        assert!(!witnesses(&ped, &t, 0.0, -30.0));
        assert!(!witnesses(&ped, &t, 0.0, 50.0));
        // On a phone: a narrow cone.
        assert!(!witnesses(&ped, &traits(0.0, true), 25.0, 15.0));
    }

    #[test]
    fn with_the_car_close_most_scatter_and_once_it_stops_they_help_or_confront() {
        let calm = traits(-0.8, false);
        let moving = tally(&calm, 10.0, 8.0, Scene::CarAbout);
        assert!(moving[0] > 600, "{moving:?}");
        assert_eq!(moving[3] + moving[4] + moving[5], 0);
        // Stopped: the calm and near help; nobody calm confronts.
        let stopped = tally(&calm, 6.0, 8.0, Scene::Stopped);
        assert!(stopped[3] > 400, "{stopped:?}");
        assert_eq!(stopped[4], 0);
        assert_eq!(stopped[0], 0);
        // The hot-headed come at the car.
        let hot = tally(&traits(0.9, false), 6.0, 8.0, Scene::Stopped);
        assert!(hot[4] > 300, "{hot:?}");
        assert!(hot[3] < stopped[3]);
        // Driven off: they help, nobody confronts.
        let gone = tally(&traits(0.9, false), 6.0, 60.0, Scene::Gone);
        assert!(gone[3] > 0 && gone[4] == 0, "{gone:?}");
        // On a phone, more film.
        assert!(
            tally(&traits(0.0, true), 20.0, 20.0, Scene::Stopped)[2]
                > tally(&traits(0.0, false), 20.0, 20.0, Scene::Stopped)[2]
        );
    }

    #[test]
    fn parts_are_seeded_and_shaped() {
        let t = traits(0.3, false);
        assert_eq!(
            part(&t, 10.0, 10.0, Scene::Stopped, &mut roll(2, 3, 4, 0)),
            part(&t, 10.0, 10.0, Scene::Stopped, &mut roll(2, 3, 4, 0))
        );
        for n in 0..200 {
            let scene = [Scene::CarAbout, Scene::Stopped, Scene::Gone][n as usize % 3];
            let p = part(&t, 10.0, 10.0, scene, &mut roll(2, n, 4, 0));
            assert!(p.delay >= 0.4 && p.delay < 1.5);
            match p.role {
                Role::Watch | Role::Film => assert!(p.speed == 0.0 && p.duration > 5.0),
                Role::Scatter => assert!(p.speed > 3.0),
                _ => assert!(p.speed > 1.0),
            }
        }
        let gaps: Vec<f64> = (0..50).map(|n| next_bang(&t, &mut roll(1, n, 0, 0))).collect();
        assert!(gaps.iter().all(|g| (0.4..2.0).contains(g)));
    }
}
