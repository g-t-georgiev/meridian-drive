//! JavaScript bindings for pedestrians' perception (traffic_core::perception): layer 1 of their
//! behaviour, deterministic in every browser.

use std::collections::BTreeMap;
use traffic_core::perception::{CarView, Memory, PedView, Traits, perceive};
use wasm_bindgen::prelude::*;

/// Floats per pedestrian passed to `Perceiver::perceive`: id, x, z, facing.
pub const PERCEIVE_PED_FIELDS: usize = 4;
/// Floats per car passed to it: id, x, z, heading, speed, horn (0 / 1).
pub const PERCEIVE_CAR_FIELDS: usize = 6;
/// Threats returned per pedestrian, at most (the most threatening first).
pub const PERCEIVE_THREATS: usize = 3;
/// Floats per threat: car id, seen, heard, reacted (0 / 1), time to collision (-1: none),
/// miss distance, closing speed, margin (-1e9: none), scare.
pub const PERCEIVE_THREAT_FIELDS: usize = 9;
/// Floats per traits: reaction, attentiveness, on phone (0 / 1), agility, temperament.
pub const TRAITS_FIELDS: usize = 5;

#[wasm_bindgen]
pub struct Perceiver {
    seed: u32,
    memories: BTreeMap<u32, Memory>,
    traits: BTreeMap<u32, Traits>,
    peds: Vec<PedView>,
    cars: Vec<CarView>,
}

#[wasm_bindgen]
impl Perceiver {
    #[wasm_bindgen(constructor)]
    pub fn new(seed: u32) -> Perceiver {
        Perceiver { seed, memories: BTreeMap::new(), traits: BTreeMap::new(), peds: Vec::new(), cars: Vec::new() }
    }

    /// Pedestrian `id`'s traits (`TRAITS_FIELDS` floats).
    pub fn traits(&self, id: u32) -> Vec<f64> {
        let t = Traits::seeded(self.seed, id);
        vec![t.reaction, t.attentiveness, f64::from(u8::from(t.on_phone)), t.agility, t.temperament]
    }

    /// One step of `dt` seconds for the pedestrians given (`PERCEIVE_PED_FIELDS` each) among
    /// the cars given (`PERCEIVE_CAR_FIELDS` each). Per pedestrian, in order: its id, how many
    /// threats follow (up to `PERCEIVE_THREATS`), then `PERCEIVE_THREATS` slots of
    /// `PERCEIVE_THREAT_FIELDS`. A pedestrian not given forgets what it had noticed.
    pub fn perceive(&mut self, peds: &[f64], cars: &[f64], dt: f64) -> Vec<f64> {
        self.peds.clear();
        for p in peds.as_chunks::<PERCEIVE_PED_FIELDS>().0 {
            self.peds.push(PedView { id: p[0] as u32, x: p[1], z: p[2], facing: p[3] });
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
        let stride = 2 + PERCEIVE_THREATS * PERCEIVE_THREAT_FIELDS;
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
        }
        out
    }
}
