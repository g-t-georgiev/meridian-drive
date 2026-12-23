//! The lane graph traffic drives on, built from the road graph.
//!
//! - **Road lanes.** Every driven road gets a lane per lane it has, each way: forward lanes
//!   run from the road's start junction to its end, backward lanes the other way, both on the
//!   right of the road's divider (traffic drives on the right). A lane stops
//!   `JUNCTION_SETBACK` short of each junction, so the turn through it has room.
//! - **Connectors.** Through each junction, every lane coming in is joined to every other road
//!   going out (to the lane at the same position from the divider, or the outermost there
//!   is), by a smooth curve. A dead end gets a U-turn. Each connector belongs to its junction.
//! - **Conflicts.** Two connectors of a junction from different lanes conflict when they cross
//!   or end in the same lane; the junction lets only one of a conflicting pair through at a
//!   time (see traffic.rs).
//! - **Speeds.** Each point of a lane has the most it may be driven at: the road's limit, and
//!   on a bend what keeps the sideways acceleration within `BEND_ACCEL`.

use serde::Deserialize;
use std::collections::{BTreeMap, BTreeSet, HashMap};

pub type V3 = [f64; 3];

/// Road classes traffic drives on (service roads and tracks stay empty).
pub const DRIVEN_CLASSES: [&str; 6] = ["motorway", "trunk", "primary", "secondary", "tertiary", "residential"];

/// Who goes first at a junction: the higher rank.
pub fn class_rank(class: &str) -> u32 {
    match class {
        "motorway" => 6,
        "trunk" => 5,
        "primary" => 4,
        "secondary" => 3,
        "tertiary" => 2,
        "residential" => 1,
        _ => 0,
    }
}

/// Speed limits by class where the road has none, km/h (the importer's defaults).
fn default_speed_kmh(class: &str) -> f64 {
    match class {
        "motorway" => 105.0,
        "trunk" => 80.0,
        "primary" | "secondary" => 56.0,
        "tertiary" => 48.0,
        _ => 40.0,
    }
}

/// How far a road lane stops short of a junction, metres (at most a third of the road).
pub const JUNCTION_SETBACK: f64 = 8.0;
/// Sideways acceleration traffic takes a bend at, m/s².
pub const BEND_ACCEL: f64 = 2.5;
/// Points per connector curve.
const CONNECTOR_STEPS: usize = 8;
/// Spacing of the spawn samples along road lanes, metres, and the size of their grid cells.
const SAMPLE_STEP: f64 = 30.0;
const CELL: f64 = 64.0;

/// A road of the road graph, as traffic needs it (the graph file's edge fields).
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoadEdge {
    pub id: String,
    pub road_class: String,
    pub lanes_forward: i32,
    pub lanes_backward: i32,
    pub lane_width: f64,
    pub from: String,
    pub to: String,
    pub points: Vec<V3>,
    /// m/s; the class default where missing.
    #[serde(default)]
    pub speed_limit: Option<f64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LaneKind {
    Road,
    Connector,
}

/// A point on a lane, with the direction of travel there.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct LanePoint {
    pub x: f64,
    pub y: f64,
    pub z: f64,
    /// Unit direction of travel, horizontal (x, z).
    pub dx: f64,
    pub dz: f64,
    /// Rise per metre along the lane.
    pub grade: f64,
}

/// One lane: a polyline driven one way, with its stations and speed per point.
#[derive(Clone, Debug)]
pub struct Lane {
    pub index: usize,
    pub id: String,
    pub kind: LaneKind,
    /// The road it is on (road lanes).
    pub edge: Option<String>,
    /// Junction (index into `LaneGraph::junctions`) at its start and its end; a connector's are
    /// both its junction.
    pub from: usize,
    pub to: usize,
    pub points: Vec<V3>,
    pub stations: Vec<f64>,
    pub length: f64,
    /// The most it may be driven at, per point, m/s.
    pub speeds: Vec<f64>,
    /// Priority at the junction it ends at (connectors: of the lane they come from).
    pub rank: u32,
    /// Position from the divider: 0 the innermost lane.
    pub slot: usize,
    /// Lanes that follow it: connectors after a road lane, the road lane after a connector.
    pub next: Vec<usize>,
    /// Connectors: the lane they come from (or none), and the turn they make (radians,
    /// positive left).
    pub source: Option<usize>,
    pub turn: f64,
}

impl Lane {
    #[allow(clippy::too_many_arguments)]
    fn new(
        index: usize,
        id: String,
        kind: LaneKind,
        points: Vec<V3>,
        limit: f64,
        rank: u32,
        from: usize,
        to: usize,
    ) -> Lane {
        let stations = stations_of(&points);
        let length = *stations.last().unwrap_or(&0.0);
        let speeds = bend_speeds(&points, &stations, limit);
        Lane {
            index,
            id,
            kind,
            edge: None,
            from,
            to,
            points,
            stations,
            length,
            speeds,
            rank,
            slot: 0,
            next: Vec::new(),
            source: None,
            turn: 0.0,
        }
    }

    /// The segment that holds station `s` (clamped to the lane).
    pub fn segment_at(&self, s: f64) -> usize {
        let st = &self.stations;
        let (mut lo, mut hi) = (0usize, st.len().saturating_sub(2));
        while lo < hi {
            let mid = (lo + hi).div_ceil(2);
            if st[mid] <= s {
                lo = mid;
            } else {
                hi = mid - 1;
            }
        }
        lo
    }

    /// The point at station `s` (clamped), with the direction of travel there.
    pub fn point_at(&self, s: f64) -> LanePoint {
        let k = self.segment_at(s);
        let (a, b) = (self.points[k], self.points[k + 1]);
        let len = self.stations[k + 1] - self.stations[k];
        let t = if len > 0.0 { ((s - self.stations[k]) / len).clamp(0.0, 1.0) } else { 0.0 };
        let mut h = libm::hypot(b[0] - a[0], b[2] - a[2]);
        if h == 0.0 {
            h = 1.0;
        }
        LanePoint {
            x: a[0] + (b[0] - a[0]) * t,
            y: a[1] + (b[1] - a[1]) * t,
            z: a[2] + (b[2] - a[2]) * t,
            dx: (b[0] - a[0]) / h,
            dz: (b[2] - a[2]) / h,
            grade: (b[1] - a[1]) / h,
        }
    }

    /// The speed limit at station `s` (the lower of the two points around it).
    pub fn speed_at(&self, s: f64) -> f64 {
        let k = self.segment_at(s);
        self.speeds[k].min(self.speeds[k + 1])
    }

    /// The station of the point of the lane nearest (x, z), searching stations `lo` .. `hi`,
    /// and how far (x, z) is from it, metres.
    pub fn project(&self, x: f64, z: f64, lo: f64, hi: f64) -> (f64, f64) {
        let (mut best, mut at) = (f64::INFINITY, 0.0);
        for k in self.segment_at(lo)..=self.segment_at(hi) {
            let (a, b) = (self.points[k], self.points[k + 1]);
            let (dx, dz) = (b[0] - a[0], b[2] - a[2]);
            let len2 = dx * dx + dz * dz;
            let t = if len2 > 0.0 { (((x - a[0]) * dx + (z - a[2]) * dz) / len2).clamp(0.0, 1.0) } else { 0.0 };
            let d = libm::hypot(a[0] + dx * t - x, a[2] + dz * t - z);
            if d < best {
                best = d;
                at = self.stations[k] + libm::sqrt(len2) * t;
            }
        }
        (at, best)
    }
}

/// The lanes of a road network, their connections and the conflicts at each junction.
#[derive(Clone, Debug)]
pub struct LaneGraph {
    pub lanes: Vec<Lane>,
    /// Junction ids, by index (sorted).
    pub junctions: Vec<String>,
    /// Per junction: its connectors.
    pub connectors: Vec<Vec<usize>>,
    /// Per connector: the connectors of its junction it conflicts with.
    conflict_sets: HashMap<usize, BTreeSet<usize>>,
    samples: HashMap<(i64, i64), Vec<(usize, f64)>>,
}

impl LaneGraph {
    /// From the road graph file's `edges` (JSON array).
    pub fn from_json(edges: &str) -> Result<LaneGraph, String> {
        let edges: Vec<RoadEdge> = serde_json::from_str(edges).map_err(|e| e.to_string())?;
        Ok(LaneGraph::new(edges))
    }

    pub fn new(edges: Vec<RoadEdge>) -> LaneGraph {
        let mut edges: Vec<RoadEdge> = edges
            .into_iter()
            .filter(|e| DRIVEN_CLASSES.contains(&e.road_class.as_str()) && e.points.len() >= 2)
            .collect();
        edges.sort_by(|a, b| a.id.cmp(&b.id));
        // Junctions: every end of a driven road, sorted, by index.
        let ids: BTreeSet<&str> = edges.iter().flat_map(|e| [e.from.as_str(), e.to.as_str()]).collect();
        let junctions: Vec<String> = ids.into_iter().map(String::from).collect();
        let index: HashMap<&str, usize> = junctions.iter().enumerate().map(|(i, j)| (j.as_str(), i)).collect();
        let mut g = LaneGraph {
            lanes: Vec::new(),
            connectors: vec![Vec::new(); junctions.len()],
            junctions: Vec::new(),
            conflict_sets: HashMap::new(),
            samples: HashMap::new(),
        };
        let mut incoming: Vec<Vec<usize>> = vec![Vec::new(); junctions.len()];
        let mut outgoing: Vec<Vec<usize>> = vec![Vec::new(); junctions.len()];
        let mut used = vec![false; junctions.len()];
        for e in &edges {
            let centre = e.points.clone();
            let st = stations_of(&centre);
            let total = *st.last().unwrap();
            if total < 2.0 {
                continue;
            }
            let (mut nf, mut nb) = (e.lanes_forward.max(0) as usize, e.lanes_backward.max(0) as usize);
            if nf + nb == 0 {
                (nf, nb) = (1, 1);
            }
            let w = e.lane_width;
            let divider = ((nf + nb) as f64 * w) / 2.0 - nb as f64 * w;
            let back = JUNCTION_SETBACK.min(total / 3.0);
            let trimmed = slice(&centre, &st, back, total - back);
            let limit = e.speed_limit.unwrap_or(default_speed_kmh(&e.road_class) / 3.6);
            let rank = class_rank(&e.road_class);
            let (from, to) = (index[e.from.as_str()], index[e.to.as_str()]);
            (used[from], used[to]) = (true, true);
            for k in 0..nf {
                let pts = offset(&trimmed, divider - (k as f64 + 0.5) * w);
                let i = g.lanes.len();
                let mut lane = Lane::new(i, format!("{}:f{k}", e.id), LaneKind::Road, pts, limit, rank, from, to);
                (lane.edge, lane.slot) = (Some(e.id.clone()), k);
                g.lanes.push(lane);
                outgoing[from].push(i);
                incoming[to].push(i);
            }
            for k in 0..nb {
                let mut pts = offset(&trimmed, divider + (k as f64 + 0.5) * w);
                pts.reverse();
                let i = g.lanes.len();
                let mut lane = Lane::new(i, format!("{}:b{k}", e.id), LaneKind::Road, pts, limit, rank, to, from);
                (lane.edge, lane.slot) = (Some(e.id.clone()), k);
                g.lanes.push(lane);
                outgoing[to].push(i);
                incoming[from].push(i);
            }
        }
        g.junctions = junctions;
        for j in 0..g.junctions.len() {
            if !used[j] {
                continue;
            }
            let roads: BTreeSet<&str> = outgoing[j].iter().filter_map(|&o| g.lanes[o].edge.as_deref()).collect();
            let several = roads.len() > 1;
            for &a in &incoming[j] {
                // Other roads out of here; back the way it came only at a dead end.
                let mut targets: BTreeMap<String, Vec<usize>> = BTreeMap::new();
                for &o in &outgoing[j] {
                    let lo = &g.lanes[o];
                    if lo.edge == g.lanes[a].edge && several {
                        continue;
                    }
                    targets.entry(lo.edge.clone().unwrap_or_default()).or_default().push(o);
                }
                for (_, mut lanes) in targets {
                    lanes.sort_by_key(|&p| g.lanes[p].slot);
                    let b = lanes[g.lanes[a].slot.min(lanes.len() - 1)];
                    let c = g.connect(j, a, b);
                    g.connectors[j].push(c);
                }
            }
            g.find_conflicts(j);
        }
        for i in 0..g.lanes.len() {
            if g.lanes[i].kind != LaneKind::Road {
                continue;
            }
            let length = g.lanes[i].length;
            let mut s = (SAMPLE_STEP / 2.0).min(length / 2.0);
            while s < length {
                let p = g.lanes[i].point_at(s);
                g.samples.entry(cell_key(p.x, p.z)).or_default().push((i, s));
                s += SAMPLE_STEP;
            }
        }
        g
    }

    /// A connector through junction `j` from the end of lane `a` to the start of lane `b`.
    fn connect(&mut self, j: usize, a: usize, b: usize) -> usize {
        let (la, lb) = (&self.lanes[a], &self.lanes[b]);
        let p0 = *la.points.last().unwrap();
        let p3 = lb.points[0];
        let ea = la.point_at(la.length);
        let eb = lb.point_at(0.0);
        let chord = libm::hypot(p3[0] - p0[0], p3[2] - p0[2]);
        // A U-turn swings out however close its two lanes are; anything else keeps to its chord,
        // or a short one would loop.
        let back = ea.dx * eb.dx + ea.dz * eb.dz < -0.5;
        let handle = if back { (chord / 3.0).max(3.0) } else { chord / 3.0 };
        let p1 = [p0[0] + ea.dx * handle, p0[1], p0[2] + ea.dz * handle];
        let p2 = [p3[0] - eb.dx * handle, p3[1], p3[2] - eb.dz * handle];
        let pts: Vec<V3> = (0..=CONNECTOR_STEPS)
            .map(|i| {
                let t = i as f64 / CONNECTOR_STEPS as f64;
                let u = 1.0 - t;
                let (c0, c1, c2, c3) = (u * u * u, 3.0 * u * u * t, 3.0 * u * t * t, t * t * t);
                [
                    c0 * p0[0] + c1 * p1[0] + c2 * p2[0] + c3 * p3[0],
                    p0[1] + (p3[1] - p0[1]) * t,
                    c0 * p0[2] + c1 * p1[2] + c2 * p2[2] + c3 * p3[2],
                ]
            })
            .collect();
        let turn = wrap(libm::atan2(eb.dx, eb.dz) - libm::atan2(ea.dx, ea.dz));
        let limit = la.speed_at(la.length).min(lb.speed_at(0.0));
        let c = self.lanes.len();
        let id = format!("{}:{}>{}", self.junctions[j], la.id, lb.id);
        let mut lane = Lane::new(c, id, LaneKind::Connector, pts, limit, la.rank, j, j);
        (lane.source, lane.turn) = (Some(a), turn);
        lane.next.push(b);
        self.lanes.push(lane);
        self.lanes[a].next.push(c);
        c
    }

    fn find_conflicts(&mut self, j: usize) {
        let cs = self.connectors[j].clone();
        for &c in &cs {
            self.conflict_sets.insert(c, BTreeSet::new());
        }
        for i in 0..cs.len() {
            for k in i + 1..cs.len() {
                let (a, b) = (&self.lanes[cs[i]], &self.lanes[cs[k]]);
                if a.source == b.source {
                    continue;
                }
                if a.next[0] == b.next[0] || crosses(&a.points, &b.points) {
                    self.conflict_sets.get_mut(&cs[i]).unwrap().insert(cs[k]);
                    self.conflict_sets.get_mut(&cs[k]).unwrap().insert(cs[i]);
                }
            }
        }
    }

    /// Whether two connectors of a junction may not be driven at the same time.
    pub fn conflicts(&self, a: usize, b: usize) -> bool {
        self.conflict_sets.get(&a).is_some_and(|s| s.contains(&b))
    }

    /// Spawn points (road lane, station) in the grid cell around (x, z).
    pub fn samples_at(&self, x: f64, z: f64) -> &[(usize, f64)] {
        self.samples.get(&cell_key(x, z)).map_or(&[], Vec::as_slice)
    }

    pub fn road_lane_count(&self) -> usize {
        self.lanes.iter().filter(|l| l.kind == LaneKind::Road).count()
    }

    /// The lane with this id.
    pub fn lane_by_id(&self, id: &str) -> Option<&Lane> {
        self.lanes.iter().find(|l| l.id == id)
    }
}

fn cell_key(x: f64, z: f64) -> (i64, i64) {
    (libm::floor(x / CELL) as i64, libm::floor(z / CELL) as i64)
}

pub(crate) fn wrap(a: f64) -> f64 {
    libm::atan2(libm::sin(a), libm::cos(a))
}

pub fn stations_of(points: &[V3]) -> Vec<f64> {
    let mut out = Vec::with_capacity(points.len());
    out.push(0.0);
    for i in 1..points.len() {
        out.push(out[i - 1] + libm::hypot(points[i][0] - points[i - 1][0], points[i][2] - points[i - 1][2]));
    }
    out
}

/// The part of a polyline between stations s0 and s1.
fn slice(points: &[V3], st: &[f64], s0: f64, s1: f64) -> Vec<V3> {
    let at = |s: f64| -> V3 {
        let mut k = 0;
        while k < st.len() - 2 && st[k + 1] < s {
            k += 1;
        }
        let len = st[k + 1] - st[k];
        let t = if len > 0.0 { ((s - st[k]) / len).clamp(0.0, 1.0) } else { 0.0 };
        let (a, b) = (points[k], points[k + 1]);
        [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
    };
    let mut out = vec![at(s0)];
    for k in 0..points.len() {
        if st[k] > s0 + 0.01 && st[k] < s1 - 0.01 {
            out.push(points[k]);
        }
    }
    out.push(at(s1));
    out
}

/// A polyline moved `lateral` metres to the left of travel (negative: right). On the inside of
/// a corner tighter than that it would fold back on itself: the points that do are left out.
fn offset(points: &[V3], lateral: f64) -> Vec<V3> {
    let n = points.len();
    let moved: Vec<V3> = (0..n)
        .map(|k| {
            let (a, b, p) = (points[k.saturating_sub(1)], points[(k + 1).min(n - 1)], points[k]);
            let (dx, dz) = (b[0] - a[0], b[2] - a[2]);
            let mut len = libm::hypot(dx, dz);
            if len == 0.0 {
                len = 1.0;
            }
            // Left of travel along (dx, dz) is (dz, -dx) with x east and z south.
            [p[0] + (dz / len) * lateral, p[1], p[2] - (dx / len) * lateral]
        })
        .collect();
    let mut out: Vec<V3> = vec![moved[0]];
    for k in 1..n {
        let (a, b, q) = (points[k - 1], points[k], moved[k]);
        let onwards = |from: V3| (q[0] - from[0]) * (b[0] - a[0]) + (q[2] - from[2]) * (b[2] - a[2]) > 0.0;
        if k + 1 < n {
            if onwards(out[out.len() - 1]) {
                out.push(q);
            }
            continue;
        }
        // Both ends stay: the lane is joined to others there.
        while out.len() > 1 && !onwards(out[out.len() - 1]) {
            out.pop();
        }
        out.push(q);
    }
    out
}

/// The most each point may be driven at: `limit`, and less on a bend.
fn bend_speeds(points: &[V3], st: &[f64], limit: f64) -> Vec<f64> {
    let n = points.len();
    (0..n)
        .map(|k| {
            if k == 0 || k == n - 1 {
                return limit;
            }
            let (a, p, b) = (points[k - 1], points[k], points[k + 1]);
            let h1 = libm::atan2(p[0] - a[0], p[2] - a[2]);
            let h2 = libm::atan2(b[0] - p[0], b[2] - p[2]);
            let ds = (st[k + 1] - st[k - 1]) / 2.0;
            let curvature = if ds > 0.0 { wrap(h2 - h1).abs() / ds } else { 0.0 };
            if curvature > 1e-4 { limit.min(libm::sqrt(BEND_ACCEL / curvature)) } else { limit }
        })
        .collect()
}

/// Whether two polylines cross (horizontally).
fn crosses(a: &[V3], b: &[V3]) -> bool {
    a.windows(2).any(|p| b.windows(2).any(|q| segments_cross(p[0], p[1], q[0], q[1])))
}

fn segments_cross(p: V3, q: V3, r: V3, s: V3) -> bool {
    let d = (q[0] - p[0]) * (s[2] - r[2]) - (q[2] - p[2]) * (s[0] - r[0]);
    if d.abs() < 1e-9 {
        return false;
    }
    let t = ((r[0] - p[0]) * (s[2] - r[2]) - (r[2] - p[2]) * (s[0] - r[0])) / d;
    let u = ((r[0] - p[0]) * (q[2] - p[2]) - (r[2] - p[2]) * (q[0] - p[0])) / d;
    t > 0.0 && t < 1.0 && u > 0.0 && u < 1.0
}
