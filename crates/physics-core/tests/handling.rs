//! Handling regression: runs the reference scenarios (`physics_core::handling`) and checks
//! every metric and curve against `handling-reference.json`, within the tolerances stored
//! there. A change to the vehicle model that moves how the car drives fails here with the
//! numbers that moved.
//!
//! When a change is meant to move them, regenerate the values (tolerances are kept) and
//! explain the change in the pull request:
//!
//! ```sh
//! UPDATE_HANDLING_REFERENCE=1 cargo test --release -p physics-core --test handling
//! vp check --fix   # the repo's JSON formatting
//! ```
use physics_core::handling::{self, ScenarioResult};
use serde_json::{Map, Value, json};

const REFERENCE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/handling-reference.json");

fn tol(old: Option<&Value>, value: f32) -> f64 {
    old.and_then(|o| o["tol"].as_f64()).unwrap_or_else(|| (0.03 * value.abs() as f64).max(0.01))
}

fn round(x: f32) -> f64 {
    (x as f64 * 1e4).round() / 1e4
}

fn update(results: &[ScenarioResult], old: &Value) {
    let mut scenarios = Map::new();
    for r in results {
        let prev = &old["scenarios"][r.name];
        let mut metrics = Map::new();
        for (k, v) in &r.metrics {
            metrics.insert(k.to_string(), json!({ "value": round(*v), "tol": tol(prev["metrics"].get(*k), *v) }));
        }
        let curve_tol = prev["curve_tol"].as_f64().unwrap_or(0.05);
        scenarios.insert(
            r.name.to_string(),
            json!({
                "metrics": metrics,
                "curve_of": r.curve_of,
                "curve_step_s": 0.1,
                "curve_tol": curve_tol,
                "curve": r.curve.iter().map(|c| round(*c)).collect::<Vec<_>>(),
            }),
        );
    }
    let out = json!({
        "about": "Reference handling results for the sample car (crates/physics-core/src/handling.rs). \
                  Regenerate with UPDATE_HANDLING_REFERENCE=1 cargo test --release -p physics-core --test handling; \
                  tolerances are kept and edited by hand.",
        "scenarios": scenarios,
    });
    std::fs::write(REFERENCE, serde_json::to_string_pretty(&out).unwrap() + "\n").unwrap();
}

#[test]
fn handling_matches_the_reference() {
    let results = handling::run_all();
    let old: Value =
        std::fs::read_to_string(REFERENCE).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or(Value::Null);
    if std::env::var_os("UPDATE_HANDLING_REFERENCE").is_some() {
        update(&results, &old);
        return;
    }
    assert!(!old.is_null(), "no {REFERENCE}: run with UPDATE_HANDLING_REFERENCE=1 to create it");
    let mut failures = Vec::new();
    for r in &results {
        let refr = &old["scenarios"][r.name];
        assert!(!refr.is_null(), "{} is not in the reference: regenerate it", r.name);
        for (k, v) in &r.metrics {
            let m = &refr["metrics"][*k];
            let (want, tol) = (m["value"].as_f64().unwrap(), m["tol"].as_f64().unwrap());
            let line = format!("{}.{k}: {v:.4} (reference {want:.4} ± {tol})", r.name);
            eprintln!("{line}");
            if (*v as f64 - want).abs() > tol {
                failures.push(line);
            }
        }
        // Curves: the shape of the response, sample by sample. A stop that ends a sample or
        // two earlier or later only changes the length.
        let want: Vec<f64> = refr["curve"].as_array().unwrap().iter().map(|x| x.as_f64().unwrap()).collect();
        let tol = refr["curve_tol"].as_f64().unwrap();
        if r.curve.len().abs_diff(want.len()) > 2 {
            failures.push(format!("{}: curve has {} samples, reference {}", r.name, r.curve.len(), want.len()));
        }
        if let Some((i, (got, w))) = r
            .curve
            .iter()
            .zip(&want)
            .enumerate()
            .map(|(i, (g, w))| (i, (*g as f64, *w)))
            .max_by(|a, b| (a.1.0 - a.1.1).abs().total_cmp(&(b.1.0 - b.1.1).abs()))
            && (got - w).abs() > tol
        {
            failures.push(format!(
                "{}: {} at {:.1} s is {got:.4}, reference {w:.4} ± {tol}",
                r.name,
                r.curve_of,
                i as f64 * 0.1
            ));
        }
    }
    assert!(failures.is_empty(), "handling moved:\n  {}", failures.join("\n  "));
}

#[test]
fn scenarios_are_deterministic() {
    let a = handling::run_all();
    let b = handling::run_all();
    assert_eq!(handling::handling_hash(&a), handling::handling_hash(&b));
}

/// Sanity bounds that hold for any plausible road car, so a reference regenerated from a
/// broken model can't pass unnoticed.
#[test]
fn results_are_physically_plausible() {
    let r = handling::run_all();
    let m = |name: &str, key: &str| {
        r.iter().find(|s| s.name == name).unwrap().metrics.iter().find(|x| x.0 == key).unwrap().1
    };
    assert!((0.8..1.3).contains(&m("skidpad", "lateral_g")));
    assert!(m("step_steer", "overshoot") < 0.25 && m("step_steer", "rise_time_s") < 0.6);
    let (dry, wet, gravel) =
        (m("braking_dry", "distance_m"), m("braking_wet", "distance_m"), m("braking_gravel", "distance_m"));
    assert!((30.0..45.0).contains(&dry) && dry < wet && wet < gravel, "{dry} {wet} {gravel}");
    assert!(m("jump", "airtime_s") > 0.3 && m("jump", "peak_compression") <= 1.0 && m("jump", "settle_s") < 2.0);
}
