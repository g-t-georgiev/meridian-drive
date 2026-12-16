//! Prints the reference scenario's state hash. CI compares it with the WASM build's.
fn main() {
    let (hash, state) = physics_core::reference_scenario();
    eprintln!("final position {:?}, speed {:.2} m/s", state.position, state.linvel.length());
    println!("{hash:016x}");
}
