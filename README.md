# Meridian Drive

An open-world racing game for browser, desktop and mobile: one continuous world built from
real map data, with city streets, open roads, circuits, off-road and rally.

- **Engine:** custom TypeScript engine with an ECS core and services as classes
- **Rendering:** custom WebGPU renderer (frame graph, clustered lighting, PBR car paint)
- **Physics:** Rust compiled to WebAssembly: Rapier for collisions plus our own vehicle and tyre model, deterministic so the server runs the same simulation
- **World:** imported from OpenStreetMap and public elevation data, streamed in 256 m tiles, finished in a built-in level editor (OpenDRIVE import planned)
- **Assets:** glTF from Blender, cooked to meshopt + KTX2
- **Multiplayer:** authoritative Node server over WebSocket, WebRTC for low-latency extras
- **Platforms:** PWA first, then Electron (desktop) and Capacitor (app stores)

Status: pre-alpha. The first region is Los Angeles.

What's built so far, phase by phase, and how to test it: the [developer test guide](docs/dev-guide/README.md). Play-test preview: <https://g-t-georgiev.github.io/meridian-drive/>.

## Repository layout

| Path                    | What it is                                                                                                                                                                                                                                               |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/ecs`          | ECS core: typed-array components, queries, services, fixed-step scheduler                                                                                                                                                                                |
| `packages/physics`      | Loader for the physics WASM module (game client and server)                                                                                                                                                                                              |
| `crates/`               | Rust: `vehicle` model, `physics-core` (Rapier world), `physics-wasm` bindings, see [crates/README.md](crates/README.md)                                                                                                                                  |
| `packages/render`       | Custom WebGPU renderer: glTF loader, PBR with clearcoat paint, sky, the generated hero car ([docs/hero-car.md](docs/hero-car.md))                                                                                                                        |
| `apps/sandbox`          | Renderer sandbox page (`bun run --filter @meridian/sandbox dev`) and its headless smoke test                                                                                                                                                             |
| `packages/audio`        | Sound banks as data: schema (Zod + JSON Schema), signals and bindings, synth graphs, sfxr and WAV import ([docs/audio.md](docs/audio.md))                                                                                                                |
| `packages/perf`         | Performance overlay and per-device-tier budgets ([docs/perf-budgets.md](docs/perf-budgets.md))                                                                                                                                                           |
| `packages/car-check`    | Checks a modelled car (.glb) against the car asset contract and its spec (`bun run car-check`), and writes a spec's Blender template (`bun run car-template`); the Blender add-on is in `tools/blender` ([docs/car-asset-kit.md](docs/car-asset-kit.md)) |
| `packages/world-import` | OpenStreetMap + elevation importer: world tiles, road graph, Unreal export                                                                                                                                                                               |
| `packages/world-render` | The world's meshes from tiles (shared by game and editor), far-LOD overview meshes, level-of-detail selection                                                                                                                                            |
| `packages/traffic`      | Ambient traffic: lane graph, car-following, yielding at junctions, seeded spawning ([docs/traffic.md](docs/traffic.md))                                                                                                                                  |
| `apps/game`             | The game client: ECS world, WASM physics at 120 Hz, streamed terrain, races with ghosts ([docs/race.md](docs/race.md)), traffic                                                                                                                          |
| `apps/editor`           | World editor in 3D: whole map down to street level, hybrid-map edits ([docs/editor.md](docs/editor.md))                                                                                                                                                  |
| `packages/`             | Engine and tool packages (TypeScript); the Rust crates live in `crates/`                                                                                                                                                                                 |
| `apps/`                 | Game client, level editor, server (to come)                                                                                                                                                                                                              |

## Tools

Each tool is its own app; the pieces they share (render, audio, the world format, a UI kit to come) live in `packages/`.

| Tool              | App                 | Status                                                                                                                                                                                                                   |
| ----------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Level editor      | `apps/editor`       | The world in 3D: roads, heights and earthworks, buildings, land cover ([docs/editor.md](docs/editor.md))                                                                                                                 |
| Car viewer        | `apps/car-viewer`   | A car's levels of detail, wheels, paint and lighting, with the asset checker's report; drop a modelled car's .glb files in (`bun run --filter @meridian/car-viewer dev`, [docs/car-asset-kit.md](docs/car-asset-kit.md)) |
| Sound editor      | `apps/sound-editor` | Planned: sound banks, synth graphs, live audition ([docs/audio.md](docs/audio.md))                                                                                                                                       |
| Animation sandbox | `apps/anim-sandbox` | Future                                                                                                                                                                                                                   |

## Development

Requires Node 22.18+ and Bun 1.4. The physics crates need Rust (stable), the
`wasm32-unknown-unknown` target and `wasm-bindgen-cli` 0.2.130.

```
bun install            # also installs the git hooks (vp config)
vp check               # format (Oxfmt), lint and type check (Oxlint)
vp test                # unit tests (Vitest)
bun run typecheck      # tsc per package
vp fmt                 # format the repo
```

Physics (Rust and WASM) and the renderer smoke test:

```
cargo test
cargo run --release -p physics-core --example physics-reference > target/native-reference.txt
bun run --filter @meridian/physics build:wasm
bun run --filter @meridian/physics test:wasm
bun run --filter @meridian/sandbox build
bun run --filter @meridian/sandbox smoke
```

The pre-commit hook runs `vp staged` (`vp check --fix` on staged files); the commit-msg hook
rejects subjects that are not Conventional Commits.

## Contributing

Feature branches (`type/short-desc`, e.g. `feat/world-import`) open pull requests into `dev`
(squash merge); `dev` is released to `main` with a merge commit. Commits and PR titles follow
Conventional Commits; reviews use Conventional Comments. Rules for coding agents, and the skills they use,
are in [AGENTS.md](AGENTS.md).

Every feature PR updates the [developer test guide](docs/dev-guide/README.md):

- new URL options, keys and settings go in its reference;
- what to test, and the expected result, go on the phase's page.

## Licence and data

Code: MIT, see [LICENSE](LICENSE). Map data © OpenStreetMap contributors, available under the
Open Database License (ODbL). Elevation: AWS Terrain Tiles (USGS 3DEP, SRTM and others).
Every dataset and asset, with its licence and required credit, is listed in
[DATA_SOURCES.md](DATA_SOURCES.md). Performance targets per device tier are in
[docs/perf-budgets.md](docs/perf-budgets.md).
