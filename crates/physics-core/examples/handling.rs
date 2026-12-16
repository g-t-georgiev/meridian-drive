//! Runs the reference handling scenarios. Prints their combined hash on stdout (CI compares
//! it with the WASM build's) and each scenario's metrics on stderr.
fn main() {
    let results = physics_core::handling::run_all();
    for r in &results {
        let m: Vec<String> = r.metrics.iter().map(|(k, v)| format!("{k} {v:.4}")).collect();
        eprintln!("{:<15} {}", r.name, m.join(", "));
    }
    println!("{:016x}", physics_core::handling::handling_hash(&results));
}
