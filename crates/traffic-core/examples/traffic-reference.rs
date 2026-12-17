//! Prints the traffic reference scenario's hash (the CI determinism matrix compares it with
//! the WebAssembly build's).

fn main() {
    println!("{}", traffic_core::scenario::reference_hash());
}
