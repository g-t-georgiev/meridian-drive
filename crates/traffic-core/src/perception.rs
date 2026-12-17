//! Pedestrians' perception of cars and the threat they pose: layer 1 of the pedestrian
//! behaviour (docs/pedestrians.md). Later layers (evasion, knock-downs, bystanders, voices)
//! choose what to do from what this layer gives them; it chooses nothing itself.
//!
//! - **Traits.** Each pedestrian has seeded traits, the same for its id and the world's seed on
//!   every platform: a reaction time (0.2 to 1.2 s), attentiveness (some are on their phone),
//!   agility and a temperament (for the bystanders' layer).
//! - **Noticing.** A pedestrian sees a car inside its view cone, out to a distance that its
//!   attentiveness sets (a phone narrows the cone and shortens the reach), and hears it by its
//!   speed (a fast car is loud) and, further, by its horn. A car noticed is remembered for a
//!   moment after it goes out of sight.
//! - **Reacting.** A car is reacted to once it has been noticed for the pedestrian's reaction
//!   time.
//! - **Threat.** The time to collision assumes the car keeps its heading and speed and the
//!   pedestrian stands still: when the car's path passes within `HIT_HALF_WIDTH` of it, the
//!   time until it gets there. The scare (0 .. 1) grows with the approach speed and with how
//!   little time is left once the pedestrian has reacted; a horn adds to it.

use crate::rng::Rng;
use std::collections::BTreeMap;

/// How far either side of a car's path counts as in its way, metres (half a car's width and a
/// person's reach).
pub const HIT_HALF_WIDTH: f64 = 1.6;
/// A car whose path passes this close is a near miss: scary, but less.
pub const NEAR_MISS: f64 = 4.5;
/// Times to collision beyond this scare nobody, seconds.
pub const SCARE_HORIZON: f64 = 4.0;
/// Approach speed that scares the most, m/s.
pub const SCARE_SPEED: f64 = 15.0;
/// Half the view cone, radians: attentive, and on a phone.
pub const VIEW_HALF: f64 = 1.75;
pub const PHONE_VIEW_HALF: f64 = 0.6;
/// How far an attentive pedestrian sees a car, metres.
pub const VIEW_RANGE: f64 = 70.0;
/// How far a car is heard per m/s of its speed, and at most, metres; a horn's reach.
pub const HEAR_PER_SPEED: f64 = 2.0;
pub const HEAR_MAX: f64 = 35.0;
pub const HORN_RANGE: f64 = 60.0;
/// A car out of sight and earshot is remembered this long, seconds.
pub const MEMORY: f64 = 1.5;
/// Of the pedestrians, the share that are on their phone.
pub const PHONE_SHARE: f64 = 0.2;

/// A pedestrian's traits.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Traits {
    /// Seconds from noticing a car to reacting to it.
    pub reaction: f64,
    /// 0 .. 1: how much it looks around (the reach of its sight and hearing).
    pub attentiveness: f64,
    /// Looking at a phone: a narrow view cone, and less heard.
    pub on_phone: bool,
    /// 0 .. 1: how quick on its feet (by age and build; the evasion layer uses it).
    pub agility: f64,
    /// -1 (calm) .. 1 (hot-headed): the bystanders' layer uses it.
    pub temperament: f64,
}

impl Traits {
    /// The traits of pedestrian `id` in a world seeded `seed`.
    pub fn seeded(seed: u32, id: u32) -> Traits {
        // Mix the two into one generator seed, so neighbouring ids aren't alike.
        let mut h = seed ^ 0x9e37_79b9;
        h = (h ^ id).wrapping_mul(0x85eb_ca6b);
        h ^= h >> 13;
        h = h.wrapping_mul(0xc2b2_ae35);
        h ^= h >> 16;
        let mut r = Rng::new(h);
        let on_phone = r.uniform() < PHONE_SHARE;
        // Agility falls with age: most are fit, some slow.
        let age = r.uniform();
        let agility = (1.0 - age * age * 0.8) * r.range(0.8, 1.0);
        // Slower pedestrians also react later.
        let reaction = 0.2 + 0.7 * r.uniform() * (1.3 - 0.5 * agility) + if on_phone { 0.25 } else { 0.0 };
        Traits {
            reaction: reaction.min(1.2),
            attentiveness: if on_phone { r.range(0.15, 0.45) } else { r.range(0.55, 1.0) },
            on_phone,
            agility,
            temperament: r.range(-1.0, 1.0),
        }
    }

    fn view_half(&self) -> f64 {
        if self.on_phone { PHONE_VIEW_HALF } else { VIEW_HALF }
    }
}

/// A pedestrian as perception needs it.
#[derive(Clone, Copy, Debug, Default)]
pub struct PedView {
    pub id: u32,
    pub x: f64,
    pub z: f64,
    /// Where it faces: radians about +y from +z (the game's heading).
    pub facing: f64,
}

/// A car as a pedestrian may perceive it.
#[derive(Clone, Copy, Debug, Default)]
pub struct CarView {
    /// The game's id for it (the player's car, a traffic car).
    pub id: u32,
    pub x: f64,
    pub z: f64,
    /// Radians about +y from +z.
    pub heading: f64,
    /// m/s (negative: reversing).
    pub speed: f64,
    /// Sounding its horn.
    pub horn: bool,
}

/// What a pedestrian makes of one car.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Threat {
    pub car: u32,
    /// In its view cone and range now.
    pub seen: bool,
    /// Heard now (by its speed or its horn).
    pub heard: bool,
    /// Noticed long enough to react (its reaction time).
    pub reacted: bool,
    /// Seconds until the car reaches it, if its path passes within `HIT_HALF_WIDTH`; else
    /// infinite.
    pub ttc: f64,
    /// How close the car's path passes, metres.
    pub miss: f64,
    /// How fast it closes in, m/s.
    pub closing: f64,
    /// Seconds left to act once it has reacted: the time to collision less what is left of the
    /// reaction time (negative: too late).
    pub margin: f64,
    /// 0 .. 1.
    pub scare: f64,
}

/// What a pedestrian has noticed so far: per car, seconds noticed, and seconds since it was
/// last seen or heard.
#[derive(Clone, Debug, Default)]
pub struct Memory {
    cars: BTreeMap<u32, (f64, f64)>,
}

/// One pedestrian's perception for this step: every car it has noticed (seen, heard or
/// remembered), the most threatening first (by scare, then time to collision).
pub fn perceive(ped: &PedView, traits: &Traits, cars: &[CarView], memory: &mut Memory, dt: f64) -> Vec<Threat> {
    let mut out = Vec::new();
    let mut noticed_now: Vec<u32> = Vec::new();
    for car in cars {
        let (rx, rz) = (car.x - ped.x, car.z - ped.z);
        let d = libm::hypot(rx, rz);
        // Seen: in the cone (the angle between where it faces and the car) and in range.
        let bearing = libm::atan2(rx, rz);
        let off = wrap(bearing - ped.facing).abs();
        let reach = VIEW_RANGE * traits.attentiveness;
        let seen = off <= traits.view_half() && d <= reach;
        // Heard: by its speed, or its horn; a phone takes a third off.
        let ear = if traits.on_phone { 0.67 } else { 1.0 };
        let engine = (car.speed.abs() * HEAR_PER_SPEED).min(HEAR_MAX) * ear;
        let heard = d <= engine || (car.horn && d <= HORN_RANGE * ear);
        let entry = memory.cars.entry(car.id).or_insert((0.0, f64::INFINITY));
        if seen || heard {
            entry.0 += dt;
            entry.1 = 0.0;
            noticed_now.push(car.id);
        } else {
            entry.1 += dt;
        }
        if entry.1 > MEMORY || (entry.0 == 0.0 && !(seen || heard)) {
            continue;
        }
        let noticed = entry.0;
        let mut t = threat(ped, car, traits, noticed);
        (t.seen, t.heard) = (seen, heard);
        out.push(t);
    }
    // Forget cars gone for longer than the memory (or no longer given).
    memory.cars.retain(|id, (noticed, since)| {
        let present = cars.iter().any(|c| c.id == *id);
        let keep = present && *since <= MEMORY;
        if !keep {
            *noticed = 0.0;
        }
        keep || noticed_now.contains(id)
    });
    out.sort_by(|a, b| b.scare.total_cmp(&a.scare).then(a.ttc.total_cmp(&b.ttc)).then(a.car.cmp(&b.car)));
    out
}

/// The threat from `car` to a pedestrian that has noticed it for `noticed` seconds.
pub fn threat(ped: &PedView, car: &CarView, traits: &Traits, noticed: f64) -> Threat {
    let (hx, hz) = (libm::sin(car.heading), libm::cos(car.heading));
    let (vx, vz) = (hx * car.speed, hz * car.speed);
    // From the car to the pedestrian.
    let (rx, rz) = (ped.x - car.x, ped.z - car.z);
    let v2 = vx * vx + vz * vz;
    let d = libm::hypot(rx, rz);
    let (t_closest, miss) = if v2 > 1e-6 {
        let t = (rx * vx + rz * vz) / v2;
        (t, libm::hypot(rx - vx * t, rz - vz * t))
    } else {
        (f64::INFINITY, d)
    };
    // Closing speed: how fast the distance shrinks now.
    let closing = if d > 1e-6 { (rx * vx + rz * vz) / d } else { 0.0 };
    let coming = t_closest > 0.0 && t_closest.is_finite();
    let ttc = if coming && miss <= HIT_HALF_WIDTH {
        // When the front of the car's path reaches it (not its centre's closest point).
        let along = libm::sqrt((HIT_HALF_WIDTH * HIT_HALF_WIDTH - miss * miss).max(0.0));
        (t_closest - along / libm::sqrt(v2)).max(0.0)
    } else {
        f64::INFINITY
    };
    let reacted = noticed >= traits.reaction;
    let left_to_react = (traits.reaction - noticed).max(0.0);
    let margin = ttc - left_to_react;
    // Scare: approach speed times urgency; a near miss scares less, a horn more.
    let speed_term = (closing / SCARE_SPEED).clamp(0.0, 1.0);
    let when = if ttc.is_finite() {
        ttc
    } else if coming && miss <= NEAR_MISS {
        t_closest
    } else {
        f64::INFINITY
    };
    let urgency = if when.is_finite() { ((SCARE_HORIZON - when) / SCARE_HORIZON).clamp(0.0, 1.0) } else { 0.0 };
    let path = if ttc.is_finite() {
        1.0
    } else if coming && miss <= NEAR_MISS {
        0.5 * (1.0 - (miss - HIT_HALF_WIDTH) / (NEAR_MISS - HIT_HALF_WIDTH))
    } else {
        0.0
    };
    let horn = if car.horn { 0.2 } else { 0.0 };
    let scare = (libm::sqrt(speed_term * urgency) * path + horn * path.max(0.25)).clamp(0.0, 1.0);
    Threat { car: car.id, seen: false, heard: false, reacted, ttc, miss, closing, margin, scare }
}

fn wrap(a: f64) -> f64 {
    libm::atan2(libm::sin(a), libm::cos(a))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::PI;

    const ALERT: Traits = Traits { reaction: 0.5, attentiveness: 1.0, on_phone: false, agility: 0.8, temperament: 0.0 };
    const PHONE: Traits = Traits { reaction: 0.9, attentiveness: 0.3, on_phone: true, agility: 0.8, temperament: 0.0 };

    /// A pedestrian at the origin facing `facing`; a car `d` metres away to the south (+z),
    /// coming north at `speed` m/s, `lateral` metres to the side of its line.
    fn scene(facing: f64, d: f64, speed: f64, lateral: f64) -> (PedView, CarView) {
        (
            PedView { id: 1, x: 0.0, z: 0.0, facing },
            CarView { id: 7, x: lateral, z: d, heading: PI, speed, horn: false },
        )
    }

    fn run(ped: &PedView, traits: &Traits, car: &CarView, seconds: f64) -> Vec<Threat> {
        let mut memory = Memory::default();
        let mut out = Vec::new();
        for _ in 0..libm::round(seconds * 120.0) as usize {
            out = perceive(ped, traits, &[*car], &mut memory, 1.0 / 120.0);
        }
        out
    }

    #[test]
    fn traits_are_seeded_varied_and_in_range() {
        assert_eq!(Traits::seeded(4, 9), Traits::seeded(4, 9));
        assert_ne!(Traits::seeded(4, 9), Traits::seeded(4, 10));
        assert_ne!(Traits::seeded(4, 9), Traits::seeded(5, 9));
        let all: Vec<Traits> = (0..2000).map(|i| Traits::seeded(1, i)).collect();
        assert!(all.iter().all(|t| (0.2..=1.2).contains(&t.reaction)));
        assert!(all.iter().all(|t| (0.0..=1.0).contains(&t.attentiveness) && (0.0..=1.0).contains(&t.agility)));
        let phones = all.iter().filter(|t| t.on_phone).count() as f64 / all.len() as f64;
        assert!((phones - PHONE_SHARE).abs() < 0.04, "{phones}");
        let quick = all.iter().filter(|t| t.reaction < 0.5).count();
        let slow = all.iter().filter(|t| t.reaction > 0.9).count();
        assert!(quick > 100 && slow > 100, "{quick} quick, {slow} slow");
    }

    #[test]
    fn time_to_collision_for_a_car_coming_straight_at_it_and_none_for_one_passing_by() {
        // 30 m away at 15 m/s: there in 2 s, less the 1.6 m it reaches from the path.
        let (ped, car) = scene(PI, 30.0, 15.0, 0.0);
        let t = threat(&ped, &car, &ALERT, 1.0);
        assert!((t.ttc - (30.0 - HIT_HALF_WIDTH) / 15.0).abs() < 1e-9, "{}", t.ttc);
        assert!((t.closing - 15.0).abs() < 1e-9);
        // 3 m to the side: a near miss, no collision, but some scare.
        let (ped, car) = scene(PI, 30.0, 15.0, 3.0);
        let t = threat(&ped, &car, &ALERT, 1.0);
        assert!(t.ttc.is_infinite() && (t.miss - 3.0).abs() < 1e-9);
        // Going away: nothing.
        let (ped, mut car) = scene(PI, 30.0, 15.0, 0.0);
        car.heading = 0.0;
        let t = threat(&ped, &car, &ALERT, 1.0);
        assert!(t.ttc.is_infinite() && t.scare == 0.0);
    }

    #[test]
    fn the_scare_grows_with_speed_and_urgency() {
        let scare = |d: f64, v: f64, lateral: f64| {
            let (ped, car) = scene(PI, d, v, lateral);
            threat(&ped, &car, &ALERT, 1.0).scare
        };
        // Fast and close is worst; slow or far is mild.
        assert!(scare(20.0, 20.0, 0.0) > 0.7);
        assert!(scare(20.0, 20.0, 0.0) > scare(20.0, 8.0, 0.0));
        assert!(scare(20.0, 8.0, 0.0) > scare(60.0, 8.0, 0.0));
        assert_eq!(scare(100.0, 10.0, 0.0), 0.0);
        // A near miss is scary, but less than a hit; far to the side, nothing.
        assert!(scare(20.0, 15.0, 3.0) > 0.0 && scare(20.0, 15.0, 3.0) < scare(20.0, 15.0, 0.0));
        assert_eq!(scare(20.0, 15.0, 8.0), 0.0);
    }

    #[test]
    fn it_sees_what_it_faces_hears_a_fast_car_behind_and_reacts_after_its_reaction_time() {
        // Facing the car (south): seen.
        let (ped, car) = scene(0.0, 40.0, 5.0, 0.0);
        let seen = run(&ped, &ALERT, &CarView { speed: 0.0, ..car }, 0.1);
        assert!(seen[0].seen && !seen[0].heard);
        // Facing away (north), a slow car 40 m behind: not noticed at all.
        let (ped, car) = scene(PI, 40.0, 5.0, 0.0);
        assert!(run(&ped, &ALERT, &car, 0.5).is_empty());
        // A fast one behind is heard within its engine's reach (18 m/s: 35 m).
        let (ped, car) = scene(PI, 30.0, 18.0, 0.0);
        let car = CarView { speed: 18.0, ..car };
        let t = perceive(&ped, &ALERT, &[car], &mut Memory::default(), 1.0 / 120.0);
        assert!(t[0].heard && !t[0].seen && !t[0].reacted);
        // Reacting takes its reaction time (0.5 s).
        let mut memory = Memory::default();
        let mut first_reacted = None;
        for k in 1..=120 {
            let t = perceive(&ped, &ALERT, &[CarView { speed: 0.0, horn: true, ..car }], &mut memory, 1.0 / 120.0);
            if t[0].reacted && first_reacted.is_none() {
                first_reacted = Some(k as f64 / 120.0);
            }
        }
        assert!((first_reacted.unwrap() - 0.5).abs() < 0.01);
    }

    #[test]
    fn on_a_phone_it_notices_later_and_a_horn_gets_through() {
        // A car coming from the side at 20 m, slowly: an attentive pedestrian sees it, one on
        // its phone (narrow cone, short reach) doesn't.
        let ped = PedView { id: 1, x: 0.0, z: 0.0, facing: 0.0 };
        let car = CarView { id: 7, x: 20.0, z: 0.0, heading: -PI / 2.0, speed: 4.0, horn: false };
        assert!(!run(&ped, &ALERT, &car, 0.2).is_empty());
        assert!(run(&ped, &PHONE, &car, 0.2).is_empty());
        // The horn: heard, and the scare goes up.
        let honking = CarView { horn: true, ..car };
        let t = run(&ped, &PHONE, &honking, 0.2);
        assert!(t[0].heard);
        assert!(threat(&ped, &honking, &PHONE, 1.0).scare > threat(&ped, &car, &PHONE, 1.0).scare);
    }

    #[test]
    fn a_car_out_of_sight_is_remembered_briefly_then_forgotten() {
        let (ped, car) = scene(0.0, 40.0, 0.0, 0.0);
        let mut memory = Memory::default();
        for _ in 0..60 {
            perceive(&ped, &ALERT, &[car], &mut memory, 1.0 / 120.0);
        }
        // It turns away: still remembered for MEMORY seconds, then not.
        let away = PedView { facing: PI, ..ped };
        let after = |memory: &mut Memory, s: f64| {
            let mut out = Vec::new();
            for _ in 0..libm::round(s * 120.0) as usize {
                out = perceive(&away, &ALERT, &[car], memory, 1.0 / 120.0);
            }
            out
        };
        assert_eq!(after(&mut memory, 1.0).len(), 1);
        assert!(after(&mut memory, 1.0).is_empty());
    }

    #[test]
    fn the_most_threatening_car_comes_first() {
        // Facing them (south), so both are seen.
        let ped = PedView { id: 1, x: 0.0, z: 0.0, facing: 0.0 };
        let slow = CarView { id: 1, x: 0.0, z: 25.0, heading: PI, speed: 5.0, horn: false };
        let fast = CarView { id: 2, x: 0.0, z: 30.0, heading: PI, speed: 20.0, horn: false };
        let t = perceive(&ped, &ALERT, &[slow, fast], &mut Memory::default(), 1.0 / 120.0);
        assert_eq!(t.iter().map(|t| t.car).collect::<Vec<_>>(), [2, 1]);
    }
}
