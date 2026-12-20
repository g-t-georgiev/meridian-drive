# meridian-drive: architecture

Part of the project handover; project-wide files are one level up in [PROJECT_HANDOVER](../../START_HERE.md). Sources in brackets.

## Components

| Component      | Where                                                                                     | What it does                                                                                                                                                                                                |
| -------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ECS core       | `packages/ecs`                                                                            | Typed-array components, queries, services as classes, fixed-step scheduler                                                                                                                                  |
| Renderer       | `packages/render`                                                                         | Custom WebGPU renderer: frame graph, HDR + tonemap, glTF loader, PBR with clearcoat/flake paint, CSM shadows, clustered lights, IBL + reflection probes, GPU culling, TAA, AO/contact shadows, bloom, KTX2  |
| World render   | `packages/world-render`                                                                   | Meshes from world tiles (shared by game and editor), overview meshes, LOD selection                                                                                                                         |
| World import   | `packages/world-import`                                                                   | OSM + elevation into 256 m tiles, road graph with stable ids, hybrid-map edits, overview pyramid, Unreal export (`--ue`)                                                                                    |
| Physics loader | `packages/physics`                                                                        | Loads the physics WASM for game (and server later)                                                                                                                                                          |
| Traffic        | `packages/traffic`                                                                        | Lane graph, IDM car-following, yielding, seeded spawning (logic in Rust `traffic-core`)                                                                                                                     |
| Audio          | `packages/audio`                                                                          | Sound banks as data (Zod + JSON Schema), signals/bindings, synth graphs, sfxr and WAV import                                                                                                                |
| Perf           | `packages/perf`                                                                           | `?perf` overlay and per-tier budgets                                                                                                                                                                        |
| Car check      | `packages/car-check`                                                                      | `.glb` checker against the car asset contract, Blender template writer, KTX2 tool                                                                                                                           |
| Rust crates    | `crates/vehicle`, `physics-core`, `physics-wasm`, `traffic-core`, `vehicle-ffi`, `coords` | Car model (tyres, suspension, drivetrain, assists, diffs), Rapier world at 120 Hz with 3 substeps, WASM bindings, traffic + pedestrian perception model, C ABI for Unreal, Meridian↔Unreal coordinate maths |
| Game           | `apps/game`                                                                               | The player app (Pages preview): free roam, races with ghosts, events with medals, traffic, pedestrians, sound                                                                                               |
| Editor         | `apps/editor`                                                                             | 3D world editor: roads (splines, height profiles, split/junction), earthworks, buildings, land cover, race courses; "Drive here" / "Race here"                                                              |
| Car viewer     | `apps/car-viewer`                                                                         | A car's LODs, wheels, paint, lighting and checker report                                                                                                                                                    |
| Sandbox        | `apps/sandbox`                                                                            | Renderer alone with debug views and the headless smoke test                                                                                                                                                 |
| Blender add-on | `tools/blender`                                                                           | Make LOD collections / Check / Export LODs (untested in Blender)                                                                                                                                            |
| Content        | `content/`                                                                                | `races/`, `events/`, `audio/`, `cars/` (.glb), `worlds/` (map edits); car specs in `crates/vehicle/cars/`                                                                                                   |
| Server         | `apps/server`                                                                             | Planned, not built ("to come")                                                                                                                                                                              |

## Data flow

1. OpenStreetMap extract (fetched on Georgi's PC; Overpass is not reachable from the cloud) + AWS Terrarium elevation → `world-import` → 256 m tiles (65×65 heights, road meshes, earthworks), road graph with stable ids, overview pyramid. Hybrid-map edits from `content/worlds/<name>/edits.json` are applied on top, never into the OSM base [meridian-drive `docs/dev-guide/README.md`, `docs/hybrid-maps.md`].
2. The built Hollywood world is published as a GitHub release asset (`world-hollywood-v3`), used by CI and the Pages preview; locally it is built into the git-ignored `data/` [same].
3. `apps/game` and `apps/editor` load tiles through `world-render`; the editor writes edits and courses back into `content/` [same].
4. Physics and traffic run as WASM from the Rust crates at 120 Hz. Players, AI, traffic, network peers and replays all produce `DriverInput` (6-byte quantised), so ghosts replay bit-exactly; native and WASM hashes must match in CI [meridian-drive `crates/README.md`].
5. Cars: Blender add-on or the car-showcase generator → `.glb` LOD set + spec JSON → `car-check` / `car-ktx2` → `content/cars/<id>` → game and car viewer [meridian-drive `docs/car-asset-kit.md`].
6. Outbound to Unreal: `crates/vehicle-ffi` (C ABI) + `crates/coords`, and the importer's `--ue` export; see [CROSS_THREAD_DEPENDENCIES.md](../../CROSS_THREAD_DEPENDENCIES.md).

## Build, test and deploy

- Requirements: Node 22.18+, Bun 1.4.5, Rust stable, `wasm32-unknown-unknown`, `wasm-bindgen-cli` 0.2.130 [meridian-drive `README.md`].
- `bun install` (installs git hooks), `vp check`, `vp test`, `bun run typecheck`, `cargo test`, `bun run --filter @meridian/physics build:wasm` / `test:wasm`, `bun run --filter @meridian/sandbox smoke`, `bun run car-check`, `bun run car-template`, `bun run car-ktx2` [same].
- CI `.github/workflows/ci.yml` on PRs and pushes to `dev`/`main`: "Typecheck and test" (15 min cap), "Rust and WASM" with the determinism matrix (20 min), "Render smoke test" headless on a software GPU with draw-call and download budgets (25 min cap, ~16-17 min used). `pr-title.yml` checks Conventional Commits titles. `pages.yml` builds the game on every push to `dev` and deploys <https://g-t-georgiev.github.io/meridian-drive/>. `sync-dev.yml` fast-forwards `dev` to `main` after a release (deploy key). Merge runs on `dev`/`main` are never cancelled (#60) [meridian-drive `.github/workflows/`; memory: MEMORY.md].
- Releases: `dev`→`main` PR with a merge commit, annotated tag `vX.Y.Z`, GitHub release; world data as `world-hollywood-vN` releases [memory: web-racer-2026-12.md].

## Conventions

- `dev` is the default and integration branch; feature branches `type/short-desc`; squash into `dev`; merge commit into `main`; Conventional Commits (commit-msg hook + PR-title CI); Conventional Comments in reviews [meridian-drive `README.md`].
- Formatting and lint: Oxfmt + Oxlint through `vp check` (single quotes, width 120); `cargo fmt` and `clippy` on latest stable [meridian-drive `vite.config.ts`; memory: web-racer-2026-12.md].
- Every feature PR updates `docs/dev-guide/` [meridian-drive `README.md`].
- Determinism contract: `libm`, no fast-math, fixed substeps, Rapier `enhanced-determinism`; handling changes regenerate `tests/handling-reference.json` and are explained in the PR [meridian-drive `crates/README.md`].
