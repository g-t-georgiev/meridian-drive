//! Ambient traffic around a focus point (the player), on a lane graph.
//!
//! - **Following.** Each car's acceleration comes from the Intelligent Driver Model (idm.rs),
//!   against the nearest car ahead along its planned lanes, the obstacles it is given (the
//!   player's car) and, at a junction it may not enter yet, its stop line. The speed it wants
//!   is its own pace times the limit, eased down ahead of bends and slower lanes.
//! - **Yielding.** A car asks to enter a junction once it is within braking distance of it.
//!   In each step the requests are taken in priority order (the higher road class, then the
//!   nearer car, then the older one); a request is granted when its connector conflicts with
//!   none held and none asked for by a car before it. A granted car holds its connector until
//!   it is through. A car that has waited `PATIENCE` seconds goes first.
//! - **Spawning.** Cars appear on road lanes out of sight (`spawn_min` .. `radius` from the
//!   focus; anywhere in range at the start) and are dropped beyond `radius`, at a dead end,
//!   or when stuck far from the focus.
//! - **Reacting to the player.** Besides braking for an obstacle in its lane, a car moves
//!   over within its lane (`dodge`, up to `DODGE` metres) away from an obstacle closing in
//!   fast from behind or head-on, and sounds its horn (`honks`, at most every `HONK_EVERY` s).
//! - **Two levels of detail.** A car is kinematic (moved along its lane here) or physical
//!   (driven in the physics by the game, near the player: `sync` brings its position and
//!   speed back, and `a` is the acceleration to drive it with).
//! - **Turning.** A kinematic car's front axle is on its lane and its rear axle is pulled along
//!   behind (`trail`), as on a real car: it turns only by driving, around its rear axle, and
//!   never sideways or on the spot where its lane has a corner.
//!
//! The same seed and the same focus, obstacles and keep-clear zone at each step give the same
//! traffic, bit for bit, natively and in WebAssembly: all its maths is IEEE arithmetic and
//! `libm`, never the platform's (or the browser's) own sin, cos or atan2.

use crate::idm::{IDM, idm_accel};
use crate::lanes::{LaneGraph, LaneKind, LanePoint};
use crate::rng::Rng;
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::f64::consts::PI;

/// Something traffic must not drive into (the player's car, a pedestrian on a crossing).
#[derive(Clone, Copy, Debug, Default)]
pub struct Obstacle {
    pub x: f64,
    pub z: f64,
    /// Radians about +y from +z (the game's heading).
    pub heading: f64,
    pub speed: f64,
    pub length: f64,
    /// A person: braked for, but not moved over or honked at.
    pub person: bool,
}

/// Where no car may appear: within `half` metres of the segment (ax, az) .. (bx, bz) (a race
/// keeps the way to its next gate clear in front of the player).
#[derive(Clone, Copy, Debug)]
pub struct KeepClear {
    pub ax: f64,
    pub az: f64,
    pub bx: f64,
    pub bz: f64,
    pub half: f64,
}

impl KeepClear {
    fn rejects(&self, x: f64, z: f64) -> bool {
        let (dx, dz) = (self.bx - self.ax, self.bz - self.az);
        let l2 = dx * dx + dz * dz;
        let t = if l2 > 0.0 { (((x - self.ax) * dx + (z - self.az) * dz) / l2).clamp(0.0, 1.0) } else { 0.0 };
        libm::hypot(x - (self.ax + t * dx), z - (self.az + t * dz)) < self.half
    }
}

/// Paints a traffic car may have (the game picks the colours).
pub const PAINTS: usize = 6;
/// How long a car waits at a junction before it goes first, seconds.
pub const PATIENCE: f64 = 12.0;
/// How far ahead a car looks for leaders and bends, metres.
const LOOKAHEAD: f64 = 150.0;
/// Lanes are planned this far ahead, metres.
const PLAN_AHEAD: f64 = 220.0;
/// A car within this of a lane's centre is in the lane, metres.
const IN_LANE: f64 = 2.2;
const SPAWN_EVERY: u64 = 6;
const STUCK_TIME: f64 = 60.0;
/// How far a car moves over in its lane to let something by, metres (positive is left).
pub const DODGE: f64 = 1.4;
/// How fast it moves over, m/s.
const DODGE_RATE: f64 = 1.2;
/// It reacts to an obstacle within this distance closing in faster than `THREAT_SPEED` m/s.
const THREAT_DISTANCE: f64 = 45.0;
const THREAT_SPEED: f64 = 4.0;
/// And no faster than this fraction of its speed: a car can't move sideways standing still.
const DODGE_SLOPE: f64 = 0.35;
/// At most one horn per car this often, seconds.
pub const HONK_EVERY: f64 = 3.0;
/// A traffic car's length, metres.
pub const CAR_LENGTH: f64 = 4.6;
/// Front to rear axle of a traffic car, metres; its centre is halfway.
pub const WHEELBASE: f64 = 2.7;

#[derive(Clone, Debug)]
pub struct TrafficCar {
    pub id: u32,
    /// The lane it is on, then the lanes it will take.
    pub path: VecDeque<usize>,
    /// Station of its centre along `path[0]`, metres.
    pub s: f64,
    /// Speed, m/s.
    pub v: f64,
    /// Acceleration for this step, m/s².
    pub a: f64,
    pub length: f64,
    /// Fraction of the limit it likes to drive at.
    pub pace: f64,
    /// Its colour, 0 .. PAINTS - 1.
    pub paint: usize,
    /// Driven in the physics (near the player) rather than moved here.
    pub physical: bool,
    /// Seconds it has waited at a junction, and stood still.
    pub waited: f64,
    pub still: f64,
    /// A physical car: how far it is from its lane, metres.
    pub off_lane: f64,
    /// The connector it may drive through (granted, or on it).
    pub granted: Option<usize>,
    /// How far it has moved over in its lane, metres (positive is left).
    pub dodge: f64,
    /// A kinematic car: where its rear axle is (x, z). Its front axle is on its lane.
    pub rear: (f64, f64),
    /// Seconds since it last sounded its horn.
    pub since_honk: f64,
}

impl TrafficCar {
    fn new(id: u32, lane: usize, s: f64, v: f64, pace: f64, paint: usize) -> TrafficCar {
        TrafficCar {
            id,
            path: VecDeque::from([lane]),
            s,
            v,
            a: 0.0,
            length: CAR_LENGTH,
            pace,
            paint,
            physical: false,
            waited: 0.0,
            still: 0.0,
            off_lane: 0.0,
            granted: None,
            dodge: 0.0,
            rear: (0.0, 0.0),
            since_honk: f64::INFINITY,
        }
    }

    pub fn lane(&self) -> usize {
        self.path[0]
    }
}

#[derive(Clone, Copy, Debug)]
pub struct TrafficOptions {
    pub seed: u32,
    /// Cars kept around the focus.
    pub density: usize,
    /// Cars are dropped beyond this distance from the focus, metres.
    pub radius: f64,
    /// New cars appear at least this far from the focus once the traffic has started, metres.
    pub spawn_min: f64,
}

impl TrafficOptions {
    pub fn new(seed: u32, density: usize) -> TrafficOptions {
        TrafficOptions { seed, density, radius: 380.0, spawn_min: 160.0 }
    }
}

pub struct Traffic {
    pub graph: LaneGraph,
    pub cars: Vec<TrafficCar>,
    pub density: usize,
    pub radius: f64,
    pub spawn_min: f64,
    rng: Rng,
    next_id: u32,
    tick: u64,
    started: bool,
    /// Cars per lane (indices into `cars`), by station (rebuilt each step).
    occupancy: HashMap<usize, Vec<usize>>,
    /// Per junction: its connectors held and by how many cars.
    held: HashMap<usize, BTreeMap<usize, u32>>,
    /// Points no car may appear at, or none.
    pub keep_clear: Option<KeepClear>,
    /// The ids of the cars that sounded their horn in the last step.
    pub honks: Vec<u32>,
}

impl Traffic {
    pub fn new(graph: LaneGraph, options: TrafficOptions) -> Traffic {
        Traffic {
            graph,
            cars: Vec::new(),
            density: options.density,
            radius: options.radius,
            spawn_min: options.spawn_min,
            rng: Rng::new(options.seed),
            next_id: 1,
            tick: 0,
            started: false,
            occupancy: HashMap::new(),
            held: HashMap::new(),
            keep_clear: None,
            honks: Vec::new(),
        }
    }

    /// One step of `dt` seconds around `focus` (no focus: no spawning or dropping).
    pub fn step(&mut self, dt: f64, focus: Option<(f64, f64)>, obstacles: &[Obstacle]) {
        self.tick += 1;
        self.build_occupancy();
        let denied = self.grant(dt);
        for i in 0..self.cars.len() {
            let waiting = denied.contains(&self.cars[i].id);
            self.cars[i].a = self.accel_of(i, waiting, obstacles);
        }
        self.react(dt, obstacles);
        let mut gone: Vec<u32> = Vec::new();
        for i in 0..self.cars.len() {
            let car = &mut self.cars[i];
            car.still = if car.v < 0.2 { car.still + dt } else { 0.0 };
            if car.physical {
                continue;
            }
            car.v = (car.v + car.a * dt).max(0.0);
            car.s += car.v * dt;
            if self.advance(i) {
                self.trail(i);
            } else {
                gone.push(self.cars[i].id);
            }
        }
        if let Some((fx, fz)) = focus {
            for car in &self.cars {
                if car.physical {
                    continue;
                }
                let p = self.position_of(car);
                let d = libm::hypot(p.x - fx, p.z - fz);
                if (d > self.radius + 60.0 || (car.still > STUCK_TIME && d > 100.0)) && !gone.contains(&car.id) {
                    gone.push(car.id);
                }
            }
        }
        for id in gone {
            self.remove(id);
        }
        // Who is where now (the cars moved, and some are gone): where new ones may appear.
        self.build_occupancy();
        if let Some(f) = focus
            && (!self.started || self.tick.is_multiple_of(SPAWN_EVERY))
        {
            self.spawn(f, obstacles);
        }
    }

    /// The car with this id, as an index into `cars`.
    pub fn index_of(&self, id: u32) -> Option<usize> {
        self.cars.iter().position(|c| c.id == id)
    }

    /// Where a physical car is now (its centre) and its speed: moves it along its lanes. At the
    /// end of a road that leads nowhere it leaves the traffic, as a kinematic car does.
    pub fn sync(&mut self, id: u32, x: f64, z: f64, speed: f64) {
        let Some(i) = self.index_of(id) else { return };
        self.cars[i].v = speed.max(0.0);
        for _ in 0..3 {
            let car = &self.cars[i];
            let lane = &self.graph.lanes[car.lane()];
            let (s, distance) = lane.project(x, z, (car.s - 8.0).max(0.0), lane.length.min(car.s + 25.0));
            if s >= lane.length - 0.25 && lane.next.is_empty() {
                self.remove(id);
                return;
            }
            if s < lane.length - 0.25 || car.path.len() < 2 {
                let car = &mut self.cars[i];
                (car.s, car.off_lane) = (s, distance);
                return;
            }
            let length = lane.length;
            let next = &self.graph.lanes[car.path[1]];
            let (ns, nd) = next.project(x, z, 0.0, next.length.min(25.0));
            let car = &mut self.cars[i];
            if nd > distance + 0.5 && ns <= 0.01 {
                (car.s, car.off_lane) = (s, distance);
                return;
            }
            car.off_lane = nd;
            car.s = length + ns;
            if !self.advance(i) {
                return;
            }
        }
    }

    /// The point `ahead` metres along a car's lanes from its centre (clamped to its plan).
    pub fn point_ahead(&self, car: &TrafficCar, ahead: f64) -> LanePoint {
        let mut s = car.s + ahead;
        for (i, &l) in car.path.iter().enumerate() {
            let lane = &self.graph.lanes[l];
            if s <= lane.length || i == car.path.len() - 1 {
                return lane.point_at(s);
            }
            s -= lane.length;
        }
        LanePoint::default()
    }

    /// A car's centre, with the direction it points in. A kinematic car's is halfway between
    /// its axles; a physical car's is the point of its lane it is at, moved over by its `dodge`.
    pub fn position_of(&self, car: &TrafficCar) -> LanePoint {
        let p = self.graph.lanes[car.lane()].point_at(car.s);
        if car.physical {
            return moved_over(p, car.dodge);
        }
        let front = self.front_of(car);
        let (dx, dz) = direction(car.rear, (front.x, front.z)).unwrap_or((p.dx, p.dz));
        LanePoint {
            x: front.x - dx * WHEELBASE / 2.0,
            y: p.y,
            z: front.z - dz * WHEELBASE / 2.0,
            dx,
            dz,
            grade: (front.y - p.y) / (WHEELBASE / 2.0),
        }
    }

    /// Where a car's front axle goes: on its lane, moved over by its `dodge`.
    fn front_of(&self, car: &TrafficCar) -> LanePoint {
        moved_over(self.point_ahead(car, WHEELBASE / 2.0), car.dodge)
    }

    /// Pulls a kinematic car's rear axle along behind its front one, towards it and never
    /// sideways, so that the car turns only as fast as it drives.
    fn trail(&mut self, i: usize) {
        let front = self.front_of(&self.cars[i]);
        let car = &mut self.cars[i];
        if let Some((dx, dz)) = direction(car.rear, (front.x, front.z)) {
            car.rear = (front.x - dx * WHEELBASE, front.z - dz * WHEELBASE);
        }
    }

    /// Points a kinematic car in the direction (dx, dz), with its front axle where it is.
    fn point_along(&mut self, i: usize, dx: f64, dz: f64) {
        let front = self.front_of(&self.cars[i]);
        self.cars[i].rear = (front.x - dx * WHEELBASE, front.z - dz * WHEELBASE);
    }

    /// Lines a kinematic car up with its lane.
    fn align(&mut self, i: usize) {
        let car = &self.cars[i];
        let p = self.graph.lanes[car.lane()].point_at(car.s);
        self.point_along(i, p.dx, p.dz);
    }

    /// Has a car driven in the physics, or moved along its lane again (lined up with it; see
    /// `release` to go on from where the physics left it).
    pub fn set_physical(&mut self, id: u32, physical: bool) {
        let Some(i) = self.index_of(id) else { return };
        let was = std::mem::replace(&mut self.cars[i].physical, physical);
        if was && !physical {
            self.align(i);
        }
    }

    /// Takes a car back from the physics, `sync`ed, where it is: its centre (x, z) and the
    /// direction it points in (any length). It eases back to the middle of its lane from there.
    pub fn release(&mut self, id: u32, x: f64, z: f64, dx: f64, dz: f64) {
        let Some(i) = self.index_of(id) else { return };
        let on_lane = self.point_ahead(&self.cars[i], WHEELBASE / 2.0);
        let (dx, dz) = direction((0.0, 0.0), (dx, dz)).unwrap_or((on_lane.dx, on_lane.dz));
        let (rx, rz) = (x + dx * WHEELBASE / 2.0 - on_lane.x, z + dz * WHEELBASE / 2.0 - on_lane.z);
        let car = &mut self.cars[i];
        car.physical = false;
        car.dodge = rx * on_lane.dz - rz * on_lane.dx;
        self.point_along(i, dx, dz);
    }

    /// Puts a car on `lane` at station `s` going `v` m/s (tests, scripted scenes); its id.
    pub fn place(&mut self, lane: usize, s: f64, v: f64, pace: f64, paint: usize) -> u32 {
        let id = self.next_id;
        self.next_id += 1;
        self.cars.push(TrafficCar::new(id, lane, s, v, pace, paint));
        let i = self.cars.len() - 1;
        self.plan(i);
        self.align(i);
        id
    }

    /// Drops every car.
    pub fn clear(&mut self) {
        while let Some(car) = self.cars.last() {
            self.remove(car.id);
        }
        self.started = false;
    }

    /// Takes a car out of the traffic (a wreck the game gives up on).
    pub fn remove(&mut self, id: u32) {
        let Some(i) = self.index_of(id) else { return };
        if let Some(c) = self.cars[i].granted {
            self.hold(c, -1);
        }
        self.cars.remove(i);
    }

    /// A short digest of every car's state, for determinism checks: `<cars>:<fnv1a hex>`.
    pub fn hash(&self) -> String {
        let mut h: u32 = 0x811c_9dc5;
        let mut mix = |n: i64| {
            h ^= n as i32 as u32;
            h = h.wrapping_mul(0x0100_0193);
        };
        let milli = |v: f64| libm::floor(v * 1000.0 + 0.5) as i64;
        for c in &self.cars {
            mix(i64::from(c.id));
            mix(c.lane() as i64);
            mix(milli(c.s));
            mix(milli(c.v));
            mix(milli(c.dodge));
            if !c.physical {
                mix(milli(c.rear.0));
                mix(milli(c.rear.1));
            }
        }
        format!("{}:{h:08x}", self.cars.len())
    }

    // ---- steps ---------------------------------------------------------------

    fn build_occupancy(&mut self) {
        self.occupancy.clear();
        for (i, car) in self.cars.iter().enumerate() {
            self.occupancy.entry(car.lane()).or_default().push(i);
        }
        let cars = &self.cars;
        for list in self.occupancy.values_mut() {
            list.sort_by(|&a, &b| cars[a].s.total_cmp(&cars[b].s).then(cars[a].id.cmp(&cars[b].id)));
        }
    }

    /// Takes this step's junction requests in priority order; returns the cars told to wait.
    fn grant(&mut self, dt: f64) -> Vec<u32> {
        struct Request {
            car: usize,
            conn: usize,
            dist: f64,
            priority: u32,
        }
        let lanes = &self.graph.lanes;
        let mut requests: Vec<Request> = Vec::new();
        for (i, car) in self.cars.iter().enumerate() {
            if car.granted.is_some() || car.path.len() < 2 {
                continue;
            }
            let lane = &lanes[car.lane()];
            let conn = car.path[1];
            if lane.kind != LaneKind::Road || lanes[conn].kind != LaneKind::Connector {
                continue;
            }
            let dist = lane.length - car.s - car.length / 2.0;
            let window = ((car.v * car.v) / (2.0 * 3.0) + 1.5 * car.v + 8.0).max(20.0);
            if dist > window {
                continue;
            }
            let priority = lane.rank + if car.waited > PATIENCE { 100 } else { 0 };
            requests.push(Request { car: i, conn, dist, priority });
        }
        let cars = &self.cars;
        requests.sort_by(|a, b| {
            b.priority.cmp(&a.priority).then(a.dist.total_cmp(&b.dist)).then(cars[a.car].id.cmp(&cars[b.car].id))
        });
        let mut denied = Vec::new();
        let mut asked: HashMap<usize, Vec<usize>> = HashMap::new();
        for r in requests {
            let j = self.graph.lanes[r.conn].to;
            let before = asked.entry(j).or_default();
            let graph = &self.graph;
            let blocked = before.iter().any(|&c| graph.conflicts(c, r.conn))
                || self.held.get(&j).is_some_and(|m| m.keys().any(|&c| graph.conflicts(c, r.conn)));
            before.push(r.conn);
            let car = &mut self.cars[r.car];
            if blocked {
                car.waited += dt;
                denied.push(car.id);
            } else {
                car.granted = Some(r.conn);
                car.waited = 0.0;
                self.hold(r.conn, 1);
            }
        }
        denied
    }

    fn hold(&mut self, conn: usize, delta: i32) {
        let j = self.graph.lanes[conn].to;
        let m = self.held.entry(j).or_default();
        let n = m.get(&conn).copied().unwrap_or(0) as i32 + delta;
        if n > 0 {
            m.insert(conn, n as u32);
        } else {
            m.remove(&conn);
        }
        if m.is_empty() {
            self.held.remove(&j);
        }
    }

    /// IDM against the nearest thing ahead: a car, an obstacle, or the stop line if told to wait.
    fn accel_of(&self, index: usize, waiting: bool, obstacles: &[Obstacle]) -> f64 {
        let lanes = &self.graph.lanes;
        let car = &self.cars[index];
        let (mut gap, mut dv) = (f64::INFINITY, 0.0);
        let front = car.s + car.length / 2.0;
        // Cars ahead along the planned lanes.
        let mut base = 0.0;
        for (i, &l) in car.path.iter().enumerate() {
            if base - car.s >= LOOKAHEAD {
                break;
            }
            if i == 1 && waiting {
                gap = base - front;
                dv = car.v;
                break;
            }
            let leader = self.occupancy.get(&l).and_then(|list| {
                list.iter()
                    .map(|&o| &self.cars[o])
                    .find(|o| o.id != car.id && (i > 0 || o.s > car.s || (o.s == car.s && o.id > car.id)))
            });
            if let Some(leader) = leader {
                gap = base + leader.s - leader.length / 2.0 - front;
                dv = car.v - leader.v;
                break;
            }
            base += lanes[l].length;
        }
        // Obstacles in its lanes ahead.
        if !obstacles.is_empty() {
            let here = self.position_of(car);
            for ob in obstacles {
                if libm::hypot(ob.x - here.x, ob.z - here.z) > LOOKAHEAD.min(gap + car.length + ob.length) {
                    continue;
                }
                let mut offset = 0.0;
                for (i, &l) in car.path.iter().enumerate() {
                    if offset - car.s >= LOOKAHEAD {
                        break;
                    }
                    let lane = &lanes[l];
                    let lo = if i == 0 { car.s } else { 0.0 };
                    let (s, distance) = lane.project(ob.x, ob.z, lo, lane.length);
                    if distance < IN_LANE && (i > 0 || s > car.s + 0.01) {
                        let g = offset + s - ob.length / 2.0 - front;
                        if g < gap {
                            let along = lane.point_at(s);
                            let cos = libm::sin(ob.heading) * along.dx + libm::cos(ob.heading) * along.dz;
                            gap = g;
                            dv = car.v - (ob.speed * cos).max(0.0);
                        }
                        break;
                    }
                    offset += lane.length;
                }
            }
        }
        idm_accel(car.v, self.wanted(car), gap, dv, &IDM)
    }

    /// Moves cars over, away from an obstacle closing in fast from behind or head-on, and back
    /// when it has gone; sounds the horn when one does. Every car eases towards where it wants
    /// to be at `DODGE_RATE`, slower when it drives slowly.
    fn react(&mut self, dt: f64, obstacles: &[Obstacle]) {
        self.honks.clear();
        for car in &mut self.cars {
            car.since_honk += dt;
            let mut want = 0.0;
            let mut threat = false;
            if !obstacles.is_empty() {
                let here = self.graph.lanes[car.path[0]].point_at(car.s);
                for ob in obstacles {
                    if ob.person {
                        continue;
                    }
                    let (rx, rz) = (ob.x - here.x, ob.z - here.z);
                    if libm::hypot(rx, rz) > THREAT_DISTANCE {
                        continue;
                    }
                    let along = rx * here.dx + rz * here.dz;
                    let left = rx * here.dz - rz * here.dx;
                    if left.abs() > 4.0 {
                        continue;
                    }
                    // Its speed along the lane, and how fast it closes in.
                    let v_along = ob.speed * (libm::sin(ob.heading) * here.dx + libm::cos(ob.heading) * here.dz);
                    let closing = if along < 0.0 { v_along - car.v } else { car.v - v_along };
                    if closing < THREAT_SPEED {
                        continue;
                    }
                    threat = true;
                    // Away from its side; head-on or dead behind, to the right (the kerb).
                    want = if left.abs() > 0.5 { -left.signum() * DODGE } else { -DODGE };
                }
            }
            let step = DODGE_RATE.min(car.v * DODGE_SLOPE) * dt;
            car.dodge += (want - car.dodge).clamp(-step, step);
            if threat && car.since_honk >= HONK_EVERY {
                car.since_honk = 0.0;
                self.honks.push(car.id);
            }
        }
    }

    /// The speed a car wants now: its pace of the limit, eased down ahead of slower stretches.
    fn wanted(&self, car: &TrafficCar) -> f64 {
        let lanes = &self.graph.lanes;
        let reach = (car.v * car.v) / (2.0 * IDM.brake) + 20.0;
        let mut want = lanes[car.lane()].speed_at(car.s);
        let mut base = -car.s;
        for &l in &car.path {
            if base >= reach {
                break;
            }
            let lane = &lanes[l];
            for k in 0..lane.points.len() {
                let d = base + lane.stations[k];
                if d <= 0.0 {
                    continue;
                }
                if d > reach {
                    break;
                }
                want = want.min(libm::sqrt(lane.speeds[k] * lane.speeds[k] + 2.0 * IDM.brake * d));
            }
            base += lane.length;
        }
        (want * car.pace).max(1.0)
    }

    /// Moves a car on to its next lanes while it is past the end of its lane, releasing a
    /// junction it has driven through. False when it ran off the end of its plan (a dead end).
    fn advance(&mut self, i: usize) -> bool {
        self.plan(i);
        loop {
            let car = &self.cars[i];
            let length = self.graph.lanes[car.lane()].length;
            if car.s <= length {
                return true;
            }
            if car.path.len() < 2 {
                return false;
            }
            let next = car.path[1];
            if self.graph.lanes[next].kind == LaneKind::Connector && car.granted != Some(next) {
                // Not let through (yet): it waits at the line.
                let car = &mut self.cars[i];
                (car.s, car.v) = (length, 0.0);
                return true;
            }
            let car = &mut self.cars[i];
            car.s -= length;
            let left = car.path.pop_front().unwrap();
            if self.graph.lanes[left].kind == LaneKind::Connector {
                self.cars[i].granted = None;
                self.hold(left, -1);
            }
            self.plan(i);
        }
    }

    /// Extends a car's plan to `PLAN_AHEAD` metres, picking turns (straight on is likelier).
    fn plan(&mut self, i: usize) {
        let lanes = &self.graph.lanes;
        let car = &mut self.cars[i];
        let mut ahead = -car.s + car.path.iter().map(|&l| lanes[l].length).sum::<f64>();
        while ahead < PLAN_AHEAD {
            let last = &lanes[*car.path.back().unwrap()];
            if last.next.is_empty() {
                return;
            }
            let mut pick = last.next[0];
            if last.kind == LaneKind::Road && last.next.len() > 1 {
                let weights: Vec<f64> = last
                    .next
                    .iter()
                    .map(|&c| {
                        let turn = lanes[c].turn.abs();
                        if turn > 2.6 {
                            0.05
                        } else if turn < 0.5 {
                            3.0
                        } else {
                            1.0
                        }
                    })
                    .collect();
                pick = last.next[self.rng.weighted(&weights)];
            }
            car.path.push_back(pick);
            ahead += lanes[pick].length;
        }
    }

    fn spawn(&mut self, (fx, fz): (f64, f64), obstacles: &[Obstacle]) {
        let first = !self.started;
        self.started = true;
        let attempts = if first { self.density * 4 } else { 3 };
        let mut k = 0;
        while k < attempts && self.cars.len() < self.density {
            k += 1;
            let angle = self.rng.uniform() * 2.0 * PI;
            let r = if first { self.rng.range(30.0, self.radius) } else { self.rng.range(self.spawn_min, self.radius) };
            let samples = self.graph.samples_at(fx + libm::cos(angle) * r, fz + libm::sin(angle) * r);
            if samples.is_empty() {
                continue;
            }
            let (lane, s) = samples[self.rng.int(samples.len())];
            let p = self.graph.lanes[lane].point_at(s);
            if libm::hypot(p.x - fx, p.z - fz) > self.radius {
                continue;
            }
            let near = if first { 25.0 } else { self.spawn_min };
            if obstacles.iter().any(|o| libm::hypot(o.x - p.x, o.z - p.z) < near) {
                continue;
            }
            if self.keep_clear.is_some_and(|c| c.rejects(p.x, p.z)) {
                continue;
            }
            let cars = &self.cars;
            if self.occupancy.get(&lane).is_some_and(|list| list.iter().any(|&o| (cars[o].s - s).abs() < 30.0)) {
                continue;
            }
            let pace = self.rng.range(0.85, 1.08);
            let paint = self.rng.int(PAINTS);
            let v = 0.8 * pace * self.graph.lanes[lane].speed_at(s);
            let id = self.next_id;
            self.next_id += 1;
            self.cars.push(TrafficCar::new(id, lane, s, v, pace, paint));
            let i = self.cars.len() - 1;
            self.plan(i);
            self.align(i);
            let cars = &self.cars;
            let list = self.occupancy.entry(lane).or_default();
            list.push(i);
            list.sort_by(|&a, &b| cars[a].s.total_cmp(&cars[b].s).then(cars[a].id.cmp(&cars[b].id)));
        }
    }
}

/// `p` moved `dodge` metres to the left of its direction of travel, which is (dz, -dx).
fn moved_over(mut p: LanePoint, dodge: f64) -> LanePoint {
    p.x += p.dz * dodge;
    p.z -= p.dx * dodge;
    p
}

/// The unit direction from `a` to `b`, or none when they are the same point.
fn direction(a: (f64, f64), b: (f64, f64)) -> Option<(f64, f64)> {
    let (dx, dz) = (b.0 - a.0, b.1 - a.1);
    let len = libm::hypot(dx, dz);
    (len > 1e-6).then(|| (dx / len, dz / len))
}
