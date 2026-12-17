//! JavaScript bindings for pedestrians' perception and evasion (traffic_core::perception and
//! traffic_core::evasion): layers 1 and 2 of their behaviour, deterministic in every browser.

use std::collections::BTreeMap;
use traffic_core::evasion::{choose, roll, should_evade};
use traffic_core::perception::{CarView, Memory, PedView, Traits, perceive};
use wasm_bindgen::prelude::*;

/// Floats per pedestrian passed to `Perceiver::perceive`: id, x, z, facing, free to evade
/// (0 / 1), and the way it would rather evade (x, z; 0, 0 for none).
pub const PERCEIVE_PED_FIELDS: usize = 7;
/// Floats per car passed to it: id, x, z, heading, speed, horn (0 / 1).
pub const PERCEIVE_CAR_FIELDS: usize = 6;
/// Threats returned per pedestrian, at most (the most threatening first).
pub const PERCEIVE_THREATS: usize = 3;
/// Floats per threat: car id, seen, heard, reacted (0 / 1), time to collision (-1: none),
/// miss distance, closing speed, margin (-1e9: none), scare.
pub const PERCEIVE_THREAT_FIELDS: usize = 9;
/// Floats of an evasion, after a pedestrian's threats: move (-1: none; else
/// traffic_core::evasion::Move), car id, direction x, z, delay, speed, distance, hold, lift.
pub const EVASION_FIELDS: usize = 9;
/// Floats per traits: reaction, attentiveness, on phone (0 / 1), agility, temperament.
pub const TRAITS_FIELDS: usize = 5;

#[wasm_bindgen]
pub struct Perceiver {
    seed: u32,
    memories: BTreeMap<u32, Memory>,
    /// Per pedestrian: evasions so far (each one's roll differs).
    evasions: BTreeMap<u32, u32>,
    free: Vec<(bool, (f64, f64))>,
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
            free: Vec::new(),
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

    /// One step of `dt` seconds for the pedestrians given (`PERCEIVE_PED_FIELDS` each) among
    /// the cars given (`PERCEIVE_CAR_FIELDS` each). Per pedestrian, in order: its id, how many
    /// threats follow (up to `PERCEIVE_THREATS`), then `PERCEIVE_THREATS` slots of
    /// `PERCEIVE_THREAT_FIELDS`, then an evasion (`EVASION_FIELDS`): for a pedestrian free to
    /// evade, whose top threat calls for it. A pedestrian not given forgets what it had noticed.
    pub fn perceive(&mut self, peds: &[f64], cars: &[f64], dt: f64) -> Vec<f64> {
        self.peds.clear();
        self.free.clear();
        for p in peds.as_chunks::<PERCEIVE_PED_FIELDS>().0 {
            self.peds.push(PedView { id: p[0] as u32, x: p[1], z: p[2], facing: p[3] });
            self.free.push((p[4] != 0.0, (p[5], p[6])));
        }
        self.cars.clear();
        for c in cars.as_chunks::<PERCEIVE_CAR_FIELDS>().0 {
            self.cars.push(CarView {
                id: c[0] as u32,
                x: c[1],
                z: c[2],
                heading: c[3],
                speed: c[4],
                horn: c[5] != 0.0,
            });
        }
        let ids: Vec<u32> = self.peds.iter().map(|p| p.id).collect();
        self.memories.retain(|id, _| ids.contains(id));
        self.traits.retain(|id, _| ids.contains(id));
        self.evasions.retain(|id, _| ids.contains(id));
        let stride = 2 + PERCEIVE_THREATS * PERCEIVE_THREAT_FIELDS + EVASION_FIELDS;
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
            let (free, hint) = self.free[k];
            let top = threats.first().filter(|t| free && should_evade(t));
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
