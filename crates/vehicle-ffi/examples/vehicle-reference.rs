//! Prints the forces-only reference scenario's hash (CI compares it with tests/smoke.c's).
fn main() {
    let (hash, s) = meridian_vehicle::reference::native_reference();
    eprintln!("final position {:?}, speed {:.2} m/s", s.position, s.linvel.length());
    println!("{hash:016x}");
}
