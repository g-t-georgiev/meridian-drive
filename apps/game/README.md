# @meridian/game

The game client: one ECS world (`@meridian/ecs`), the Rust physics in WASM (`@meridian/physics`) at a fixed 120 Hz, terrain streamed around the car into both physics and the renderer, a chase camera and the WebGPU renderer (`@meridian/render`).

```sh
bun run --filter @meridian/world-import area hollywood   # once: import the slice's world into data/world
bun run --filter @meridian/physics build:wasm            # once, and after Rust changes
bun run --filter @meridian/game dev                      # http://localhost:5190
```

- `?world=<area>` loads `/world/<area>/`. The dev and preview servers serve it from the git-ignored `data/world/<area>`. The default is `hollywood`.
- `?world=test` uses a generated world (rolling hills with a straight road), so nothing needs importing. The CI smoke test uses it.
- `?offscreen` renders into an offscreen texture (headless browsers can't present WebGPU canvases).

Controls: W A S D or the arrow keys, Space for the handbrake. Hold brake when stopped to reverse. E / Q shift up / down on a manual gearbox. A standard gamepad works too: triggers for throttle and brake, the left stick to steer, A for the handbrake, RB / LB to shift.

## How it fits together

| Piece               | Where                                   | Runs                                                                                                                                                   |
| ------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `PlayerInputSystem` | `src/systems.ts`                        | Fixed tick, Input phase: samples `DriverControls` (keyboard ramps, gamepad pass-through) into the player car's `DriverInput`.                          |
| `PhysicsSystem`     | `src/systems.ts`                        | Fixed tick, Simulation phase: steps the WASM physics, then copies each car's pose (keeping the previous one) and `car_state`.                          |
| `TerrainSystem`     | `src/systems.ts`, `src/terrain.ts`      | Every 15 ticks: plans tiles around the cars (full within 1 tile, coarse out to 3), fetches them and loads each into physics and the renderer together. |
| `CarRenderSystem`   | `src/systems.ts`                        | Each frame: draws the car between the last two ticks (interpolated) and turns, steers and compresses its wheels.                                       |
| `ChaseCameraSystem` | `src/systems.ts`, `src/chase-camera.ts` | Each frame: follows the car with a heading lag and speed pull-back, kept above the ground.                                                             |
| World sources       | `src/world-source.ts`                   | `HttpWorld` (importer files) or `SyntheticWorld` (generated). The spawn is the middle of the main road nearest the origin.                             |

The terrain is drawn with the same triangles as the physics heightfield, so the wheels sit on what you see. Until roads get their own colliders, the ground is asphalt everywhere.

`bun run --filter @meridian/game smoke` builds the game and drives it in headless Chromium for 4 seconds of simulation. It uses SwiftShader as on CI; `SMOKE_GPU=1` uses the machine's GPU instead.
