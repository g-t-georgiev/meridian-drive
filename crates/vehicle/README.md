# vehicle

The car model: driver input, car spec JSON, suspension, Pacejka tyres, drivetrain, gearbox, aero, surfaces and weather. It knows nothing about the physics engine. See [../README.md](../README.md) for how the crates fit together.

## Car files

`cars/*.json`, validated by `CarSpec::from_json`. Their JSON Schema is [`cars/car.schema.json`](cars/car.schema.json), and a test keeps it in step with `spec.rs`. A car has 1 to 8 wheels (`MAX_WHEELS`).

## Driver assists

`assists.rs` sits between `DriverInput` and the tyre model. Each substep it reads the previous substep's wheel slip, yaw rate and speed, and returns a throttle cut, a per-wheel scale on the brake pedal's torque and extra per-wheel brake torque. Levels are `off`, `low` and `high`, set by the car spec's `assists` block (all off if missing) and changeable at runtime (`Vehicle::assists.levels`, `mv_vehicle_set_assists`).

- **ABS** holds each braked wheel near a target slip (low 18 %, high 12 %) by releasing and reapplying that wheel's pedal torque. Off below 2 m/s, so the car can stop. The handbrake is never modulated.
- **TCS** cuts the throttle while a driven wheel spins past a target slip (low 25 %, high 12 %), and restores it gradually.
- **ESC** compares the yaw rate with a reference: the kinematic rate for the steering angle and speed, with a mild understeer gradient, capped at what the tyres' grip allows. Past a deadband it brakes one wheel: the outer front when oversteering, the inner rear when understeering. When oversteering it also halves the throttle. Active above 5 m/s.

With all assists off, results are bit-identical to the model without them; the reference hashes didn't change. `physics-core/tests/assists.rs` checks each assist on the full simulation:

- ABS: no wheel lock, and at least 15 % shorter stops from 100 km/h.
- TCS: less wheelspin and a quicker 0–50 km/h.
- ESC: less yaw-rate overshoot and body slip in a 90 km/h step steer.

## Surface ids (stable)

Colliders, world files, the C ABI (`MV_SURFACE_*` in `vehicle-ffi`) and the Unreal plugin all refer to ground surfaces by these ids. **The table is a public contract: never renumber or reuse a value; only append new ones.** Unknown ids read as asphalt.

| Id  | Surface  | Grip | Rolling resistance | Wet grip loss | Slip stiffness |
| --- | -------- | ---- | ------------------ | ------------- | -------------- |
| 0   | asphalt  | 1.00 | 0.012              | 0.30          | 1.00           |
| 1   | concrete | 0.95 | 0.012              | 0.30          | 1.00           |
| 2   | cobbles  | 0.80 | 0.020              | 0.40          | 0.90           |
| 3   | gravel   | 0.65 | 0.030              | 0.10          | 0.55           |
| 4   | dirt     | 0.60 | 0.035              | 0.35          | 0.55           |
| 5   | grass    | 0.50 | 0.050              | 0.35          | 0.50           |
| 6   | sand     | 0.45 | 0.120              | 0.00          | 0.45           |
| 7   | snow     | 0.35 | 0.040              | 0.00          | 0.50           |
| 8   | ice      | 0.12 | 0.010              | 0.00          | 0.80           |
| 9   | kerb     | 0.85 | 0.015              | 0.45          | 1.00           |

The grip and other parameters may be retuned; the ids may not.

## Determinism

This crate is deterministic: the same inputs give the same bits on native and WASM, which the web client and the authoritative server rely on. That holds only when it is driven by `physics-core` (Rapier). Runs in Unreal go through the FFI's forces-only mode with Chaos integrating the body, and are **not** expected to match the server bit for bit, or even closely over long runs. No replay, ghost, leaderboard validation or anti-cheat format may assume cross-engine equality. Use the server's simulation as the reference.
