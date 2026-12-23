//! The simulation's physics world: Rapier for rigid bodies and collisions, the `vehicle`
//! crate for cars. One `step()` is one 120 Hz game tick, run as three 360 Hz substeps so
//! suspension and tyres stay stable. The same code runs in the browser (WASM), on the
//! server and in native tests, and gives the same bits on each.

pub mod handling;
pub mod terrain;

use std::collections::BTreeMap;

use rapier3d::parry::query::ShapeCastOptions;
use rapier3d::parry::utils::Array2;
use rapier3d::prelude::*;
pub use terrain::{HEIGHT_RES, Lod, StreamReport, TILE_SIZE, TerrainRings, TileHeights, TileKey, TileSource};
use vehicle::{AppliedForce, CarSpec, ChassisQuery, ChassisState, DriverInput, GroundHit, Surface, Vehicle, Weather};

pub const TICK_RATE: u32 = 120;
pub const SUBSTEPS: u32 = 3;
pub const SUBSTEP_DT: f32 = 1.0 / (TICK_RATE * SUBSTEPS) as f32;

pub type CarId = u32;

struct Car {
    body: RigidBodyHandle,
    vehicle: Vehicle,
    input: DriverInput,
}

pub struct Simulation {
    world: PhysicsWorld,
    cars: Vec<Option<Car>>,
    tick: u64,
    pub weather: Weather,
    scratch: Vec<AppliedForce>,
    /// Loaded terrain tiles, in key order.
    terrain: BTreeMap<TileKey, (Lod, ColliderHandle)>,
    /// Static meshes that belong to a tile (roads, bridge decks, building walls).
    tile_meshes: BTreeMap<TileKey, Vec<ColliderHandle>>,
    /// Per-cell ground surfaces of terrain tiles (land cover), kept across level-of-detail swaps.
    terrain_surfaces: BTreeMap<TileKey, SurfaceGrid>,
}

/// A tile's ground surface per cell: `res` x `res` surface ids, row-major from the tile's
/// -x, -z corner (rows along z, as the heights).
struct SurfaceGrid {
    res: usize,
    cells: Vec<u8>,
}

/// Set in a terrain heightfield's `user_data` (above the surface id in the low byte): its
/// surface may come from the tile's surface grid.
const TERRAIN_FLAG: u128 = 1 << 8;

impl Default for Simulation {
    fn default() -> Self {
        Self::new()
    }
}

fn v(x: vehicle::Vec3) -> Vector {
    Vector::new(x.x, x.y, x.z)
}
fn w(x: Vector) -> vehicle::Vec3 {
    vehicle::Vec3::new(x.x, x.y, x.z)
}

/// Ray casts for one car's wheels, ignoring its own chassis.
struct Query<'a> {
    world: &'a PhysicsWorld,
    own: RigidBodyHandle,
    surfaces: &'a BTreeMap<TileKey, SurfaceGrid>,
}

impl Query<'_> {
    /// The surface a hit on `collider` at `point` lands on: the collider's own, or, on terrain
    /// with a surface grid, the grid cell under the point.
    fn surface_at(&self, collider: &Collider, point: Vector) -> Surface {
        let own = Surface::from_id(collider.user_data as u8);
        if collider.user_data & TERRAIN_FLAG == 0 {
            return own;
        }
        let (fx, fz) = (point.x / TILE_SIZE, point.z / TILE_SIZE);
        let key = TileKey::new(fx.floor() as i32, fz.floor() as i32);
        match self.surfaces.get(&key) {
            Some(grid) => {
                let cell = |f: f32| (((f - f.floor()) * grid.res as f32) as usize).min(grid.res - 1);
                Surface::from_id(grid.cells[cell(fz) * grid.res + cell(fx)])
            }
            None => own,
        }
    }
}

impl ChassisQuery for Query<'_> {
    fn cast_suspension(&self, origin: vehicle::Vec3, dir: vehicle::Vec3, max_distance: f32) -> Option<GroundHit> {
        let ray = Ray::new(v(origin), v(dir));
        let filter = QueryFilter::default().exclude_rigid_body(self.own).exclude_sensors();
        let (handle, hit) = self.world.cast_ray_and_get_normal(&ray, max_distance, true, filter)?;
        let collider = &self.world.colliders[handle];
        let point = ray.point_at(hit.time_of_impact);
        let ground_velocity =
            collider.parent().map(|b| self.world.bodies[b].velocity_at_point(point)).unwrap_or(Vector::ZERO);
        Some(GroundHit {
            distance: hit.time_of_impact,
            normal: w(hit.normal),
            surface: self.surface_at(collider, point),
            ground_velocity: w(ground_velocity),
        })
    }
}

impl Simulation {
    pub fn new() -> Self {
        let mut world = PhysicsWorld::default();
        world.integration_parameters.dt = SUBSTEP_DT;
        Self {
            world,
            cars: Vec::new(),
            tick: 0,
            weather: Weather::default(),
            scratch: Vec::with_capacity(8),
            terrain: BTreeMap::new(),
            tile_meshes: BTreeMap::new(),
            terrain_surfaces: BTreeMap::new(),
        }
    }

    pub fn tick(&self) -> u64 {
        self.tick
    }

    /// A flat static ground box whose top is at y = 0.
    pub fn add_ground(&mut self, half_extent: f32, surface: Surface) {
        let collider = ColliderBuilder::cuboid(half_extent, 0.5, half_extent)
            .translation(Vector::new(0.0, -0.5, 0.0))
            .friction(0.8)
            .user_data(surface as u128);
        self.world.insert_collider(collider, None);
    }

    /// A static box, optionally rotated about Y and X (ramps, walls, kerbs).
    pub fn add_box(&mut self, center: [f32; 3], half: [f32; 3], yaw: f32, pitch: f32, surface: Surface) {
        let rot = Rotation::from_rotation_y(yaw) * Rotation::from_rotation_x(pitch);
        let collider = ColliderBuilder::cuboid(half[0], half[1], half[2])
            .position(Pose::from_parts(Vector::new(center[0], center[1], center[2]), rot))
            .friction(0.8)
            .user_data(surface as u128);
        self.world.insert_collider(collider, None);
    }

    /// Static triangle mesh (terrain tiles, road surfaces, bridges) with one surface type.
    pub fn add_trimesh(&mut self, vertices: &[f32], indices: &[u32], surface: Surface) -> Result<(), String> {
        let verts = vertices.as_chunks::<3>().0.iter().map(|c| Vector::new(c[0], c[1], c[2])).collect();
        let tris = indices.as_chunks::<3>().0.to_vec();
        let collider = ColliderBuilder::trimesh(verts, tris)
            .map_err(|e| format!("{e:?}"))?
            .friction(0.8)
            .user_data(surface as u128);
        self.world.insert_collider(collider, None);
        Ok(())
    }

    /// Loads (or replaces) a terrain tile as a heightfield: `heights` holds `res` × `res`
    /// samples in metres, row-major from the tile's −x, −z corner (row = z, column = x), as
    /// the world importer writes them (`res` = `HEIGHT_RES` for full resolution).
    pub fn insert_terrain_tile(
        &mut self,
        key: TileKey,
        lod: Lod,
        heights: &[f32],
        res: usize,
        surface: Surface,
    ) -> Result<(), String> {
        if res < 2 || heights.len() != res * res || heights.iter().any(|h| !h.is_finite()) {
            return Err(format!("terrain tile needs {res} x {res} finite heights, got {}", heights.len()));
        }
        self.remove_terrain_tile(key);
        // Parry's heightfield is centred on its origin: rows run along z, columns along x.
        let grid = Array2::from_fn(res, res, |row, col| heights[row * res + col]);
        let centre = Vector::new((key.tx as f32 + 0.5) * TILE_SIZE, 0.0, (key.tz as f32 + 0.5) * TILE_SIZE);
        let collider = ColliderBuilder::heightfield(grid, Vector::new(TILE_SIZE, 1.0, TILE_SIZE))
            .translation(centre)
            .friction(0.8)
            .user_data(surface as u128 | TERRAIN_FLAG);
        let handle = self.world.insert_collider(collider, None);
        self.terrain.insert(key, (lod, handle));
        Ok(())
    }

    /// Gives terrain tile `key` a ground surface per cell (its land cover): `cells` is `res` x
    /// `res` surface ids, row-major from the tile's -x, -z corner. Wheels on the tile's
    /// heightfield take the surface of the cell under them; without a grid, the tile's own.
    /// It applies to whichever level of detail is loaded and stays until
    /// `remove_terrain_surfaces`.
    pub fn set_terrain_surfaces(&mut self, key: TileKey, res: usize, cells: &[u8]) -> Result<(), String> {
        if res == 0 || cells.len() != res * res {
            return Err(format!("a surface grid needs {res} x {res} cells, got {}", cells.len()));
        }
        self.terrain_surfaces.insert(key, SurfaceGrid { res, cells: cells.to_vec() });
        Ok(())
    }

    /// Drops tile `key`'s surface grid; false if it had none.
    pub fn remove_terrain_surfaces(&mut self, key: TileKey) -> bool {
        self.terrain_surfaces.remove(&key).is_some()
    }

    /// Adds a static triangle mesh that belongs to tile `key` (its roads, bridge decks or
    /// building walls), with one surface type. It stays until `remove_tile_meshes(key)`,
    /// independent of the tile's heightfield and its level of detail.
    pub fn add_tile_mesh(
        &mut self,
        key: TileKey,
        vertices: &[f32],
        indices: &[u32],
        surface: Surface,
    ) -> Result<(), String> {
        if !vertices.len().is_multiple_of(3) || !indices.len().is_multiple_of(3) || indices.is_empty() {
            return Err("a tile mesh needs whole triangles".into());
        }
        let n = (vertices.len() / 3) as u32;
        if indices.iter().any(|&i| i >= n) || vertices.iter().any(|v| !v.is_finite()) {
            return Err("tile mesh index out of range or non-finite vertex".into());
        }
        let verts = vertices.as_chunks::<3>().0.iter().map(|c| Vector::new(c[0], c[1], c[2])).collect();
        let tris = indices.as_chunks::<3>().0.to_vec();
        let collider = ColliderBuilder::trimesh(verts, tris)
            .map_err(|e| format!("{e:?}"))?
            .friction(0.8)
            .user_data(surface as u128);
        let handle = self.world.insert_collider(collider, None);
        self.tile_meshes.entry(key).or_default().push(handle);
        Ok(())
    }

    /// Removes every mesh added to tile `key`; returns how many there were.
    pub fn remove_tile_meshes(&mut self, key: TileKey) -> usize {
        let handles = self.tile_meshes.remove(&key).unwrap_or_default();
        for &h in &handles {
            self.world.remove_collider(h);
        }
        handles.len()
    }

    /// Unloads a terrain tile; false if it wasn't loaded.
    pub fn remove_terrain_tile(&mut self, key: TileKey) -> bool {
        match self.terrain.remove(&key) {
            Some((_, handle)) => {
                self.world.remove_collider(handle);
                true
            }
            None => false,
        }
    }

    /// The loaded terrain tiles and their level of detail, in key order.
    pub fn terrain_tiles(&self) -> impl Iterator<Item = (TileKey, Lod)> + '_ {
        self.terrain.iter().map(|(k, (lod, _))| (*k, *lod))
    }

    /// What streaming would change for cars at `positions` (world x, z): tiles to load or
    /// switch to a level of detail (`Some`), and tiles to unload (`None`), in key order.
    pub fn terrain_plan(&self, rings: &TerrainRings, positions: &[[f32; 2]]) -> Vec<(TileKey, Option<Lod>)> {
        let wanted = rings.wanted(positions);
        let mut plan: Vec<(TileKey, Option<Lod>)> =
            self.terrain.iter().filter(|(k, _)| !wanted.contains_key(k)).map(|(k, _)| (*k, None)).collect();
        for (k, lod) in wanted {
            if self.terrain.get(&k).map(|t| t.0) != Some(lod) {
                plan.push((k, Some(lod)));
            }
        }
        plan.sort_by_key(|p| p.0);
        plan
    }

    /// Streams terrain around every car (and any `extra` points, e.g. a spawn): loads what
    /// `rings` asks for from `source`, switches levels of detail, unloads the rest.
    pub fn stream_terrain(
        &mut self,
        rings: &TerrainRings,
        extra: &[[f32; 2]],
        source: &mut dyn TileSource,
    ) -> StreamReport {
        let mut positions: Vec<[f32; 2]> = extra.to_vec();
        for car in self.cars.iter().flatten() {
            let p = self.world.bodies[car.body].center_of_mass();
            positions.push([p.x, p.z]);
        }
        let mut report = StreamReport::default();
        for (key, lod) in self.terrain_plan(rings, &positions) {
            match lod {
                None => {
                    self.remove_terrain_tile(key);
                    self.remove_tile_meshes(key);
                    report.unloaded += 1;
                }
                Some(lod) => {
                    let had = self.terrain.contains_key(&key);
                    let Some(tile) = source.tile(key) else {
                        report.missing += 1;
                        continue;
                    };
                    let (heights, res) = tile.grid(lod);
                    if self.insert_terrain_tile(key, lod, &heights, res, tile.surface).is_ok() {
                        if had { report.changed += 1 } else { report.loaded += 1 }
                    } else {
                        report.missing += 1;
                    }
                }
            }
        }
        report
    }

    /// The ground's height under world (x, z) and its surface: the highest static geometry
    /// there, found with a vertical ray. It tests each static collider directly (from just
    /// above its bounds, for precision), so it sees geometry added since the last step; the
    /// broad phase only catches up on `step`. For placing cars and checking terrain.
    pub fn ground_height(&self, x: f32, z: f32) -> Option<(f32, Surface)> {
        let mut best: Option<(f32, Surface)> = None;
        for (_, c) in self.world.colliders.iter() {
            if c.parent().is_some() || c.is_sensor() {
                continue;
            }
            let aabb = c.compute_aabb();
            if x < aabb.mins.x || x > aabb.maxs.x || z < aabb.mins.z || z > aabb.maxs.z {
                continue;
            }
            let top = aabb.maxs.y + 1.0;
            let ray = Ray::new(Vector::new(x, top, z), Vector::new(0.0, -1.0, 0.0));
            if let Some(toi) = c.shape().cast_ray(c.position(), &ray, top - aabb.mins.y + 1.0, true) {
                let y = top - toi;
                if best.is_none_or(|b| y > b.0) {
                    best = Some((y, Surface::from_id(c.user_data as u8)));
                }
            }
        }
        best
    }

    /// The highest static surface at (x, z) no higher than `below`: the ground someone stands on
    /// under a bridge, where `ground_height` gives the deck.
    pub fn ground_height_below(&self, x: f32, z: f32, below: f32) -> Option<f32> {
        let mut best: Option<f32> = None;
        let ray = Ray::new(Vector::new(x, below, z), Vector::new(0.0, -1.0, 0.0));
        for (_, c) in self.world.colliders.iter() {
            if c.parent().is_some() || c.is_sensor() {
                continue;
            }
            let aabb = c.compute_aabb();
            if x < aabb.mins.x || x > aabb.maxs.x || z < aabb.mins.z || z > aabb.maxs.z || below < aabb.mins.y {
                continue;
            }
            // From inside a solid shape there is no surface below to stand on.
            match c.shape().cast_ray(c.position(), &ray, below - aabb.mins.y + 1.0, true) {
                Some(toi) if toi > 0.0 => best = Some(best.map_or(below - toi, |b| b.max(below - toi))),
                _ => {}
            }
        }
        best
    }

    /// How far a ball of `radius` gets from `from` towards `to` before static geometry (terrain,
    /// roads, decks, pillars, building walls) stops it: 1 for all the way, 0 when it starts
    /// against something. Cars and other bodies don't count. The chase camera keeps its view of
    /// the car with it. It reads the broad phase, so it sees geometry added before the last
    /// `step`, and it changes nothing in the simulation.
    pub fn clear_fraction(&self, from: [f32; 3], to: [f32; 3], radius: f32) -> f32 {
        let start = Vector::new(from[0], from[1], from[2]);
        let path = Vector::new(to[0], to[1], to[2]) - start;
        if path.length_squared() < 1e-8 {
            return 1.0;
        }
        // The path is the ball's velocity, so the time of impact is the fraction travelled.
        let options = ShapeCastOptions { max_time_of_impact: 1.0, ..Default::default() };
        let pose = Pose::from_parts(start, Rotation::IDENTITY);
        let filter = QueryFilter::only_fixed().exclude_sensors();
        self.world
            .cast_shape(&pose, path, &Ball::new(radius), options, filter)
            .map_or(1.0, |(_, hit)| hit.time_of_impact.clamp(0.0, 1.0))
    }

    /// Adds a car with its centre of mass at `position`, facing `yaw` radians from +Z.
    pub fn spawn_car(&mut self, spec: CarSpec, position: [f32; 3], yaw: f32) -> CarId {
        let c = &spec.chassis;
        let half = c.half_extents;
        // Mass properties are set directly so the centre of mass sits at the body origin,
        // below the collision box (real cars carry their weight low), not at the box centre.
        let (x, y, z) = (2.0 * half[0], 2.0 * half[1], 2.0 * half[2]);
        let m = spec.mass;
        let inertia = Vector::new(m * (y * y + z * z) / 12.0, m * (x * x + z * z) / 12.0, m * (x * x + y * y) / 12.0);
        let offset = Vector::new(c.offset[0], c.offset[1], c.offset[2]);
        let body = RigidBodyBuilder::dynamic()
            .pose(Pose::from_parts(Vector::new(position[0], position[1], position[2]), Rotation::from_rotation_y(yaw)))
            .can_sleep(false)
            .ccd_enabled(true);
        let collider = ColliderBuilder::cuboid(half[0], half[1], half[2])
            .translation(offset)
            .mass_properties(MassProperties::new(-offset, m, inertia))
            .friction(0.4);
        let (body, _) = self.world.insert(body, collider);
        let car = Car { body, vehicle: Vehicle::new(spec), input: DriverInput::default() };
        if let Some(slot) = self.cars.iter().position(Option::is_none) {
            self.cars[slot] = Some(car);
            slot as CarId
        } else {
            self.cars.push(Some(car));
            (self.cars.len() - 1) as CarId
        }
    }

    pub fn remove_car(&mut self, id: CarId) {
        if let Some(car) = self.cars.get_mut(id as usize).and_then(Option::take) {
            self.world.remove_body_with_colliders(car.body, true);
        }
    }

    pub fn set_input(&mut self, id: CarId, input: DriverInput) {
        if let Some(Some(car)) = self.cars.get_mut(id as usize) {
            car.input = input.quantized();
        }
    }

    pub fn vehicle(&self, id: CarId) -> Option<&Vehicle> {
        self.cars.get(id as usize)?.as_ref().map(|c| &c.vehicle)
    }

    /// The car's model, to change its assists or read its state.
    pub fn vehicle_mut(&mut self, id: CarId) -> Option<&mut Vehicle> {
        self.cars.get_mut(id as usize)?.as_mut().map(|c| &mut c.vehicle)
    }

    /// Sets a car moving at `speed` m/s along its heading (its forward axis flattened onto the
    /// ground plane), every wheel rolling with it: a car taken over mid-drive (a traffic car
    /// handed from the kinematic traffic model to the physics) starts without a skid.
    pub fn set_car_speed(&mut self, id: CarId, speed: f32) {
        let Some(car) = self.cars.get_mut(id as usize).and_then(Option::as_mut) else {
            return;
        };
        let body = &mut self.world.bodies[car.body];
        let f = body.rotation() * Vector::Z;
        let flat = Vector::new(f.x, 0.0, f.z);
        let dir = if flat.length() > 1e-3 { flat.normalize() } else { Vector::Z };
        body.set_linvel(dir * speed, true);
        body.set_angvel(Vector::ZERO, true);
        let v = &mut car.vehicle;
        for (w, spec) in v.wheels.iter_mut().zip(&v.spec.wheels) {
            w.spin_rate = speed / spec.radius;
        }
    }

    /// Gives a car an impulse (N·s, world axes) at a world point: a body it ran into that isn't
    /// in the physics pushing back (a pedestrian it knocked down).
    pub fn apply_car_impulse(&mut self, id: CarId, impulse: [f32; 3], point: [f32; 3]) {
        let Some(car) = self.cars.get(id as usize).and_then(Option::as_ref) else {
            return;
        };
        let body = &mut self.world.bodies[car.body];
        body.apply_impulse_at_point(
            Vector::new(impulse[0], impulse[1], impulse[2]),
            Vector::new(point[0], point[1], point[2]),
            true,
        );
    }

    /// Puts a car at `position` facing `yaw`, standing still with its wheels stopped (a race
    /// resets a car that left the course to its last gate). Its gear, assists and input stay.
    pub fn place_car(&mut self, id: CarId, position: [f32; 3], yaw: f32) {
        let Some(car) = self.cars.get_mut(id as usize).and_then(Option::as_mut) else {
            return;
        };
        let body = &mut self.world.bodies[car.body];
        body.set_position(
            Pose::from_parts(Vector::new(position[0], position[1], position[2]), Rotation::from_rotation_y(yaw)),
            true,
        );
        body.set_linvel(Vector::ZERO, true);
        body.set_angvel(Vector::ZERO, true);
        for w in &mut car.vehicle.wheels {
            w.spin_rate = 0.0;
        }
    }

    /// Chassis state (centre of mass, rotation, velocities).
    pub fn chassis(&self, id: CarId) -> Option<ChassisState> {
        let car = self.cars.get(id as usize)?.as_ref()?;
        Some(chassis_state(&self.world.bodies[car.body]))
    }

    /// One 120 Hz tick.
    pub fn step(&mut self) {
        for _ in 0..SUBSTEPS {
            for car in self.cars.iter_mut().flatten() {
                let body = &self.world.bodies[car.body];
                let state = chassis_state(body);
                car.vehicle.weather = self.weather;
                let query = Query { world: &self.world, own: car.body, surfaces: &self.terrain_surfaces };
                self.scratch.clear();
                self.scratch.extend_from_slice(car.vehicle.step(SUBSTEP_DT, &car.input, &state, &query));
                let body = &mut self.world.bodies[car.body];
                body.reset_forces(false);
                body.reset_torques(false);
                for f in &self.scratch {
                    body.add_force_at_point(v(f.force), v(f.point), true);
                }
            }
            self.world.step();
        }
        self.tick += 1;
    }

    /// FNV-1a over the bits of every car's state: equal hashes mean identical simulations.
    pub fn state_hash(&self) -> u64 {
        let mut h: u64 = 0xcbf2_9ce4_8422_2325;
        let mut mix = |x: f32| {
            for b in x.to_bits().to_le_bytes() {
                h ^= b as u64;
                h = h.wrapping_mul(0x0100_0000_01b3);
            }
        };
        for car in self.cars.iter().flatten() {
            let s = chassis_state(&self.world.bodies[car.body]);
            for x in [s.position, s.linvel, s.angvel] {
                mix(x.x);
                mix(x.y);
                mix(x.z);
            }
            for x in [s.rotation.x, s.rotation.y, s.rotation.z, s.rotation.w] {
                mix(x);
            }
            for wh in &car.vehicle.wheels {
                mix(wh.spin_rate);
                mix(wh.compression);
            }
        }
        h
    }
}

fn chassis_state(body: &RigidBody) -> ChassisState {
    let r = body.rotation();
    ChassisState {
        position: w(body.center_of_mass()),
        rotation: vehicle::Quat { x: r.x, y: r.y, z: r.z, w: r.w },
        linvel: w(body.linvel()),
        angvel: w(body.angvel()),
    }
}

/// The fixed scenario used to check that native and WASM builds agree bit for bit:
/// a car on flat asphalt accelerates, turns, brakes and handbrakes for 10 seconds.
pub fn reference_scenario() -> (u64, ChassisState) {
    let spec = CarSpec::from_json(SAMPLE_CAR).expect("sample car");
    let mut sim = Simulation::new();
    sim.add_ground(500.0, Surface::Asphalt);
    sim.add_box([0.0, 0.0, 60.0], [4.0, 0.6, 6.0], 0.0, -0.12, Surface::Concrete);
    let car = sim.spawn_car(spec, [0.0, 0.6, 0.0], 0.0);
    for t in 0..(TICK_RATE * 10) {
        let s = t as f32 / TICK_RATE as f32;
        let input = DriverInput {
            throttle: if s < 6.0 { 1.0 } else { 0.0 },
            brake: if (6.0..7.5).contains(&s) { 0.8 } else { 0.0 },
            steer: if (3.0..5.0).contains(&s) { 0.35 } else { 0.0 },
            handbrake: if (7.5..8.0).contains(&s) { 1.0 } else { 0.0 },
            shift: 0,
        };
        sim.set_input(car, input);
        sim.step();
    }
    (sim.state_hash(), sim.chassis(car).expect("car"))
}

/// The sample car shipped with the vehicle crate (placeholder numbers).
pub const SAMPLE_CAR: &str = include_str!("../../vehicle/cars/sample-coupe.json");

#[cfg(test)]
mod tests {
    use super::*;

    fn sim_with_car() -> (Simulation, CarId) {
        let mut sim = Simulation::new();
        sim.add_ground(200.0, Surface::Asphalt);
        let car = sim.spawn_car(CarSpec::from_json(SAMPLE_CAR).unwrap(), [0.0, 0.6, 0.0], 0.0);
        (sim, car)
    }

    #[test]
    fn a_parked_car_settles_on_its_wheels() {
        let (mut sim, car) = sim_with_car();
        sim.set_input(car, DriverInput { handbrake: 1.0, ..Default::default() });
        for _ in 0..240 {
            sim.step();
        }
        let s = sim.chassis(car).unwrap();
        assert!(s.linvel.length() < 0.05, "still moving: {:?}", s.linvel);
        assert!(s.position.y > 0.3 && s.position.y < 0.7, "ride height {}", s.position.y);
        assert!(sim.vehicle(car).unwrap().wheels.iter().all(|w| w.in_contact));
    }

    /// A car facing down (or, with a negative `pitch`, up) a slope, radians.
    fn on_slope(pitch: f32) -> (Simulation, CarId) {
        let mut sim = Simulation::new();
        sim.add_box([0.0, -1.0, 0.0], [50.0, 1.0, 200.0], 0.0, pitch, Surface::Asphalt);
        let car = sim.spawn_car(CarSpec::from_json(SAMPLE_CAR).unwrap(), [0.0, 0.65, 0.0], 0.0);
        (sim, car)
    }

    fn run(sim: &mut Simulation, seconds: u32) {
        for _ in 0..TICK_RATE * seconds {
            sim.step();
        }
    }

    #[test]
    fn stands_still_with_no_pedal_pressed_even_on_a_slope() {
        for pitch in [0.0, 0.012, -0.012, 0.1, -0.1] {
            let (mut sim, car) = on_slope(pitch);
            run(&mut sim, 3);
            let from = sim.chassis(car).unwrap().position;
            run(&mut sim, 30);
            let moved = (sim.chassis(car).unwrap().position - from).length();
            assert!(moved < 0.01, "pitch {pitch}: moved {moved} m in 30 s");
        }
    }

    #[test]
    fn stands_still_until_a_pedal_is_pressed_then_drives_off_at_once() {
        let speed_after = |rest: u32| {
            let (mut sim, car) = sim_with_car();
            sim.set_input(car, DriverInput { handbrake: 1.0, throttle: 0.05, ..Default::default() });
            run(&mut sim, 1);
            sim.set_input(car, DriverInput::default());
            run(&mut sim, rest);
            sim.set_input(car, DriverInput { throttle: 0.6, ..Default::default() });
            run(&mut sim, 1);
            sim.vehicle(car).unwrap().drivetrain.speed
        };
        let (held, free) = (speed_after(3), speed_after(0));
        assert!(held > 2.0 && (held - free).abs() < 0.2, "{held} m/s from the hold, {free} m/s without");
    }

    #[test]
    fn coasting_is_not_held() {
        let (mut sim, car) = sim_with_car();
        run(&mut sim, 1);
        sim.set_car_speed(car, 5.0);
        run(&mut sim, 2);
        let v = sim.vehicle(car).unwrap().drivetrain.speed;
        assert!(v > 3.0, "rolls on at {v} m/s");
    }

    #[test]
    fn full_throttle_reaches_100_kmh_in_a_plausible_time() {
        let (mut sim, car) = sim_with_car();
        sim.set_input(car, DriverInput { throttle: 1.0, ..Default::default() });
        let mut t100 = None;
        for t in 0..(TICK_RATE * 15) {
            sim.step();
            if t100.is_none() && sim.vehicle(car).unwrap().drivetrain.speed > 100.0 / 3.6 {
                t100 = Some(t as f32 / TICK_RATE as f32);
            }
        }
        let t = t100.expect("never reached 100 km/h");
        assert!(t > 3.0 && t < 9.0, "0-100 km/h in {t:.2} s");
        let s = sim.chassis(car).unwrap();
        assert!(s.position.z > 50.0 && s.position.x.abs() < 3.0, "went off line: {:?}", s.position);
        assert!(sim.vehicle(car).unwrap().drivetrain.gear >= 3);
    }

    #[test]
    fn an_impulse_against_a_moving_car_slows_it_a_little() {
        let (mut sim, car) = sim_with_car();
        for _ in 0..TICK_RATE {
            sim.step();
        }
        sim.set_car_speed(car, 15.0);
        sim.step();
        let before = sim.chassis(car).unwrap().linvel.z;
        let p = sim.chassis(car).unwrap().position;
        // A pedestrian thrown ahead at 12 m/s: 75 kg x 12 m/s back on the car, at its front.
        sim.apply_car_impulse(car, [0.0, 0.0, -900.0], [p.x, p.y + 0.3, p.z + 2.0]);
        sim.step();
        let after = sim.chassis(car).unwrap().linvel.z;
        assert!(before - after > 0.3 && before - after < 1.5, "{before} -> {after}");
    }

    #[test]
    fn a_car_set_moving_rolls_on_without_a_skid() {
        let (mut sim, car) = sim_with_car();
        for _ in 0..TICK_RATE {
            sim.step();
        }
        sim.set_car_speed(car, 15.0);
        let mut worst_slip = 0.0f32;
        for _ in 0..(TICK_RATE / 2) {
            sim.set_input(car, DriverInput { throttle: 0.2, ..Default::default() });
            sim.step();
            let v = sim.vehicle(car).unwrap();
            worst_slip = v.wheels.iter().fold(worst_slip, |m, w| m.max(w.slip_ratio.abs()));
        }
        let speed = sim.vehicle(car).unwrap().drivetrain.speed;
        assert!((13.5..16.0).contains(&speed), "speed after half a second: {speed}");
        assert!(worst_slip < 0.1, "slip ratio {worst_slip}");
        let s = sim.chassis(car).unwrap();
        assert!(s.position.x.abs() < 0.3, "drifted sideways: {:?}", s.position);
    }

    #[test]
    fn a_placed_car_stands_where_it_was_put() {
        let (mut sim, car) = sim_with_car();
        sim.set_input(car, DriverInput { throttle: 1.0, steer: 0.4, ..Default::default() });
        for _ in 0..(TICK_RATE * 3) {
            sim.step();
        }
        sim.set_input(car, DriverInput::default());
        let y = sim.chassis(car).unwrap().position.y;
        sim.place_car(car, [5.0, y + 0.05, 40.0], std::f32::consts::FRAC_PI_2);
        for _ in 0..TICK_RATE {
            sim.step();
        }
        let s = sim.chassis(car).unwrap();
        assert!((s.position.x - 5.0).abs() < 0.3 && (s.position.z - 40.0).abs() < 0.3, "moved: {:?}", s.position);
        // Facing +X: its forward axis (+Z in the car) turned a quarter left.
        let f = s.rotation.rotate(vehicle::Vec3::new(0.0, 0.0, 1.0));
        assert!(f.x > 0.95, "facing {f:?}");
        assert!(sim.vehicle(car).unwrap().drivetrain.speed.abs() < 0.2);
    }

    #[test]
    fn a_ball_is_stopped_by_walls_and_decks_but_not_by_cars() {
        let (mut sim, _) = sim_with_car();
        // A wall across +X at 10 m, and a deck 5 m up over -X.
        sim.add_box([10.5, 2.0, 0.0], [0.5, 2.0, 5.0], 0.0, 0.0, Surface::Concrete);
        sim.add_box([-10.0, 5.5, 0.0], [5.0, 0.5, 5.0], 0.0, 0.0, Surface::Concrete);
        sim.step();
        let hash = sim.state_hash();
        let to_wall = sim.clear_fraction([0.0, 2.5, 0.0], [20.0, 2.5, 0.0], 0.3);
        assert!((to_wall * 20.0 - 9.7).abs() < 0.02, "stopped at {} m", to_wall * 20.0);
        let up = sim.clear_fraction([-10.0, 2.0, 0.0], [-10.0, 8.0, 0.0], 0.3);
        assert!((2.0 + up * 6.0 - 4.7).abs() < 0.02, "stopped at {} m", 2.0 + up * 6.0);
        assert_eq!(sim.clear_fraction([-3.0, 2.0, 0.0], [-20.0, 2.0, 0.0], 0.3), 1.0, "under the deck is clear");
        // Straight through the car.
        assert_eq!(sim.clear_fraction([0.0, 0.8, -6.0], [0.0, 0.8, 6.0], 0.3), 1.0);
        assert_eq!(sim.state_hash(), hash);
    }

    #[test]
    fn steering_left_turns_left() {
        let (mut sim, car) = sim_with_car();
        sim.set_input(car, DriverInput { throttle: 0.5, steer: 0.5, ..Default::default() });
        for _ in 0..(TICK_RATE * 4) {
            sim.step();
        }
        // +X is left in the car frame and the car starts facing +Z.
        assert!(sim.chassis(car).unwrap().position.x > 2.0);
    }

    #[test]
    fn braking_stops_the_car_then_reverses() {
        let (mut sim, car) = sim_with_car();
        sim.set_input(car, DriverInput { throttle: 1.0, ..Default::default() });
        for _ in 0..(TICK_RATE * 4) {
            sim.step();
        }
        sim.set_input(car, DriverInput { brake: 1.0, ..Default::default() });
        let mut slowest = f32::MAX;
        for _ in 0..(TICK_RATE * 6) {
            sim.step();
            slowest = slowest.min(sim.vehicle(car).unwrap().drivetrain.speed.abs());
        }
        assert!(slowest < 0.3, "never stopped (slowest {slowest} m/s)");
        // Holding the brake at a standstill selects reverse, and the brake pedal then drives.
        assert_eq!(sim.vehicle(car).unwrap().drivetrain.gear, -1);
        assert!(sim.vehicle(car).unwrap().drivetrain.speed < -1.0);
    }

    #[test]
    fn the_reference_scenario_is_deterministic() {
        let (a, sa) = reference_scenario();
        let (b, _) = reference_scenario();
        assert_eq!(a, b);
        assert!(sa.position.y > 0.0, "fell through the ground");
    }
}
