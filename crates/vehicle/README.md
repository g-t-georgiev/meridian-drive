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

## Standing still

A tyre's force comes from slip, so at rest it is zero, and so are engine braking and rolling resistance. Without help a car rolls off down any slope, however slight. **Auto-hold** (`Vehicle::update_hold`) stops that on cars with an automatic gearbox: below 0.5 m/s with neither the throttle nor the brake pressed, the brakes come on over 0.4 s, and each held tyre also grips the spot it stands on (`HOLD_STIFFNESS`), up to its normal grip. Either pedal releases it at once, and so does something pushing the car past 1 m/s. A car coasting faster than 0.5 m/s rolls on as before. `physics-core` tests it on flat ground and on slopes up to 10 %.

## Differentials

`differential.rs` splits the gearbox's output torque over the driven wheels. The car spec's optional `differentials` block sets `front`, `rear` and `centre` (for cars driving both axles), each with a `type`:

| Type             | Behaviour                                                                                                                                                                   | Settings                                    |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `open` (default) | Equal torque to both sides, any speed difference. A wheel on ice spins and the other gets no more than it.                                                                  |                                             |
| `lsd`            | Clutch limited slip: a coupling torque from the faster to the slower side up to `preload + ramp × input`.                                                                   | `preload` (N·m), `power_ramp`, `coast_ramp` |
| `torsen`         | The slower side carries at most `bias_ratio` × the faster side's torque, limited by the faster wheel's tyre reaction (so a lifted or iced wheel leaves little to multiply). | `bias_ratio` ≥ 1                            |
| `locked`         | Coupled until both sides turn at the same speed.                                                                                                                            |                                             |

`front_share` (0..1) sets the centre's split to the front axle. If it's missing, torque is split by driven-wheel count. Each coupling is capped at the torque that would equalise both sides' speeds within one substep, which keeps even a locked differential stable in the explicit integration. Wheel telemetry has `drive_torque` and `long_force`. With all differentials open and no `front_share`, the per-wheel torque is computed exactly as before differentials existed, so the reference hashes didn't change.

`physics-core/tests/differential.rs` covers:

- one rear wheel on ice: torque to the wheel with grip, and the speed reached;
- turn-in off and on the throttle for each rear differential;
- an AWD car's 40/60 centre split.

## Tyres: load sensitivity, temperature and wear

`tyre.rs` adds three optional effects in the car spec's `tyre` block. All are off if missing, so existing car files behave exactly as before and the reference hashes are unchanged.

- **`load_sensitivity`** (k, 0..1) with **`nominal_load`** (N; defaults to the car's weight shared by its wheels): μ(Fz) = μ·(1 − k·(Fz − Fz₀)/Fz₀), floored at 40 % of μ. A tyre's peak force still rises with load, but less than linearly, so weight transfer costs an axle grip overall.
- **`thermal`**: two nodes per tyre.
  - The tread heats from the contact patch's sliding power (`friction_heat` share), conducts to the core, and cools to the air more with speed.
  - The core heats from rolling (`rolling_heat` × load × speed).
  - Grip follows a blend of tread and core (`surface_weight`). It's full inside `optimal ± window` and falls off quadratically outside it (`falloff`, at most `max_loss`), for cold and overheated tyres alike. Tyres start at `ambient`.
- **`wear`**: the tread wears with the sliding energy (`rate` per MJ), and grip falls linearly to `1 − grip_loss` when worn out.

`WheelState::tyre` holds the temperatures and wear. `Vehicle::reset` keeps them (same tyres) and `Vehicle::fit_new_tyres` replaces them.

`physics-core/tests/tyres.rs` covers:

- a load sweep;
- the temperature window;
- 12 laps of a 14 m/s skidpad from 20 °C: tread and core warm every lap, thermal grip climbs from under 0.92 to over 0.98, lap times drop by over 8 %, and wear grows steadily;
- braking distance from 90 km/h with ABS: new 29.9 m, half worn 34.3 m, worn out 39.8 m.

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
