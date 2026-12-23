//! Generated road networks and the reference scenario that checks traffic is the same, bit for
//! bit, natively and in WebAssembly (the CI determinism matrix).

use crate::lanes::{LaneGraph, RoadEdge, V3};
use crate::traffic::{KeepClear, Obstacle, Traffic, TrafficOptions};

fn road(id: String, from: String, to: String, points: [V3; 2], class: &str) -> RoadEdge {
    RoadEdge {
        id,
        road_class: class.into(),
        lanes_forward: 1,
        lanes_backward: 1,
        lane_width: 3.5,
        from,
        to,
        points: points.to_vec(),
        speed_limit: None,
    }
}

/// A `n` x `n` grid of blocks `size` metres across: primary rows, residential columns.
pub fn grid(n: usize, size: f64) -> LaneGraph {
    let mut edges = Vec::new();
    let j = |i: usize, k: usize| format!("j{i}_{k}");
    for i in 0..=n {
        for k in 0..=n {
            let (x, z) = (i as f64 * size, k as f64 * size);
            if i < n {
                let pts = [[x, 0.0, z], [x + size, 0.0, z]];
                edges.push(road(format!("r{i}_{k}"), j(i, k), j(i + 1, k), pts, "primary"));
            }
            if k < n {
                let pts = [[x, 0.0, z], [x, 0.0, z + size]];
                edges.push(road(format!("c{i}_{k}"), j(i, k), j(i, k + 1), pts, "residential"));
            }
        }
    }
    LaneGraph::new(edges)
}

/// The reference scenario: dense traffic on an 8 x 8 grid for 60 s at 120 Hz, around a focus
/// (the player) that drives a lap of it and is an obstacle, with a keep-clear zone ahead of it
/// and two of the nearest cars driven "in the physics" (synced to where they are). Its hash.
pub fn reference_hash() -> String {
    let mut t = Traffic::new(grid(8, 120.0), TrafficOptions::new(2026, 80));
    let dt = 1.0 / 120.0;
    for tick in 0..120 * 60 {
        // The player laps the grid's middle block clockwise at 15 m/s.
        let around = tick as f64 * dt * 15.0 / (4.0 * 240.0);
        let u = (around - libm::floor(around)) * 4.0;
        let (side, f) = (libm::floor(u) as usize, u - libm::floor(u));
        let (x0, z0, x1, z1) = [
            (360.0, 360.0, 600.0, 360.0),
            (600.0, 360.0, 600.0, 600.0),
            (600.0, 600.0, 360.0, 600.0),
            (360.0, 600.0, 360.0, 360.0),
        ][side];
        let (x, z) = (x0 + (x1 - x0) * f, z0 + (z1 - z0) * f);
        let heading = libm::atan2(x1 - x0, z1 - z0);
        t.keep_clear = Some(KeepClear {
            ax: x,
            az: z,
            bx: x + libm::sin(heading) * 200.0,
            bz: z + libm::cos(heading) * 200.0,
            half: 12.0,
        });
        let player = Obstacle { x, z, heading, speed: 15.0, length: 4.4, person: false };
        // The two nearest cars are physical: they go where their lane says, 30 cm off it.
        let mut near: Vec<(f64, u32)> =
            t.cars.iter().map(|c| (libm::hypot(t.position_of(c).x - x, t.position_of(c).z - z), c.id)).collect();
        near.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        for (rank, &(_, id)) in near.iter().enumerate() {
            t.set_physical(id, rank < 2);
        }
        let moves: Vec<(u32, f64, f64, f64)> = t
            .cars
            .iter()
            .filter(|c| c.physical)
            .map(|c| {
                let p = t.point_ahead(c, c.v * dt);
                (c.id, p.x + p.dz * 0.3, p.z - p.dx * 0.3, (c.v + c.a * dt).max(0.0))
            })
            .collect();
        for (id, px, pz, v) in moves {
            t.sync(id, px, pz, v);
        }
        t.step(dt, Some((x, z)), &[player]);
    }
    t.hash()
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_reference_scenario_is_busy_and_repeats() {
        let h = super::reference_hash();
        let cars: usize = h.split(':').next().unwrap().parse().unwrap();
        assert!(cars > 50, "{h}");
        assert_eq!(h, super::reference_hash());
    }
}
