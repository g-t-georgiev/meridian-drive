# 3. Vehicle realism

**Roadmap phase:** Driving depth, pulled forward before the slice: assists, drivetrain, tyre model and terrain. Released to `main` in #24.
**PRs:** #19–#23. **Date:** 16 December 2026.

| Feature                                              | PR  | How to test                                                                                                                                                | Expected                                                                                                                                 |
| ---------------------------------------------------- | --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| ABS, traction control and stability control          | #19 | In the game, press T for telemetry and 1 / 2 / 3 to step ABS, TCS and ESC: off → low → high. Brake hard, launch, and swing the rear on a wet or dirt road. | Telemetry shows each assist's level and when it acts. With ABS off the wheels lock under hard braking; with TCS off they spin on launch. |
| Open, limited-slip, Torsen and locked differentials  | #20 | `cargo test -p vehicle`. In the game, the car spec sets the differential.                                                                                  | Tests pass. On a tight turn under power an open diff spins the inside wheel; a locked one pushes straight on.                            |
| Tyre load sensitivity, temperature and wear          | #21 | Drive hard for a minute with telemetry on (T).                                                                                                             | Tyre temperatures climb with slip and settle when cruising; wear rises slowly. On for the hero car since #36.                            |
| Terrain as streamed Rapier heightfields              | #22 | Drive off the road onto the hills.                                                                                                                         | The car follows the ground everywhere, with no gaps or bumps at tile edges.                                                              |
| Handling regression scenarios and determinism matrix | #23 | `cargo test --release -p physics-core --test handling`                                                                                                     | Skidpad, step steer, braking (dry, wet, gravel) and a jump within the stored tolerances. Handling hash `8bf66e4b2fbea445` in CI.         |

**Limits:**

- No damage model.
- No wet weather in the world yet: wet grip exists in the model and its tests.
- No steering-wheel support.
