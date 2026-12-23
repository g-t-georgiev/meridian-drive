//! Heightfield terrain: contact on a slope against the analytic height, seams between tiles
//! (full/full and full/coarse), and streaming around a moving car.
use physics_core::{
    HEIGHT_RES, Lod, SAMPLE_CAR, Simulation, TILE_SIZE, TerrainRings, TileHeights, TileKey, TileSource,
};
use vehicle::{CarSpec, DriverInput, Surface, Vec3};

/// Ground from a function, sampled the way the importer samples it.
struct Analytic<F: Fn(f32, f32) -> f32> {
    height: F,
    fetched: u32,
}

impl<F: Fn(f32, f32) -> f32> TileSource for Analytic<F> {
    fn tile(&mut self, key: TileKey) -> Option<TileHeights> {
        self.fetched += 1;
        let step = TILE_SIZE / (HEIGHT_RES - 1) as f32;
        let (x0, z0) = (key.tx as f32 * TILE_SIZE, key.tz as f32 * TILE_SIZE);
        let mut heights = Vec::with_capacity(HEIGHT_RES * HEIGHT_RES);
        for row in 0..HEIGHT_RES {
            for col in 0..HEIGHT_RES {
                heights.push((self.height)(x0 + col as f32 * step, z0 + row as f32 * step));
            }
        }
        Some(TileHeights { heights, surface: Surface::Asphalt })
    }
}

fn slope(x: f32, z: f32) -> f32 {
    2.0 + 0.10 * x + 0.05 * z
}

fn hills(x: f32, z: f32) -> f32 {
    8.0 * libm::sinf(x / 40.0) * libm::cosf(z / 55.0) + 0.02 * x
}

#[test]
fn heights_on_a_plane_are_exact_everywhere_including_seams() {
    let mut sim = Simulation::new();
    let mut src = Analytic { height: slope, fetched: 0 };
    let r = sim.stream_terrain(&TerrainRings { near: 1, far: 1 }, &[[10.0, 10.0]], &mut src);
    assert_eq!((r.loaded, r.unloaded, r.changed, r.missing), (9, 0, 0, 0));
    // A dense grid, plus every seam line and corner of the 3 x 3 block.
    let mut points = Vec::new();
    for i in 0..=96 {
        for j in 0..=96 {
            points.push((-256.0 + i as f32 * 8.0, -256.0 + j as f32 * 8.0));
        }
    }
    for k in [-256.0, 0.0, 256.0] {
        for t in -255..255 {
            points.push((k, t as f32 * 2.0 + 0.5));
            points.push((t as f32 * 2.0 + 0.5, k));
        }
    }
    for (x, z) in points {
        // Stay inside the loaded block (its far edges are its own border).
        let (x, z) = (x.clamp(-255.99, 511.99), z.clamp(-255.99, 511.99));
        let (h, surface) = sim.ground_height(x, z).unwrap_or_else(|| panic!("no ground at ({x}, {z})"));
        assert!((h - slope(x, z)).abs() < 2e-3, "({x}, {z}): {h} vs {}", slope(x, z));
        assert_eq!(surface, Surface::Asphalt);
    }
}

#[test]
fn a_car_on_a_slope_touches_the_analytic_ground() {
    let mut sim = Simulation::new();
    let mut src = Analytic { height: slope, fetched: 0 };
    let (x, z) = (100.0, 120.0);
    sim.stream_terrain(&TerrainRings::default(), &[[x, z]], &mut src);
    let spec = CarSpec::from_json(SAMPLE_CAR).unwrap();
    let car = sim.spawn_car(spec, [x, slope(x, z) + 0.7, z], 0.3);
    for _ in 0..360 {
        sim.set_input(car, DriverInput { brake: 1.0, handbrake: 1.0, ..Default::default() });
        sim.step();
    }
    let s = sim.chassis(car).unwrap();
    assert!(s.linvel.length() < 0.05, "settled on the slope: {:?}", s.linvel);
    let up = s.rotation.rotate(Vec3::Y);
    let v = sim.vehicle(car).unwrap();
    for (w, ws) in v.wheels.iter().zip(&v.spec.wheels) {
        assert!(w.in_contact);
        let contact = w.center - up * ws.radius;
        let ground = slope(contact.x, contact.z);
        assert!((contact.y - ground).abs() < 0.01, "{}: contact {} vs ground {ground}", ws.name, contact.y);
    }
    // The body sits at its flat-ground ride height above the slope (measured along its up).
    let clearance = (s.position.y - slope(s.position.x, s.position.z)) * up.y;
    assert!((0.35..0.55).contains(&clearance), "{clearance}");
}

#[test]
fn full_and_coarse_seams_leave_no_gaps() {
    let mut sim = Simulation::new();
    let mut src = Analytic { height: hills, fetched: 0 };
    let rings = TerrainRings { near: 1, far: 2 };
    let r = sim.stream_terrain(&rings, &[[128.0, 128.0]], &mut src);
    assert_eq!(r.loaded, 25);
    let tiles: Vec<_> = sim.terrain_tiles().collect();
    assert_eq!(tiles.iter().filter(|t| t.1 == Lod::Full).count(), 9);
    assert_eq!(tiles.iter().filter(|t| t.1 == Lod::Coarse).count(), 16);
    // Every vertical ray over the 5 x 5 block hits, including on and right beside seams.
    let (lo, hi) = (-512.0 + 0.01, 768.0 - 0.01);
    let mut worst_full_seam = 0.0f32;
    let mut worst_coarse_seam = 0.0f32;
    let n = 640;
    for i in 0..=n {
        let a = lo + (hi - lo) * i as f32 / n as f32;
        for k in -1..=2 {
            let seam = k as f32 * TILE_SIZE;
            for (x0, z0, x1, z1) in [(seam - 0.01, a, seam + 0.01, a), (a, seam - 0.01, a, seam + 0.01)] {
                let h0 = sim.ground_height(x0, z0).unwrap_or_else(|| panic!("gap at ({x0}, {z0})")).0;
                let h1 = sim.ground_height(x1, z1).unwrap_or_else(|| panic!("gap at ({x1}, {z1})")).0;
                let lod = |x: f32, z: f32| tiles.iter().find(|t| t.0 == TileKey::at(x, z)).map(|t| t.1);
                let step = (h1 - h0).abs();
                if lod(x0, z0) == Some(Lod::Full) && lod(x1, z1) == Some(Lod::Full) {
                    worst_full_seam = worst_full_seam.max(step);
                } else {
                    worst_coarse_seam = worst_coarse_seam.max(step);
                }
            }
        }
    }
    eprintln!("largest step across a full/full seam {worst_full_seam:.4} m, at a coarse seam {worst_coarse_seam:.4} m");
    // Shared border samples: full/full seams are continuous (2 cm apart at most hills' slope).
    assert!(worst_full_seam < 0.01, "{worst_full_seam}");
    // Coarse tiles keep every 4th sample: the step is their interpolation error, well
    // under the 8 m hills.
    assert!(worst_coarse_seam < 0.25, "{worst_coarse_seam}");
}

/// Drives 900 m in a straight line across tile seams, streaming every 30 ticks.
fn drive_streaming(height: fn(f32, f32) -> f32) -> (u64, u32, f32, physics_core::StreamReport) {
    let mut sim = Simulation::new();
    let mut src = Analytic { height, fetched: 0 };
    let rings = TerrainRings::default();
    let (x, z) = (60.0, 20.0);
    let mut total = sim.stream_terrain(&rings, &[[x, z]], &mut src);
    let car = sim.spawn_car(CarSpec::from_json(SAMPLE_CAR).unwrap(), [x, height(x, z) + 0.7, z], 0.0);
    let mut worst_vertical = 0.0f32;
    let mut t = 0;
    while sim.chassis(car).unwrap().position.z < 920.0 && t < 120 * 60 {
        let speed = sim.vehicle(car).unwrap().drivetrain.speed;
        sim.set_input(car, DriverInput { throttle: if speed < 25.0 { 0.7 } else { 0.0 }, ..Default::default() });
        sim.step();
        t += 1;
        if t % 30 == 0 {
            let r = sim.stream_terrain(&rings, &[], &mut src);
            total.loaded += r.loaded;
            total.unloaded += r.unloaded;
            total.changed += r.changed;
            total.missing += r.missing;
            // Exactly the 7 x 7 rings around the car, 3 x 3 of them full.
            let tiles: Vec<_> = sim.terrain_tiles().collect();
            assert_eq!(tiles.len(), 49);
            assert_eq!(tiles.iter().filter(|t| t.1 == Lod::Full).count(), 9);
        }
        let v = sim.vehicle(car).unwrap();
        // After it has dropped onto its wheels, it never loses the ground.
        assert!(t < 60 || v.wheels.iter().all(|w| w.in_contact), "lost the ground at tick {t}");
        if t > 120 {
            worst_vertical = worst_vertical.max(sim.chassis(car).unwrap().linvel.y.abs());
        }
    }
    assert!(sim.chassis(car).unwrap().position.z >= 920.0, "didn't get there");
    (sim.state_hash(), src.fetched, worst_vertical, total)
}

#[test]
fn streaming_follows_the_car_without_bumps() {
    let flat = |_x: f32, _z: f32| 0.0;
    let (hash, fetched, vertical, report) = drive_streaming(flat);
    eprintln!("flat: fetched {fetched}, worst vertical speed {vertical:.4} m/s, {report:?}");
    // Crossing seams on flat ground is invisible to the car.
    assert!(vertical < 0.02, "{vertical}");
    // It crossed 3 tile rows: each brings a new far row in and drops one, and moves the near
    // ring (coarse tiles turn full and full ones coarse).
    assert_eq!(report.missing, 0);
    assert!(report.unloaded >= 21 && report.changed >= 18, "{report:?}");
    // On a slope too, and the run is deterministic.
    let a = drive_streaming(slope);
    let b = drive_streaming(slope);
    assert_eq!(a.0, b.0);
    assert!(a.2 < 3.0, "{}", a.2);
    assert_ne!(hash, a.0);
}

#[test]
fn tile_meshes_sit_on_the_terrain_and_unload_with_their_tile() {
    let mut sim = Simulation::new();
    let mut src = Analytic { height: slope, fetched: 0 };
    sim.stream_terrain(&TerrainRings { near: 0, far: 0 }, &[[10.0, 10.0]], &mut src);
    // A 6 m wide road strip 6 cm above the slope, along z through the tile.
    let mut vertices = Vec::new();
    for z in [0.0f32, 256.0] {
        for x in [7.0f32, 13.0] {
            vertices.extend_from_slice(&[x, slope(x, z) + 0.06, z]);
        }
    }
    sim.add_tile_mesh(TileKey::new(0, 0), &vertices, &[0, 2, 1, 1, 2, 3], Surface::Concrete).unwrap();
    let (h, surface) = sim.ground_height(10.0, 100.0).unwrap();
    assert_eq!(surface, Surface::Concrete);
    assert!((h - (slope(10.0, 100.0) + 0.06)).abs() < 2e-3, "{h}");
    // Off the strip it's the terrain again.
    assert_eq!(sim.ground_height(50.0, 100.0).unwrap().1, Surface::Asphalt);
    assert!(sim.add_tile_mesh(TileKey::new(0, 0), &vertices, &[0, 2, 9], Surface::Concrete).is_err());
    // Streaming away unloads the tile's meshes with it.
    sim.stream_terrain(&TerrainRings { near: 0, far: 0 }, &[[1000.0, 1000.0]], &mut src);
    assert_eq!(sim.remove_tile_meshes(TileKey::new(0, 0)), 0);
    assert!(sim.ground_height(10.0, 100.0).is_none());
}

#[test]
fn the_ground_under_a_deck_is_found_below_it() {
    let mut sim = Simulation::new();
    let mut src = Analytic { height: slope, fetched: 0 };
    sim.stream_terrain(&TerrainRings { near: 0, far: 0 }, &[[10.0, 10.0]], &mut src);
    // A deck 6 m above the slope.
    let mut vertices = Vec::new();
    for z in [0.0f32, 256.0] {
        for x in [7.0f32, 13.0] {
            vertices.extend_from_slice(&[x, slope(x, z) + 6.0, z]);
        }
    }
    sim.add_tile_mesh(TileKey::new(0, 0), &vertices, &[0, 2, 1, 1, 2, 3], Surface::Concrete).unwrap();
    let ground = slope(10.0, 100.0);
    assert!((sim.ground_height(10.0, 100.0).unwrap().0 - (ground + 6.0)).abs() < 1e-2);
    assert!((sim.ground_height_below(10.0, 100.0, ground + 1.0).unwrap() - ground).abs() < 1e-2);
    assert!((sim.ground_height_below(10.0, 100.0, ground + 7.0).unwrap() - (ground + 6.0)).abs() < 1e-2);
    assert!(sim.ground_height_below(10.0, 100.0, ground - 1.0).is_none());
}

#[test]
fn wheels_take_the_land_cover_surface_of_the_cell_under_them() {
    let flat = |_: f32, _: f32| 0.0;
    let mut sim = Simulation::new();
    let mut src = Analytic { height: flat, fetched: 0 };
    sim.stream_terrain(&TerrainRings::default(), &[[100.0, 120.0]], &mut src);
    // Tile (0, 0): sand where z < 128, forest floor beyond (rows run along z).
    let (sand, forest) = (Surface::Sand as u8, Surface::ForestFloor as u8);
    sim.set_terrain_surfaces(TileKey::new(0, 0), 2, &[sand, sand, forest, forest]).unwrap();
    assert!(sim.set_terrain_surfaces(TileKey::new(0, 0), 2, &[sand]).is_err());
    let spec = CarSpec::from_json(SAMPLE_CAR).unwrap();
    let on_sand = sim.spawn_car(spec.clone(), [100.0, 0.7, 60.0], 0.0);
    let in_forest = sim.spawn_car(spec.clone(), [100.0, 0.7, 200.0], 0.0);
    // Next door, a tile without a grid keeps the tile's own surface.
    let next_door = sim.spawn_car(spec, [300.0, 0.7, 60.0], 0.0);
    let settle = |sim: &mut Simulation| {
        for _ in 0..120 {
            for car in [on_sand, in_forest, next_door] {
                sim.set_input(car, DriverInput { brake: 1.0, ..Default::default() });
            }
            sim.step();
        }
    };
    let surfaces = |sim: &Simulation, car| -> Vec<Surface> {
        sim.vehicle(car)
            .unwrap()
            .wheels
            .iter()
            .map(|w| {
                assert!(w.in_contact);
                Surface::from_id(w.surface)
            })
            .collect()
    };
    settle(&mut sim);
    assert_eq!(surfaces(&sim, on_sand), vec![Surface::Sand; 4]);
    assert_eq!(surfaces(&sim, in_forest), vec![Surface::ForestFloor; 4]);
    assert_eq!(surfaces(&sim, next_door), vec![Surface::Asphalt; 4]);
    // A level-of-detail swap keeps the grid; removing it gives the tile's own surface back.
    let tile = src.tile(TileKey::new(0, 0)).unwrap();
    let coarse: Vec<f32> = (0..17 * 17).map(|k| tile.heights[(k / 17) * 4 * HEIGHT_RES + (k % 17) * 4]).collect();
    sim.insert_terrain_tile(TileKey::new(0, 0), Lod::Coarse, &coarse, 17, Surface::Asphalt).unwrap();
    settle(&mut sim);
    assert_eq!(surfaces(&sim, on_sand), vec![Surface::Sand; 4]);
    assert!(sim.remove_terrain_surfaces(TileKey::new(0, 0)));
    settle(&mut sim);
    assert_eq!(surfaces(&sim, on_sand), vec![Surface::Asphalt; 4]);
}
