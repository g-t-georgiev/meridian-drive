//! JavaScript bindings for the traffic model (crates/traffic-core), in the same module as the
//! physics, so race traffic is computed bit for bit the same in every browser.

use traffic_core::{KeepClear, LaneGraph, LaneKind, Obstacle, Traffic, TrafficCar, TrafficOptions};
use wasm_bindgen::prelude::*;

/// Floats per car in `TrafficSim::cars`: id, lane, station, speed, acceleration, dodge,
/// physical (0 / 1), distance off its lane, granted connector (-1: none), paint, pace, length,
/// seconds still, seconds waited, then its centre x, y, z, the direction it points in dx, dz and
/// its grade.
pub const TRAFFIC_CAR_FIELDS: usize = 20;
/// Floats per obstacle passed to `TrafficSim::step`: x, z, heading, speed, length, person (0 / 1).
pub const TRAFFIC_OBSTACLE_FIELDS: usize = 6;

#[wasm_bindgen]
pub struct TrafficSim {
    traffic: Traffic,
    obstacles: Vec<Obstacle>,
}

#[wasm_bindgen]
impl TrafficSim {
    /// Traffic on the driven roads of `edges_json` (the road graph's edges, JSON).
    #[wasm_bindgen(constructor)]
    pub fn new(edges_json: &str, seed: u32, density: u32, radius: f64, spawn_min: f64) -> Result<TrafficSim, JsError> {
        let graph = LaneGraph::from_json(edges_json).map_err(|e| JsError::new(&e))?;
        let options = TrafficOptions { seed, density: density as usize, radius, spawn_min };
        Ok(TrafficSim { traffic: Traffic::new(graph, options), obstacles: Vec::new() })
    }

    /// One step of `dt` seconds around the focus (x, z) when `has_focus`, with `obstacles`
    /// (`TRAFFIC_OBSTACLE_FIELDS` floats each).
    pub fn step(&mut self, dt: f64, has_focus: bool, x: f64, z: f64, obstacles: &[f64]) {
        self.obstacles.clear();
        for o in obstacles.as_chunks::<TRAFFIC_OBSTACLE_FIELDS>().0 {
            self.obstacles.push(Obstacle {
                x: o[0],
                z: o[1],
                heading: o[2],
                speed: o[3],
                length: o[4],
                person: o[5] != 0.0,
            });
        }
        self.traffic.step(dt, has_focus.then_some((x, z)), &self.obstacles);
    }

    /// Every car's state, `TRAFFIC_CAR_FIELDS` floats each, in the traffic's order.
    pub fn cars(&self) -> Vec<f64> {
        let t = &self.traffic;
        let mut out = Vec::with_capacity(t.cars.len() * TRAFFIC_CAR_FIELDS);
        for c in &t.cars {
            write_car(t, c, &mut out);
        }
        out
    }

    /// One car's state, `TRAFFIC_CAR_FIELDS` floats (empty: no such car).
    pub fn car(&self, id: u32) -> Vec<f64> {
        let t = &self.traffic;
        let mut out = Vec::with_capacity(TRAFFIC_CAR_FIELDS);
        if let Some(i) = t.index_of(id) {
            write_car(t, &t.cars[i], &mut out);
        }
        out
    }

    /// Ids of the cars that sounded their horn in the last step.
    pub fn honks(&self) -> Vec<u32> {
        self.traffic.honks.clone()
    }

    /// Whether a car is driven in the physics (near the player) rather than moved here.
    pub fn set_physical(&mut self, id: u32, physical: bool) {
        self.traffic.set_physical(id, physical);
    }

    /// Takes a synced car back from the physics where it is: its centre and the direction
    /// (dx, dz) it points in.
    pub fn release(&mut self, id: u32, x: f64, z: f64, dx: f64, dz: f64) {
        self.traffic.release(id, x, z, dx, dz);
    }

    /// Where a physical car is now (its centre) and its speed.
    pub fn sync(&mut self, id: u32, x: f64, z: f64, speed: f64) {
        self.traffic.sync(id, x, z, speed);
    }

    /// The point `ahead` metres along a car's lanes: x, y, z, dx, dz, grade (empty: no such car).
    pub fn point_ahead(&self, id: u32, ahead: f64) -> Vec<f64> {
        let t = &self.traffic;
        t.index_of(id).map_or_else(Vec::new, |i| {
            let p = t.point_ahead(&t.cars[i], ahead);
            vec![p.x, p.y, p.z, p.dx, p.dz, p.grade]
        })
    }

    /// Puts a car on `lane` at station `s` going `v` m/s; its id.
    pub fn place(&mut self, lane: u32, s: f64, v: f64, pace: f64, paint: u32) -> u32 {
        self.traffic.place(lane as usize, s, v, pace, paint as usize)
    }

    /// Takes a car out (a wreck the game gives up on).
    pub fn remove(&mut self, id: u32) {
        self.traffic.remove(id);
    }

    /// Drops every car.
    pub fn clear(&mut self) {
        self.traffic.clear();
    }

    /// No car appears within `half` metres of the segment (ax, az) .. (bx, bz).
    pub fn set_keep_clear(&mut self, ax: f64, az: f64, bx: f64, bz: f64, half: f64) {
        self.traffic.keep_clear = Some(KeepClear { ax, az, bx, bz, half });
    }

    pub fn clear_keep_clear(&mut self) {
        self.traffic.keep_clear = None;
    }

    #[wasm_bindgen(getter)]
    pub fn density(&self) -> u32 {
        self.traffic.density as u32
    }

    #[wasm_bindgen(setter)]
    pub fn set_density(&mut self, density: u32) {
        self.traffic.density = density as usize;
    }

    /// `<cars>:<hex>` digest of every car's state, for determinism checks.
    pub fn hash(&self) -> String {
        self.traffic.hash()
    }

    pub fn lane_count(&self) -> u32 {
        self.traffic.graph.lanes.len() as u32
    }

    /// Whether lane `lane` is a connector through a junction (else a road lane).
    pub fn lane_is_connector(&self, lane: u32) -> bool {
        self.traffic.graph.lanes.get(lane as usize).is_some_and(|l| l.kind == LaneKind::Connector)
    }

    /// The lane's id (`<road>:f0`, `<road>:b1`, `<junction>:<from>><to>`).
    pub fn lane_id(&self, lane: u32) -> String {
        self.traffic.graph.lanes.get(lane as usize).map_or_else(String::new, |l| l.id.clone())
    }

    /// The lane's points, x, y, z each.
    pub fn lane_points(&self, lane: u32) -> Vec<f64> {
        self.traffic
            .graph
            .lanes
            .get(lane as usize)
            .map_or_else(Vec::new, |l| l.points.iter().flatten().copied().collect())
    }

    /// The lane ids that follow it.
    pub fn lane_next(&self, lane: u32) -> Vec<u32> {
        self.traffic
            .graph
            .lanes
            .get(lane as usize)
            .map_or_else(Vec::new, |l| l.next.iter().map(|&n| n as u32).collect())
    }
}

/// Runs the traffic reference scenario and returns its hash (compare with the native build's
/// `--example traffic-reference`).
#[wasm_bindgen]
pub fn traffic_reference_hash() -> String {
    traffic_core::scenario::reference_hash()
}

fn write_car(t: &Traffic, c: &TrafficCar, out: &mut Vec<f64>) {
    let p = t.position_of(c);
    out.extend_from_slice(&[
        f64::from(c.id),
        c.lane() as f64,
        c.s,
        c.v,
        c.a,
        c.dodge,
        f64::from(u8::from(c.physical)),
        c.off_lane,
        c.granted.map_or(-1.0, |g| g as f64),
        c.paint as f64,
        c.pace,
        c.length,
        c.still,
        c.waited,
        p.x,
        p.y,
        p.z,
        p.dx,
        p.dz,
        p.grade,
    ]);
}
