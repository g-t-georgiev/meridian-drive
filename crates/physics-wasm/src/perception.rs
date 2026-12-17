//! JavaScript bindings for pedestrians' perception, evasion and contact with cars
//! (traffic_core::perception, evasion and contact): layers 1 to 3 of their behaviour,
//! deterministic in every browser.

use std::collections::BTreeMap;
use traffic_core::bystander::{Scene, next_bang, part, witnesses};
use traffic_core::contact::{CarSize, get_up, knock};
use traffic_core::evasion::{choose, roll, should_evade};
use traffic_core::perception::{CarView, Memory, PedView, Traits, perceive};
use wasm_bindgen::prelude::*;

/// Floats per pedestrian passed to `Perceiver::perceive`: id, x, z, facing, its state (0 free,
/// 1 evading: may be hit, 2 knocked down: neither), and the way it would rather evade (x, z;
/// 0, 0 for none).
pub const PERCEIVE_PED_FIELDS: usize = 7;
/// Floats per car passed to it: id, x, z, heading, speed, horn (0 / 1), half its length and
/// half its width (0: a usual car's).
pub const PERCEIVE_CAR_FIELDS: usize = 8;
/// Threats returned per pedestrian, at most (the most threatening first).
pub const PERCEIVE_THREATS: usize = 3;
/// Floats per threat: car id, seen, heard, reacted (0 / 1), time to collision (-1: none),
/// miss distance, closing speed, margin (-1e9: none), scare.
pub const PERCEIVE_THREAT_FIELDS: usize = 9;
/// Floats of an evasion, after a pedestrian's threats: move (-1: none; else
/// traffic_core::evasion::Move), car id, direction x, z, delay, speed, distance, hold, lift.
pub const EVASION_FIELDS: usize = 9;
/// Floats of a knock, after the evasion: outcome (-1: none; else
/// traffic_core::contact::Outcome), car id, severity, thrown (x, up, z), spin, tumble, seconds
/// down.
pub const KNOCK_FIELDS: usize = 9;
/// Floats of a get-up: recovery (traffic_core::contact::Recovery), seconds to rise, seconds
/// after.
pub const GET_UP_FIELDS: usize = 3;
/// Floats of a bystander's part: role (traffic_core::bystander::Role), delay, speed, duration.
pub const PART_FIELDS: usize = 4;
/// Floats per traits: reaction, attentiveness, on phone (0 / 1), agility, temperament.
pub const TRAITS_FIELDS: usize = 5;

#[wasm_bindgen]
pub struct Perceiver {
    seed: u32,
    memories: BTreeMap<u32, Memory>,
    /// Per pedestrian: evasions, knocks and get-ups so far (each one's roll differs).
    evasions: BTreeMap<u32, u32>,
    modes: Vec<(u8, (f64, f64))>,
    sizes: Vec<CarSize>,
    traits: BTreeMap<u32, Traits>,
    peds: Vec<PedView>,
    cars: Vec<CarView>,
}

#[wasm_bindgen]
impl Perceiver {
    #[wasm_bindgen(constructor)]
    pub fn new(seed: u32) -> Perceiver {
        Perceiver {
            seed,
            memories: BTreeMap::new(),
            evasions: BTreeMap::new(),
            modes: Vec::new(),
            sizes: Vec::new(),
            traits: BTreeMap::new(),
            peds: Vec::new(),
            cars: Vec::new(),
        }
    }

    /// Pedestrian `id`'s traits (`TRAITS_FIELDS` floats).
    pub fn traits(&self, id: u32) -> Vec<f64> {
        let t = Traits::seeded(self.seed, id);
        vec![t.reaction, t.attentiveness, f64::from(u8::from(t.on_phone)), t.agility, t.temperament]
    }

    /// How pedestrian `id`, knocked down with `severity`, gets up `car_distance` metres from the
    /// car (`GET_UP_FIELDS` floats).
    pub fn get_up(&mut self, id: u32, severity: f64, car_distance: f64) -> Vec<f64> {
        let traits = Traits::seeded(self.seed, id);
        let mut rng = self.next_roll(id, u32::MAX);
        let g = get_up(severity, car_distance, &traits, &mut rng);
        vec![f64::from(g.recovery as u8), g.rise, g.after]
    }

    /// Whether pedestrian `id` at (x, z) facing `facing` witnesses a knock at (kx, kz).
    #[allow(clippy::too_many_arguments)]
    pub fn witnesses(&self, id: u32, x: f64, z: f64, facing: f64, kx: f64, kz: f64) -> bool {
        witnesses(&PedView { id, x, z, facing }, &Traits::seeded(self.seed, id), kx, kz)
    }

    /// The part bystander `id` takes, `to_victim` and `to_car` metres away, the car about (0),
    /// stopped by the victim (1) or gone (2) (`PART_FIELDS` floats).
    pub fn bystander(&mut self, id: u32, to_victim: f64, to_car: f64, scene: u8) -> Vec<f64> {
        let scene = match scene {
            1 => Scene::Stopped,
            2 => Scene::Gone,
            _ => Scene::CarAbout,
        };
        let traits = Traits::seeded(self.seed, id);
        let mut rng = self.next_roll(id, u32::MAX - 1);
        let p = part(&traits, to_victim, to_car, scene, &mut rng);
        vec![f64::from(p.role as u8), p.delay, p.speed, p.duration]
    }

    /// Seconds until confronting bystander `id` bangs on the car again.
    pub fn next_bang(&mut self, id: u32) -> f64 {
        let traits = Traits::seeded(self.seed, id);
        let mut rng = self.next_roll(id, u32::MAX - 2);
        next_bang(&traits, &mut rng)
    }

    /// One step of `dt` seconds for the pedestrians given (`PERCEIVE_PED_FIELDS` each) among
    /// the cars given (`PERCEIVE_CAR_FIELDS` each). Per pedestrian, in order: its id, how many
    /// threats follow (up to `PERCEIVE_THREATS`), then `PERCEIVE_THREATS` slots of
    /// `PERCEIVE_THREAT_FIELDS`, then an evasion (`EVASION_FIELDS`): for a pedestrian free to
    /// evade, whose top threat calls for it; then a knock (`KNOCK_FIELDS`): for one not down, a
    /// car touching it (which wins over an evasion). A pedestrian not given forgets what it had
    /// noticed.
    pub fn perceive(&mut self, peds: &[f64], cars: &[f64], dt: f64) -> Vec<f64> {
        self.peds.clear();
        self.modes.clear();
        for p in peds.as_chunks::<PERCEIVE_PED_FIELDS>().0 {
            self.peds.push(PedView { id: p[0] as u32, x: p[1], z: p[2], facing: p[3] });
            self.modes.push((p[4] as u8, (p[5], p[6])));
        }
        self.cars.clear();
        self.sizes.clear();
        for c in cars.as_chunks::<PERCEIVE_CAR_FIELDS>().0 {
            self.cars.push(CarView {
                id: c[0] as u32,
                x: c[1],
                z: c[2],
                heading: c[3],
                speed: c[4],
                horn: c[5] != 0.0,
            });
            let usual = CarSize::default();
            self.sizes.push(CarSize {
                half_length: if c[6] > 0.0 { c[6] } else { usual.half_length },
                half_width: if c[7] > 0.0 { c[7] } else { usual.half_width },
            });
        }
        let ids: Vec<u32> = self.peds.iter().map(|p| p.id).collect();
        self.memories.retain(|id, _| ids.contains(id));
        self.traits.retain(|id, _| ids.contains(id));
        self.evasions.retain(|id, _| ids.contains(id));
        let stride = 2 + PERCEIVE_THREATS * PERCEIVE_THREAT_FIELDS + EVASION_FIELDS + KNOCK_FIELDS;
        let mut out = vec![0.0; self.peds.len() * stride];
        for (k, ped) in self.peds.iter().enumerate() {
            let traits = *self.traits.entry(ped.id).or_insert_with(|| Traits::seeded(self.seed, ped.id));
            let memory = self.memories.entry(ped.id).or_default();
            let threats = perceive(ped, &traits, &self.cars, memory, dt);
            let o = k * stride;
            out[o] = f64::from(ped.id);
            out[o + 1] = threats.len().min(PERCEIVE_THREATS) as f64;
            for (n, t) in threats.iter().take(PERCEIVE_THREATS).enumerate() {
                let f = o + 2 + n * PERCEIVE_THREAT_FIELDS;
                out[f..f + PERCEIVE_THREAT_FIELDS].copy_from_slice(&[
                    f64::from(t.car),
                    f64::from(u8::from(t.seen)),
                    f64::from(u8::from(t.heard)),
                    f64::from(u8::from(t.reacted)),
                    if t.ttc.is_finite() { t.ttc } else { -1.0 },
                    t.miss,
                    t.closing,
                    if t.margin.is_finite() { t.margin } else { -1e9 },
                    t.scare,
                ]);
            }
            let e = o + 2 + PERCEIVE_THREATS * PERCEIVE_THREAT_FIELDS;
            out[e] = -1.0;
            let h = e + EVASION_FIELDS;
            out[h] = -1.0;
            let (mode, hint) = self.modes[k];
            // A car touching it (the first that does, in the order given).
            if mode != 2 {
                let mut hit = None;
                for (car, size) in self.cars.iter().zip(&self.sizes) {
                    let n = self.evasions.entry(ped.id).or_default();
                    let mut rng = roll(self.seed, ped.id, car.id, *n);
                    if let Some(kn) = knock(ped, &traits, car, size, &mut rng) {
                        *n += 1;
                        hit = Some(kn);
                        break;
                    }
                }
                if let Some(kn) = hit {
                    out[h..h + KNOCK_FIELDS].copy_from_slice(&[
                        f64::from(kn.outcome as u8),
                        f64::from(kn.car),
                        kn.severity,
                        kn.vx,
                        kn.vy,
                        kn.vz,
                        kn.spin,
                        kn.tumble,
                        kn.down,
                    ]);
                    continue;
                }
            }
            let top = threats.first().filter(|t| mode == 0 && should_evade(t));
            if let Some((t, car)) = top.and_then(|t| self.cars.iter().find(|c| c.id == t.car).map(|c| (t, c))) {
                let n = self.evasions.entry(ped.id).or_default();
                let mut rng = roll(self.seed, ped.id, car.id, *n);
                *n += 1;
                let v = choose(ped, &traits, t, car, &self.cars, hint, &mut rng);
                out[e..e + EVASION_FIELDS].copy_from_slice(&[
                    f64::from(v.action as u8),
                    f64::from(v.car),
                    v.dir_x,
                    v.dir_z,
                    v.delay,
                    v.speed,
                    v.distance,
                    v.hold,
                    v.lift,
                ]);
            }
        }
        out
    }
}

impl Perceiver {
    /// The next roll for pedestrian `id` (its count of choices so far, `tag` per kind).
    fn next_roll(&mut self, id: u32, tag: u32) -> traffic_core::rng::Rng {
        let n = self.evasions.entry(id).or_default();
        let rng = roll(self.seed, id, tag, *n);
        *n += 1;
        rng
    }
}
