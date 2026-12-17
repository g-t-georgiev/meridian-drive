# Rust crates

| Crate          | What it is                                                                                                                                                                                                                                |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vehicle`      | The car model: `DriverInput`, car spec JSON, suspension, Pacejka tyres, drivetrain, automatic/manual gearbox, aero, surfaces and weather. Knows nothing about Rapier.                                                                     |
| `physics-core` | The physics world: Rapier rigid bodies and static colliders plus a `Vehicle` per car. One `step()` = one 120 Hz tick = three 360 Hz substeps.                                                                                             |
| `physics-wasm` | `wasm-bindgen` bindings used by the game and the Node server (`packages/physics` loads them).                                                                                                                                             |
| `vehicle-ffi`  | C ABI (`meridian_vehicle` DLL / .so / static lib) for the Unreal plugin: forces-only mode with two-phase wheel contacts. See [vehicle-ffi/README.md](vehicle-ffi/README.md).                                                              |
| `coords`       | The single source of truth for Meridian ↔ Unreal coordinates (positions, directions, quaternions, angular velocity, torque), with shared test vectors.                                                                                    |
| `traffic-core` | The traffic model: lane graph from the road graph, car-following (IDM), yielding at junctions, seeded spawning around the player. Deterministic everywhere (`libm`); the game runs it in WASM. See [docs/traffic.md](../docs/traffic.md). |

## Contracts

- **One control path.** Players, AI racers, traffic, network peers and replays all produce `DriverInput`. It is quantised to a 6-byte wire form before use, so a replay or a peer reproduces the run exactly.
- **Handling regression.** `physics-core/src/handling.rs` drives the sample car through fixed scenarios: skidpad, step steer, braking from 100 km/h on dry and wet asphalt and on gravel, and a jump.
  - `tests/handling.rs` checks each metric and the 0.1 s response curve against `tests/handling-reference.json`, within the tolerances stored there.
  - A change meant to move them: regenerate with `UPDATE_HANDLING_REFERENCE=1 cargo test --release -p physics-core --test handling` (tolerances are kept), run `vp check --fix`, and explain the change in the PR.
  - CI's determinism matrix checks that native and WASM agree on the physics reference, the handling scenarios and the traffic reference scenario, and that the FFI agrees from Rust and from C. The hashes are shown in the job summary.
- **Terrain as streamed heightfields.** `physics-core/src/terrain.rs` makes each importer tile (256 m, 65 × 65 heights, shared borders) one static Rapier heightfield.
  - `TerrainRings` keeps full resolution within `near` tiles of any car (default 1, the 3 × 3 around it) and a coarse 17 × 17 copy out to `far` (default 3).
  - `Simulation::stream_terrain` loads, switches and unloads tiles from a `TileSource`, in key order so runs stay deterministic. In the browser, `terrain_plan` / `add_terrain_tile` do the same with JS fetching the tiles.
  - Full/full seams share their samples, so they're continuous. At full/coarse seams the only step is the coarse grid's interpolation error, and cars never reach those (they're at least `near` tiles away).
  - `ground_height(x, z)` gives the static ground under a point.
  - Boxes and triangle meshes stay for ramps, bridges and other structures.
- **Engine-agnostic vehicle.** `physics-core` hands the vehicle a `ChassisState` and a `ChassisQuery` (suspension ray casts) and applies the forces it returns. A cheaper far-traffic model can sit behind the same interface later.
- **Car data** lives in JSON (`vehicle/cars/*.json`) with a `schema_version` (`CAR_SCHEMA_VERSION`, now 1; `spec::migrate` steps older files up, newer ones are refused), SI units, car frame Y up, +Z forward, +X left (glTF), origin at the centre of mass. Wheel names match the `wheel_FL`.. nodes of the model. `overrides` holds per-engine extras (for example an `unreal` block) and is ignored here. Two cars ship: `sample-coupe.json` (the reference for every determinism hash; tyre temperature and wear stay off) and `hero-gt.json`, the game's hero car (see [docs/hero-car.md](../docs/hero-car.md)).
- **Determinism.** Rapier's `enhanced-determinism`, `libm` for trig, no fast-math, fixed substeps. CI runs a reference scenario natively and in WASM and requires the same state hash. Unreal (Chaos) runs through `vehicle-ffi` are **not** expected to hash-match the server, so no shared replay or anti-cheat format may assume cross-engine equality (see [vehicle/README.md](vehicle/README.md)).
- **Surface ids** 0–9 are a stable, append-only table (see [vehicle/README.md](vehicle/README.md)).

## Commands

```
cargo test                                   # native tests
cargo run --release -p physics-core --example physics-reference > target/native-reference.txt
cargo run --release -p physics-core --example handling > target/native-handling.txt
cargo run --release -p traffic-core --example traffic-reference > target/native-traffic.txt
bun run --filter @meridian/physics build:wasm   # needs the wasm32 target and wasm-bindgen-cli 0.2.130
bun run --filter @meridian/physics test:wasm
cargo build -p vehicle-ffi --profile ffi     # the C library (target/ffi), header in vehicle-ffi/include
cargo run -p vehicle-ffi --profile ffi --example vehicle-reference   # FFI reference hash (tests/smoke.c prints the same)
```

## Known gaps (next steps)

Placeholder car numbers; no driver assists yet (traction control, ABS, stability), so full throttle spins the rear tyres and full brake locks the wheels; open differential; no tyre temperature or wear (the FFI reports temperature 0); no load sensitivity; terrain is a flat box or a trimesh (heightfield tiles come with the world streamer).
