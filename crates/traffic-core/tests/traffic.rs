//! The traffic model's behaviour on small generated road networks.

use std::collections::HashMap;
use std::f64::consts::PI;
use traffic_core::idm::{IDM, idm_accel};
use traffic_core::lanes::V3;
use traffic_core::traffic::DODGE;
use traffic_core::{KeepClear, LaneGraph, LaneKind, Obstacle, RoadEdge, Traffic, TrafficOptions};

fn road(id: &str, from: &str, to: &str, points: &[V3], class: &str) -> RoadEdge {
    RoadEdge {
        id: id.into(),
        road_class: class.into(),
        lanes_forward: 1,
        lanes_backward: 1,
        lane_width: 3.5,
        from: from.into(),
        to: to.into(),
        points: points.to_vec(),
        speed_limit: None,
    }
}

/// A crossroads at the origin: a primary road east-west, a residential one north-south.
fn crossroads() -> LaneGraph {
    LaneGraph::new(vec![
        road("w", "W", "C", &[[-200.0, 0.0, 0.0], [0.0, 0.0, 0.0]], "primary"),
        road("e", "C", "E", &[[0.0, 0.0, 0.0], [200.0, 0.0, 0.0]], "primary"),
        road("n", "N", "C", &[[0.0, 0.0, -200.0], [0.0, 0.0, 0.0]], "residential"),
        road("s", "C", "S", &[[0.0, 0.0, 0.0], [0.0, 0.0, 200.0]], "residential"),
    ])
}

use traffic_core::scenario::grid;

fn lane(g: &LaneGraph, id: &str) -> usize {
    g.lane_by_id(id).unwrap_or_else(|| panic!("no lane {id}")).index
}

fn junction(g: &LaneGraph, id: &str) -> usize {
    g.junctions.iter().position(|j| j == id).unwrap()
}

/// The connector from lane `from` into lane `to`.
fn conn(g: &LaneGraph, from: &str, to: &str) -> usize {
    let (a, b) = (lane(g, from), lane(g, to));
    g.lanes.iter().find(|l| l.kind == LaneKind::Connector && l.source == Some(a) && l.next[0] == b).unwrap().index
}

fn close(a: f64, b: f64, tol: f64) -> bool {
    (a - b).abs() < tol
}

#[test]
fn two_lanes_per_two_way_road_connectors_through_junctions_u_turns_at_dead_ends() {
    let g = crossroads();
    assert_eq!(g.road_lane_count(), 8);
    // 4 roads in at the crossroads, 3 ways on each; one U-turn at each dead end.
    assert_eq!(g.connectors[junction(&g, "C")].len(), 12);
    for end in ["W", "E", "N", "S"] {
        assert_eq!(g.connectors[junction(&g, end)].len(), 1);
    }
    // Eastbound on 'w' (forward, +x) drives on the right of travel: south of the centre (+z).
    let east = &g.lanes[lane(&g, "w:f0")];
    assert!(close(east.point_at(50.0).z, 1.75, 1e-9) && close(east.point_at(50.0).dx, 1.0, 1e-9));
    let west = &g.lanes[lane(&g, "w:b0")];
    assert!(close(west.point_at(50.0).z, -1.75, 1e-9) && close(west.point_at(50.0).dx, -1.0, 1e-9));
    // Lanes stop short of the junction; the connector joins them.
    assert!(close(east.length, 184.0, 0.5));
    assert!(east.next.iter().all(|&c| g.lanes[c].kind == LaneKind::Connector));
}

#[test]
fn turns_left_is_positive_crossing_and_merging_paths_conflict() {
    let g = crossroads();
    let straight_east = conn(&g, "w:f0", "e:f0");
    let straight_west = conn(&g, "e:b0", "w:b0");
    // Eastbound (+x), turning to the north (-z) is a left turn.
    let left_from_west = conn(&g, "w:f0", "n:b0");
    let right_from_west = conn(&g, "w:f0", "s:f0");
    assert!(g.lanes[straight_east].turn.abs() < 0.05);
    assert!(close(g.lanes[left_from_west].turn, PI / 2.0, 0.05));
    assert!(close(g.lanes[right_from_west].turn, -PI / 2.0, 0.05));
    assert!(!g.conflicts(straight_east, straight_west));
    assert!(g.conflicts(left_from_west, straight_west));
    // Southbound turning right (to the west) merges into the westbound lane.
    assert!(g.conflicts(conn(&g, "n:f0", "w:b0"), straight_west));
    // A turn is slower than the road.
    let min = |c: usize| g.lanes[c].speeds.iter().copied().fold(f64::INFINITY, f64::min);
    assert!(min(left_from_west) < min(straight_east));
}

#[test]
fn a_one_way_road_has_lanes_one_way_only_across_its_width() {
    let mut o = road("o", "A", "B", &[[0.0, 0.0, 0.0], [100.0, 0.0, 0.0]], "residential");
    (o.lanes_forward, o.lanes_backward) = (2, 0);
    let g = LaneGraph::new(vec![o]);
    let roads: Vec<_> = g.lanes.iter().filter(|l| l.kind == LaneKind::Road).collect();
    assert_eq!(roads.iter().map(|l| l.id.as_str()).collect::<Vec<_>>(), ["o:f0", "o:f1"]);
    assert!(close(roads[0].point_at(30.0).z, -1.75, 1e-9));
    assert!(close(roads[1].point_at(30.0).z, 1.75, 1e-9));
}

#[test]
fn idm_free_road_reaches_its_speed_and_stops_behind_a_standing_car() {
    let mut v = 0.0;
    for _ in 0..120 * 60 {
        v += idm_accel(v, 14.0, f64::INFINITY, 0.0, &IDM) / 120.0;
    }
    assert!(v > 13.5 && v <= 14.0);
    let (mut v, mut gap) = (14.0f64, 120.0);
    for _ in 0..120 * 60 {
        v = (v + idm_accel(v, 14.0, gap, v, &IDM) / 120.0).max(0.0);
        gap -= v / 120.0;
    }
    assert!(v < 0.05);
    assert!(gap > IDM.min_gap * 0.9 && gap < IDM.min_gap + 1.0);
}

/// Runs traffic for `ticks` at 120 Hz around a focus, checking invariants each step.
fn run(t: &mut Traffic, ticks: usize, focus: Option<(f64, f64)>, mut each: impl FnMut(&Traffic)) {
    for _ in 0..ticks {
        t.step(1.0 / 120.0, focus, &[]);
        each(t);
    }
}

/// No two cars in one lane overlap.
fn no_overlaps(t: &Traffic) {
    let mut by_lane: HashMap<usize, Vec<(f64, f64, u32)>> = HashMap::new();
    for c in &t.cars {
        by_lane.entry(c.lane()).or_default().push((c.s, c.length, c.id));
    }
    for list in by_lane.values_mut() {
        list.sort_by(|a, b| a.0.total_cmp(&b.0));
        for w in list.windows(2) {
            let gap = w[1].0 - w[1].1 / 2.0 - (w[0].0 + w[0].1 / 2.0);
            assert!(gap >= 0.5, "cars {} and {} overlap: gap {gap:.2}", w[0].2, w[1].2);
        }
    }
}

/// No two cars are on connectors of one junction that conflict.
fn no_conflicts(t: &Traffic) {
    let on: Vec<_> = t.cars.iter().filter(|c| t.graph.lanes[c.lane()].kind == LaneKind::Connector).collect();
    for i in 0..on.len() {
        for k in i + 1..on.len() {
            assert!(
                !t.graph.conflicts(on[i].lane(), on[k].lane()),
                "cars {} and {} are on conflicting connectors",
                on[i].id,
                on[k].id
            );
        }
    }
}

#[test]
fn fills_up_around_the_focus_and_the_same_seed_plays_out_the_same() {
    let g = grid(4, 150.0);
    let make = |seed| Traffic::new(g.clone(), TrafficOptions::new(seed, 40));
    let (mut a, mut b, mut c) = (make(7), make(7), make(8));
    for t in [&mut a, &mut b, &mut c] {
        run(t, 120 * 30, Some((300.0, 300.0)), |_| {});
    }
    assert!(a.cars.len() > 30);
    assert_eq!(a.hash(), b.hash());
    assert_ne!(a.hash(), c.hash());
}

#[test]
fn a_grid_at_rush_hour_no_overlaps_no_conflicts_and_no_gridlock() {
    let mut t = Traffic::new(grid(3, 120.0), TrafficOptions { radius: 400.0, ..TrafficOptions::new(3, 60) });
    let mut travelled: HashMap<u32, f64> = HashMap::new();
    let mut last: HashMap<u32, (usize, f64)> = HashMap::new();
    run(&mut t, 120 * 90, Some((180.0, 180.0)), |tr| {
        no_overlaps(tr);
        no_conflicts(tr);
        for c in &tr.cars {
            if let Some(&(lane, s)) = last.get(&c.id)
                && lane == c.lane()
            {
                *travelled.entry(c.id).or_default() += c.s - s;
            }
        }
        last = tr.cars.iter().map(|c| (c.id, (c.lane(), c.s))).collect();
    });
    // Everyone still there has kept moving: the average car covered real ground.
    assert!(travelled.len() > 40);
    assert!(travelled.values().sum::<f64>() / travelled.len() as f64 > 150.0);
    assert!(t.cars.iter().all(|c| c.still <= 30.0));
}

#[test]
fn the_minor_road_waits_for_the_major_one() {
    let g = crossroads();
    let mut t = Traffic::new(g.clone(), TrafficOptions::new(1, 0));
    // A car on the primary road eastbound and one on the residential road southbound, the same
    // distance from the crossroads; both want to go straight on.
    let major = t.place(lane(&g, "w:f0"), 150.0, 12.0, 1.0, 0);
    let minor = t.place(lane(&g, "n:f0"), 150.0, 12.0, 1.0, 0);
    for (id, from, to) in [(major, "w:f0", "e:f0"), (minor, "n:f0", "s:f0")] {
        let i = t.index_of(id).unwrap();
        t.cars[i].path.truncate(1);
        t.cars[i].path.push_back(conn(&g, from, to));
    }
    let mut entered: Vec<u32> = Vec::new();
    run(&mut t, 120 * 20, None, |tr| {
        no_conflicts(tr);
        for c in &tr.cars {
            if tr.graph.lanes[c.lane()].kind == LaneKind::Connector && !entered.contains(&c.id) {
                entered.push(c.id);
            }
        }
    });
    assert_eq!(entered, [major, minor]);
}

fn car(t: &Traffic, id: u32) -> &traffic_core::TrafficCar {
    &t.cars[t.index_of(id).unwrap()]
}

#[test]
fn stops_behind_an_obstacle_in_its_lane_and_goes_on_when_it_moves() {
    let g = crossroads();
    let mut t = Traffic::new(g.clone(), TrafficOptions::new(1, 0));
    let l = lane(&g, "w:f0");
    let id = t.place(l, 20.0, 13.0, 1.0, 0);
    let p = g.lanes[l].point_at(120.0);
    let player = Obstacle { x: p.x, z: p.z, heading: PI / 2.0, speed: 0.0, length: 4.4, person: false };
    for _ in 0..120 * 20 {
        t.step(1.0 / 120.0, None, &[player]);
    }
    let c = car(&t, id);
    assert!(c.v < 0.1);
    let gap = 120.0 - player.length / 2.0 - (c.s + c.length / 2.0);
    assert!(gap > 1.5 && gap < 4.0, "gap {gap}");
    for _ in 0..120 * 3 {
        t.step(1.0 / 120.0, None, &[]);
    }
    assert!(car(&t, id).v > 2.0);
}

#[test]
fn moves_over_and_honks_for_a_car_closing_in_fast_from_behind_then_moves_back() {
    let g = crossroads();
    let mut t = Traffic::new(g.clone(), TrafficOptions::new(1, 0));
    let l = lane(&g, "w:f0");
    let id = t.place(l, 100.0, 8.0, 1.0, 0);
    // The player 30 m behind in the same lane at 30 m/s (heading east: pi/2).
    let behind = g.lanes[l].point_at(70.0);
    let player = Obstacle { x: behind.x, z: behind.z, heading: PI / 2.0, speed: 30.0, length: 4.4, person: false };
    let mut honks = 0;
    for _ in 0..120 {
        t.step(1.0 / 120.0, None, &[player]);
        honks += t.honks.len();
    }
    // Dead behind: to the right (negative), by up to DODGE, one horn in that second.
    let c = car(&t, id);
    assert!(c.dodge < -1.0 && c.dodge >= -DODGE);
    assert_eq!(honks, 1);
    let on_lane = g.lanes[l].point_at(c.s);
    let moved = t.position_of(c);
    // East is +x; its right is +z (south). Its centre follows its front axle over.
    let over = moved.z - on_lane.z;
    assert!(over > 0.8 && over <= -c.dodge + 1e-5, "{over} of {}", -c.dodge);
    for _ in 0..120 * 3 {
        t.step(1.0 / 120.0, None, &[]);
    }
    assert_eq!(car(&t, id).dodge, 0.0);
}

#[test]
fn a_slow_car_beside_it_is_no_threat_and_nothing_spawns_where_kept_clear() {
    let g = crossroads();
    let mut t = Traffic::new(g.clone(), TrafficOptions::new(1, 0));
    let l = lane(&g, "w:f0");
    let id = t.place(l, 100.0, 8.0, 1.0, 0);
    let beside = g.lanes[l].point_at(95.0);
    let slow = Obstacle { x: beside.x, z: beside.z, heading: PI / 2.0, speed: 9.0, length: 4.4, person: false };
    for _ in 0..120 {
        t.step(1.0 / 120.0, None, &[slow]);
    }
    assert_eq!(car(&t, id).dodge, 0.0);
    assert!(t.honks.is_empty());

    let make = |clear: Option<KeepClear>| {
        let mut traffic = Traffic::new(grid(4, 120.0), TrafficOptions::new(9, 40));
        traffic.keep_clear = clear;
        // The first step fills the area: every car is where it appeared.
        traffic.step(1.0 / 120.0, Some((240.0, 240.0)), &[]);
        traffic
    };
    let east = |t: &Traffic, c: &traffic_core::TrafficCar| t.position_of(c).x > 240.0;
    let all = make(None);
    assert!(all.cars.iter().any(|c| east(&all, c)));
    // Everything east of x = 240 (within 1000 m of a long segment running north-south at x = 1240).
    let kept = make(Some(KeepClear { ax: 1240.0, az: -5000.0, bx: 1240.0, bz: 5000.0, half: 1000.0 }));
    assert!(kept.cars.len() > 10);
    assert!(kept.cars.iter().all(|c| !east(&kept, c)));
}

#[test]
fn a_physical_car_follows_its_position_onto_the_next_lane() {
    let g = crossroads();
    let mut t = Traffic::new(g.clone(), TrafficOptions::new(1, 0));
    let l = lane(&g, "w:f0");
    let id = t.place(l, 170.0, 10.0, 1.0, 0);
    let i = t.index_of(id).unwrap();
    t.cars[i].physical = true;
    // Granted through the crossroads, it drives (in the physics) onto the connector.
    for _ in 0..30 {
        t.step(1.0 / 120.0, None, &[]);
    }
    let c = car(&t, id);
    assert!(c.granted.is_some());
    let p = t.point_ahead(c, 20.0);
    t.sync(id, p.x, p.z, 10.0);
    let c = car(&t, id);
    assert_eq!(t.graph.lanes[c.lane()].kind, LaneKind::Connector);
    assert!(c.off_lane < 0.05);
}

#[test]
fn cars_dropped_in_a_step_do_not_upset_spawning_in_it() {
    let mut t = Traffic::new(grid(8, 120.0), TrafficOptions::new(11, 60));
    for tick in 0..120 * 60 {
        // The focus sweeps across the grid and back, fast: cars behind it drop out every few steps.
        let x = 960.0 * (0.5 + 0.5 * (tick as f64 / 300.0).sin());
        t.step(1.0 / 120.0, Some((x, 480.0)), &[]);
        no_overlaps(&t);
    }
    assert!(t.cars.len() > 30);
}

#[test]
fn a_physical_car_leaves_the_traffic_at_the_end_of_a_road_that_leads_nowhere() {
    let g = crossroads();
    let mut t = Traffic::new(g.clone(), TrafficOptions::new(1, 0));
    let l = lane(&g, "w:f0");
    let id = t.place(l, 170.0, 10.0, 1.0, 0);
    let i = t.index_of(id).unwrap();
    t.cars[i].physical = true;
    // Its lane leads nowhere (a one-way road off the edge of the map).
    t.graph.lanes[l].next.clear();
    t.cars[i].path.truncate(1);
    let end = t.graph.lanes[l].point_at(f64::INFINITY);
    t.sync(id, end.x - end.dx * 5.0, end.z - end.dz * 5.0, 10.0);
    assert!(t.index_of(id).is_some());
    t.sync(id, end.x + end.dx, end.z + end.dz, 10.0);
    assert!(t.index_of(id).is_none());
}

/// A road with a right-angle corner half way, as a map draws it: no curve.
fn cornered() -> LaneGraph {
    let pts = [[-100.0, 0.0, 0.0], [0.0, 0.0, 0.0], [0.0, 0.0, 100.0]];
    LaneGraph::new(vec![road("bend", "A", "B", &pts, "residential")])
}

/// The heading a car is drawn at, radians.
fn heading(t: &Traffic, id: u32) -> f64 {
    let p = t.position_of(car(t, id));
    p.dx.atan2(p.dz)
}

fn turned(from: f64, to: f64) -> f64 {
    (to - from).sin().atan2((to - from).cos()).abs()
}

#[test]
fn turns_by_driving_round_a_corner_never_on_the_spot_or_sideways() {
    use traffic_core::traffic::WHEELBASE;
    let g = cornered();
    let mut t = Traffic::new(g.clone(), TrafficOptions::new(1, 0));
    let id = t.place(lane(&g, "bend:f0"), 60.0, 8.0, 1.0, 0);
    let start = heading(&t, id);
    let (mut last, mut rear) = (start, car(&t, id).rear);
    for _ in 0..120 * 8 {
        t.step(1.0 / 120.0, None, &[]);
        let (now, c) = (heading(&t, id), car(&t, id));
        // At most the full lock of a car: its distance driven over its wheelbase.
        assert!(turned(last, now) <= c.v / 120.0 / WHEELBASE * 1.05 + 1e-9, "{} at {} m/s", turned(last, now), c.v);
        // The rear axle rolls the way the car points: it doesn't slide sideways.
        let (rx, rz) = (c.rear.0 - rear.0, c.rear.1 - rear.1);
        let p = t.position_of(c);
        assert!((rx * p.dz - rz * p.dx).abs() < 1e-3);
        (last, rear) = (now, c.rear);
    }
    assert!(close(turned(start, last), PI / 2.0, 0.05), "it took the corner");
}

#[test]
fn a_standing_car_does_not_move_or_turn_for_a_car_closing_in() {
    let g = crossroads();
    let mut t = Traffic::new(g.clone(), TrafficOptions::new(1, 0));
    let l = lane(&g, "w:f0");
    let id = t.place(l, 100.0, 0.0, 1.0, 0);
    let ahead = g.lanes[l].point_at(107.0);
    let behind = g.lanes[l].point_at(75.0);
    let stopped = Obstacle { x: ahead.x, z: ahead.z, heading: PI / 2.0, speed: 0.0, length: 4.4, person: false };
    let fast = Obstacle { x: behind.x, z: behind.z, speed: 20.0, ..stopped };
    let before = t.position_of(car(&t, id));
    for _ in 0..120 {
        t.step(1.0 / 120.0, None, &[stopped, fast]);
    }
    let after = t.position_of(car(&t, id));
    assert!(close(after.z, before.z, 0.05) && close(after.dx, 1.0, 1e-3));
}

#[test]
fn goes_on_from_where_the_physics_left_it_and_eases_back_to_its_lane() {
    let g = crossroads();
    let mut t = Traffic::new(g.clone(), TrafficOptions::new(1, 0));
    let l = lane(&g, "w:f0");
    let id = t.place(l, 60.0, 10.0, 1.0, 0);
    t.set_physical(id, true);
    let on = g.lanes[l].point_at(62.0);
    let (x, z) = (on.x, on.z + 0.5);
    t.sync(id, x, z, 10.0);
    // Pointing 0.1 rad to the left of the lane (east is +x, its left -z).
    t.release(id, x, z, 0.1f64.cos(), -(0.1f64.sin()));
    let p = t.position_of(car(&t, id));
    assert!(close(p.x, x, 0.02) && close(p.z, z, 0.02) && close(p.dz, -(0.1f64.sin()), 1e-6));
    for _ in 0..120 * 4 {
        t.step(1.0 / 120.0, None, &[]);
    }
    let p = t.position_of(car(&t, id));
    assert!(close(p.z, on.z, 0.01) && close(p.dx, 1.0, 1e-3));
}

#[test]
fn a_lane_inside_a_tight_corner_does_not_fold_back() {
    // Two corners closer together than the lane is wide of the centreline.
    let pts = [[-60.0, 0.0, 0.0], [0.0, 0.0, 0.0], [0.6, 0.0, 0.6], [0.6, 0.0, 60.0]];
    let g = LaneGraph::new(vec![road("tight", "A", "B", &pts, "residential")]);
    for l in g.lanes.iter().filter(|l| l.kind == LaneKind::Road) {
        for w in l.points.windows(3) {
            let (u, v) = ([w[1][0] - w[0][0], w[1][2] - w[0][2]], [w[2][0] - w[1][0], w[2][2] - w[1][2]]);
            let angle = (u[0] * v[1] - u[1] * v[0]).atan2(u[0] * v[0] + u[1] * v[1]).abs();
            assert!(angle < 1.7, "{} turns {angle} rad at one point", l.id);
        }
    }
}

#[test]
fn drives_straight_past_a_jog_where_a_road_splits() {
    // A two-way road going west splits: its westbound half starts with a short slanting piece.
    let mut half = road("half", "J", "W", &[[0.0, 0.0, 0.0], [-6.0, 0.0, -5.0], [-120.0, 0.0, -5.0]], "primary");
    (half.lanes_forward, half.lanes_backward) = (3, 0);
    let mut whole = road("whole", "J", "E", &[[0.0, 0.0, 0.0], [150.0, 0.0, 0.0]], "primary");
    (whole.lanes_forward, whole.lanes_backward) = (2, 2);
    let g = LaneGraph::new(vec![half, whole]);
    let mut t = Traffic::new(g.clone(), TrafficOptions::new(1, 0));
    let id = t.place(lane(&g, "whole:b0"), 60.0, 12.0, 1.0, 0);
    let start = heading(&t, id);
    let (mut most, mut slowest) = (0.0f64, f64::INFINITY);
    for _ in 0..120 * 12 {
        t.step(1.0 / 120.0, None, &[]);
        most = most.max(turned(start, heading(&t, id)));
        slowest = slowest.min(car(&t, id).v);
    }
    assert!(t.position_of(car(&t, id)).x < -30.0);
    assert!(most < 0.35, "swerves {most} rad");
    assert!(slowest > 7.0, "slows to {slowest} m/s");
}

#[test]
fn a_real_corner_near_a_junction_keeps_its_lane() {
    // Turns to run beside no other road there: not a jog.
    let bend = road("bend", "J", "A", &[[0.0, 0.0, 0.0], [0.0, 0.0, 12.0], [80.0, 0.0, 12.0]], "residential");
    let on = road("on", "J", "B", &[[0.0, 0.0, 0.0], [0.0, 0.0, -80.0]], "residential");
    let g = LaneGraph::new(vec![bend, on]);
    let start = g.lanes[lane(&g, "bend:f0")].point_at(0.0);
    assert!(close(start.z, 8.0, 1e-9) && start.dz > 0.9);
}
