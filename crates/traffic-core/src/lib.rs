//! Meridian Drive traffic: the lane graph built from the road graph (lanes.rs), car-following
//! with the Intelligent Driver Model (idm.rs), yielding at junctions, seeded spawning around
//! the player and reacting to it (traffic.rs).
//!
//! It is the one implementation of traffic: the game runs it in WebAssembly (crates/physics-wasm,
//! the same module as the physics) and an engine can link it natively. The same seed and inputs
//! give the same traffic, bit for bit, on every platform, so race traffic replays with a ghost.

pub mod bystander;
pub mod contact;
pub mod evasion;
pub mod idm;
pub mod lanes;
pub mod perception;
pub mod rng;
pub mod scenario;
pub mod traffic;

pub use lanes::{Lane, LaneGraph, LaneKind, LanePoint, RoadEdge};
pub use traffic::{KeepClear, Obstacle, Traffic, TrafficCar, TrafficOptions};
