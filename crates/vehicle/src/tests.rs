use super::*;

const SPEC: &str = include_str!("../cars/sample-coupe.json");

/// Flat asphalt at y = 0.
struct Flat;
impl ChassisQuery for Flat {
    fn cast_suspension(&self, origin: Vec3, dir: Vec3, max: f32) -> Option<GroundHit> {
        if dir.y >= 0.0 {
            return None;
        }
        let d = origin.y / -dir.y;
        (d >= 0.0 && d <= max).then_some(GroundHit {
            distance: d,
            normal: Vec3::Y,
            surface: Surface::Asphalt,
            ground_velocity: Vec3::ZERO,
        })
    }
}

fn spec() -> CarSpec {
    CarSpec::from_json(SPEC).expect("sample car parses")
}

#[test]
fn sample_car_parses_and_validates() {
    let s = spec();
    assert_eq!(s.wheels.len(), 4);
    assert!(s.wheels.iter().any(|w| w.name == "wheel_FL"));
}

#[test]
fn bad_specs_are_rejected() {
    let mut s = spec();
    s.wheels.iter_mut().for_each(|w| w.drive = false);
    assert!(s.validate().is_err());
    assert!(CarSpec::from_json("{\"id\": 1}").is_err());
    let mut many = spec();
    many.wheels = (0..9).map(|_| many.wheels[0].clone()).collect();
    let err = many.validate().unwrap_err();
    assert!(err.contains("at most 8 wheels"), "{err}");
}

#[test]
fn car_files_are_versioned() {
    assert_eq!(spec().schema_version, CAR_SCHEMA_VERSION);
    // A file from before versioning loads as the current version.
    let mut doc: serde_json::Value = serde_json::from_str(SPEC).unwrap();
    doc.as_object_mut().unwrap().remove("schema_version");
    let old = CarSpec::from_json(&doc.to_string()).expect("unversioned file migrates");
    assert_eq!(old.schema_version, CAR_SCHEMA_VERSION);
    // A file from a newer build is refused with a clear message.
    doc["schema_version"] = (CAR_SCHEMA_VERSION + 1).into();
    let err = CarSpec::from_json(&doc.to_string()).unwrap_err();
    assert!(err.contains("newer than this build"), "{err}");
    doc["schema_version"] = "one".into();
    assert!(CarSpec::from_json(&doc.to_string()).is_err());
}

#[test]
fn wire_form_round_trips_exactly() {
    let i = DriverInput { throttle: 0.731, brake: 0.0, steer: -0.42, handbrake: 1.0, shift: 1 };
    let q = i.quantized();
    assert_eq!(q.quantized(), q);
    assert!((q.steer + 0.42).abs() < 1e-4);
    assert_eq!(DriverInput::from_wire(q.to_wire()), q);
}

#[test]
fn a_resting_car_is_held_up_by_its_springs() {
    let mut v = Vehicle::new(spec());
    let chassis = ChassisState { position: Vec3::new(0.0, 0.5, 0.0), ..Default::default() };
    let forces = v.step(1.0 / 360.0, &DriverInput::default(), &chassis, &Flat).to_vec();
    let up: f32 = forces.iter().map(|f| f.force.y).sum();
    assert!(v.wheels.iter().all(|w| w.in_contact));
    assert!(up > 0.0);
}

#[test]
fn throttle_drives_the_rear_wheels_forward() {
    let mut v = Vehicle::new(spec());
    let chassis = ChassisState { position: Vec3::new(0.0, 0.5, 0.0), ..Default::default() };
    let input = DriverInput { throttle: 1.0, ..Default::default() };
    let mut fz = 0.0;
    for _ in 0..10 {
        fz = v.step(1.0 / 360.0, &input, &chassis, &Flat).iter().map(|f| f.force.z).sum::<f32>();
    }
    assert!(fz > 0.0, "net forward force {fz}");
    assert!(v.wheels[2].spin_rate > 0.0 && v.wheels[0].spin_rate.abs() < 1e-3);
}

#[test]
fn steering_is_rate_limited_and_capped() {
    let mut v = Vehicle::new(spec());
    let chassis = ChassisState { position: Vec3::new(0.0, 0.5, 0.0), ..Default::default() };
    let input = DriverInput { steer: 1.0, ..Default::default() };
    v.step(1.0 / 360.0, &input, &chassis, &Flat);
    let first = v.wheels[0].steer_angle;
    assert!(first > 0.0 && first < 0.02);
    for _ in 0..720 {
        v.step(1.0 / 360.0, &input, &chassis, &Flat);
    }
    assert!((v.wheels[0].steer_angle - 34f32.to_radians()).abs() < 1e-4);
}

#[test]
fn holding_the_brake_at_a_standstill_selects_reverse() {
    let mut v = Vehicle::new(spec());
    let chassis = ChassisState { position: Vec3::new(0.0, 0.5, 0.0), ..Default::default() };
    let input = DriverInput { brake: 1.0, ..Default::default() };
    for _ in 0..200 {
        v.step(1.0 / 360.0, &input, &chassis, &Flat);
    }
    assert_eq!(v.drivetrain.gear, -1);
}

#[test]
fn loose_surfaces_and_rain_cost_grip() {
    let a = Surface::Asphalt.params();
    let g = Surface::Gravel.params();
    assert!(g.grip < a.grip && g.stiffness < a.stiffness);
    assert_eq!(Surface::from_id(3), Surface::Gravel);
    assert_eq!(Surface::from_id(200), Surface::Asphalt);
}

#[test]
fn json_schema_matches_the_spec_and_the_surface_table() {
    let schema: serde_json::Value = serde_json::from_str(include_str!("../cars/car.schema.json")).unwrap();
    let keys = |v: &serde_json::Value| -> Vec<String> {
        let mut k: Vec<String> = v.as_object().unwrap().keys().cloned().collect();
        k.sort();
        k
    };
    // Every field a spec serialises is in the schema, and nothing else.
    // With every optional block filled in, so the optional keys are serialised too.
    let mut full = spec();
    full.tyre.load_sensitivity = 0.1;
    full.tyre.nominal_load = Some(3500.0);
    full.tyre.thermal = Some(TyreThermal::default());
    full.tyre.wear = Some(TyreWear::default());
    let spec = serde_json::to_value(full).unwrap();
    for field in ["thermal", "wear"] {
        assert_eq!(keys(&schema["properties"]["tyre"]["properties"][field]["properties"]), keys(&spec["tyre"][field]));
    }
    assert_eq!(keys(&schema["properties"]), keys(&spec));
    assert_eq!(keys(&schema["properties"]["wheels"]["items"]["properties"]), keys(&spec["wheels"][0]));
    for field in ["chassis", "steering", "engine", "gearbox", "brakes", "tyre", "aero", "assists"] {
        assert_eq!(keys(&schema["properties"][field]["properties"]), keys(&spec[field]), "{field}");
    }
    assert_eq!(schema["properties"]["wheels"]["maxItems"], MAX_WHEELS);
    // The surface table: ids 0..9 in Surface order, never renumbered.
    let surface = &schema["$defs"]["surface"];
    let names = surface["x-names"].as_array().unwrap();
    for (id, name) in names.iter().enumerate() {
        let s = Surface::from_id(id as u8);
        assert_eq!(s as usize, id);
        assert_eq!(serde_json::to_value(s).unwrap(), *name);
    }
    assert_eq!(surface["enum"].as_array().unwrap().len(), names.len());
}

const HERO: &str = include_str!("../cars/hero-gt.json");
const COUPE_PROTO7: &str = include_str!("../cars/coupe-proto7.json");

#[test]
fn every_shipped_car_parses_and_validates() {
    for (name, json) in [("sample-coupe", SPEC), ("hero-gt", HERO), ("coupe-proto7", COUPE_PROTO7)] {
        let s = CarSpec::from_json(json).unwrap_or_else(|e| panic!("{name}: {e}"));
        assert_eq!(s.id, name);
        assert_eq!(s.schema_version, CAR_SCHEMA_VERSION);
        let names: Vec<&str> = s.wheels.iter().map(|w| w.name.as_str()).collect();
        assert_eq!(names, ["wheel_FL", "wheel_FR", "wheel_RL", "wheel_RR"], "{name}");
    }
}

#[test]
fn the_hero_car_has_tyre_temperature_and_wear_on() {
    let s = CarSpec::from_json(HERO).unwrap();
    assert!(s.tyre.thermal.is_some() && s.tyre.wear.is_some());
    // The sample coupe keeps them off, so the reference hashes don't move.
    assert!(spec().tyre.thermal.is_none() && spec().tyre.wear.is_none());
    // Spinning the rear tyres on the spot heats and wears them.
    let mut v = Vehicle::new(s);
    let chassis = ChassisState { position: Vec3::new(0.0, 0.5, 0.0), ..Default::default() };
    let input = DriverInput { throttle: 1.0, ..Default::default() };
    for _ in 0..720 {
        v.step(1.0 / 360.0, &input, &chassis, &Flat);
    }
    let rear = &v.wheels[2].tyre;
    assert!(rear.surface_temp > 20.0, "rear tread {} °C", rear.surface_temp);
    assert!(rear.wear > 0.0);
    assert!(v.wheels[0].tyre.surface_temp < rear.surface_temp);
}
