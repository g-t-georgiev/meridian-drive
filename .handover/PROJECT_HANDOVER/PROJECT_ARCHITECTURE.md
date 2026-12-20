# Project architecture

Three repositories. Meridian Drive is the core and is described in most detail; the other two follow. Sources in brackets.

## Components

### meridian-drive (core) [meridian-drive `README.md`, `crates/README.md`, `docs/dev-guide/README.md`]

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

### metro-rush-99 (reference) [metro-rush-99 `AGENTS.md`]

- `src/engine` vanilla WebGL2 renderer, physics, audio, particles, input; `src/ecs` data-only ECS with phased fixed systems; `packages/sim` (`@metro/sim`) headless simulation (city bake, missions, vehicles, AI); `src/game` client (`GameWorld`, `GameHost`, event bus); `src/ui`, `src/hooks` React HUD via game events; `src/editor` level editor at `/editor/` (2D plan + 3D preview + OSM import); `src/pwa` install/offline; `packages/shared`, `packages/content` (zod formats), `packages/storage`; `apps/server` Express + WebSocket hub, server-run races, optional server authority, leaderboards/ghosts, level packs; `content/` JSON catalog, levels (Midtown LA, Chicago Loop, hidden Midtown Classic), themes, sounds, stations; `scripts/` dev:mp, tunnel, OSM import.

### metro-rush-ue (Unreal track) [metro-rush-ue `README.md`, `Plugins/MeridianVehicle`]

- `Plugins/MeridianVehicle/Source/MeridianVehicleCore`: engine-free C++17 core in the Unreal frame (centre-of-mass re-centring) over the vendored `ThirdParty/MeridianVehicleLib/include/meridian_vehicle.h`, version pinned in `VERSION` to `vehicle-ffi-v1.0.0`. `Tests/Core` CMake tests. No `.uproject` yet (added with the first vertical-slice step).

## Data flow

Meridian Drive [meridian-drive `docs/dev-guide/README.md` ecosystem diagram; `crates/README.md`]:

1. OpenStreetMap extract (fetched on Georgi's PC; Overpass is not reachable from the cloud) + AWS Terrarium elevation → `world-import` → 256 m tiles (65×65 heights, road meshes, earthworks), road graph with stable ids, overview pyramid. Hybrid-map edits from `content/worlds/<name>/edits.json` are applied on top, never into the OSM base.
2. The built Hollywood world is published as a GitHub release asset (`world-hollywood-v3`), used by CI and the Pages preview; locally it is built into the git-ignored `data/`.
3. `apps/game` and `apps/editor` load tiles through `world-render`; the editor writes edits and courses back into `content/`.
4. Physics and traffic run as WASM from the Rust crates at 120 Hz. Players, AI, traffic, network peers and replays all produce `DriverInput` (6-byte quantised), so ghosts replay bit-exactly; native and WASM hashes must match in CI.
5. Cars: Blender add-on or the car-showcase generator → `.glb` LOD set + spec JSON → `car-check` / `car-ktx2` → `content/cars/<id>` → game and car viewer.
6. Unreal: `crates/vehicle-ffi` (C ABI, forces-only: the host owns the rigid body, queries wheel rays, sets contacts, steps) and `crates/coords` → metro-rush-ue plugin. The importer's `--ue` export gives Unreal heightmaps, roads and buildings (cm, X south, Y west, Z up). Shared formats live in meridian-drive; metro-rush-ue only takes generated output [memory: web-racer-2026-12.md, aaa-direction-2026-12.md].

Metro Rush 99: level JSON → `cityBake` (no GPU) → `CitySim` + visuals; `Simulation` stepped from inputs; React reads only via `GameHost.events` hooks; server relays car states, runs races and optional authority over WebSocket; WebRTC optional and display-only [metro-rush-99 `AGENTS.md`].

## Build, test and deploy

Meridian Drive [meridian-drive `README.md`, `.github/workflows/*.yml`]:

- Requirements: Node 22.18+, Bun 1.4.5, Rust stable, `wasm32-unknown-unknown`, `wasm-bindgen-cli` 0.2.130.
- `bun install` (installs git hooks), `vp check` (format, lint, types), `vp test` (Vitest), `bun run typecheck`, `cargo test`, `bun run --filter @meridian/physics build:wasm` / `test:wasm`, `bun run --filter @meridian/sandbox smoke`, `bun run car-check`, `bun run car-template`, `bun run car-ktx2`.
- CI `ci.yml` on PRs and pushes to `dev`/`main`: "Typecheck and test" (15 min cap), "Rust and WASM" with the determinism matrix (20 min), "Render smoke test" headless Chromium on a software GPU with draw-call and download budgets (25 min cap, ~16-17 min used). `pr-title.yml` checks Conventional Commits titles. `pages.yml` builds the game on every push to `dev` and deploys GitHub Pages (<https://g-t-georgiev.github.io/meridian-drive/>). `sync-dev.yml` fast-forwards `dev` to `main` after a release (deploy key). Merge-commit runs on `dev`/`main` are never cancelled (#60).
- Releases: `dev`→`main` PR with a merge commit, then an annotated tag `vX.Y.Z` and a GitHub release; world data as `world-hollywood-vN` releases [memory: web-racer-2026-12.md].

Metro Rush 99: `bun install`, `bun run test`, `npm run lint` (tsc), `npm run build`, `bun run dev:mp`, `bun run tunnel`, `bun run content:build`, `docker build`. CI `ci.yml` (type check, test, build, image job), `pages.yml` per-branch previews (<https://g-t-georgiev.github.io/metro-rush-99/>), `sync-dev.yml`. No server host deployed [metro-rush-99 `AGENTS.md`, `.github/workflows/`; memory: server-hosting.md].

metro-rush-ue: CI `vehicle-core.yml` builds the Meridian library at the pinned tag, checks the vendored header matches, builds and runs the core tests on Linux and Windows; `sync-dev.yml` [metro-rush-ue `.github/workflows/`].

## Conventions

- Branches: `main` = releases, `dev` = integration and default branch, feature branches `type/short-desc` off `dev`, PRs into `dev` (squash), `dev`→`main` with a merge commit by or on the word of Georgi; `sync-dev.yml` fast-forwards `dev` after a release; never merge `main` into `dev`, never force-push or rewrite `main`/`dev` [meridian-drive `README.md`; memory: MEMORY.md, branching-ci-previews.md].
- Commits, PR titles and descriptions: Conventional Commits (enforced by hook and CI in meridian-drive); review comments: Conventional Comments [meridian-drive `README.md`; memory: MEMORY.md Dec 5].
- Code style: Oxfmt + Oxlint via `vp check`, `cargo fmt`/`clippy` (latest stable) [meridian-drive `README.md`; memory: web-racer-2026-12.md]. Metro Rush 99: strict TypeScript, no unused locals/params [metro-rush-99 `AGENTS.md`].
- Every Meridian feature PR updates `docs/dev-guide/` (options reference and the phase page) [meridian-drive `README.md`].
- One PR per step, merged when green before the next; threads may merge their own feature PRs when CI is green; releases need Georgi's word; complex AI built in layers with tests and a sandbox scene each [memory: web-racer-2026-12.md, MEMORY.md Dec 17].
- After merges, sync Georgi's local clones fast-forward-only (Remote Control in the clone); pushes from his PC need his own OK [memory: georgi-local-machine.md, meridian-dec18.md].
- Data: attribution for OSM (ODbL) kept on everything built from it; every asset listed in `DATA_SOURCES.md` with its licence [meridian-drive `README.md`].
