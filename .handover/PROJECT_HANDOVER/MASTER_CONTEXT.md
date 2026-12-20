# Master context

Written 2026-12-20 by the cloud thread "Write full project handover docs" (Claude, project "Metro Rush 99"). Sources are named in brackets after each point. "memory:" means the project's shared memory folder (copied in [PROJECT_MEMORY.md](PROJECT_MEMORY.md)); "thread:" means a project thread (listed in [THREAD_REGISTRY.md](THREAD_REGISTRY.md)).

## What the project is

One owner, Georgi (GitHub `g-t-georgiev`), working with Claude agents on racing games across three repositories that grew out of each other. It started as **Metro Rush 99**, an original browser open-world arcade city racer in the spirit of 1999 city racers (custom WebGL2 + TypeScript), which was refactored and taken through roadmap phases 1 to 6 [repo metro-rush-99 `AGENTS.md`; memory: MEMORY.md]. On Dec 13 Georgi set a new aim: an AAA-class racer (Forza Horizon / Need for Speed / Gran Turismo league), and split the work into two parallel tracks: **metro-rush-ue**, an Unreal Engine 5 version (Windows), and **Meridian Drive**, a cross-platform web-native open-world racer (browser, desktop, mobile) on a custom TypeScript engine, custom WebGPU renderer and Rust/WASM physics, set in real Los Angeles streets imported from OpenStreetMap [memory: aaa-direction-2026-12.md, web-racer-2026-12.md; meridian-drive `README.md`]. It is a personal project Georgi intends to release and promote ("a real game he'll promote") [memory: MEMORY.md, Dec 18 entry]. Meridian Drive is now the core and most active repository; the local agent-handoff tool on Georgi's PC groups the three folders as one project with roles meridian-drive = core, metro-rush-99 = reference/deprecated, metro-rush-ue = unreal [agent-handoff `list_projects`, 2026-12-20].

## Goals

- **Short term (Meridian Drive):** pass the vertical-slice gate: Georgi play-tests the Pages preview, 60 fps on his PC and 30 fps on a phone, handling that feels right, first download under 50 MB; then cut release v0.4.0 on his word [meridian-drive `docs/dev-guide/README.md`; memory: MEMORY.md Dec 19; thread: Plan web-native open-world racing game, 2026-12-19 18:23 UTC].
- **Next after the gate (proposed, not decided):** grow the world and deepen driving before multiplayer; Georgi's call [memory: MEMORY.md Dec 19].
- **Long term (Meridian Drive):** one continuous real-map world (LA first) with city, open-road, circuit, off-road and rally events, missions, single and multiplayer (authoritative server, WebRTC extras), own level editor with OSM import and later ASAM OpenDRIVE import, PWA first then Electron (desktop/Steam) and Capacitor (stores) [meridian-drive `README.md`; memory: web-racer-2026-12.md].
- **Visual target:** Gran Turismo / Need for Speed / Forza Horizon car quality, not blocky arcade [memory: MEMORY.md Dec 18].
- **Unreal track:** an NFS-focused UE5 racer (arcade handling, pursuits, night look, GT-style car presentation), Windows only for now, first map from the Metro Rush Midtown/LA data; car physics from Meridian's shared Rust vehicle core via a C ABI plugin [memory: aaa-direction-2026-12.md; metro-rush-ue `README.md`].
- **Metro Rush 99:** all roadmap phases 1-6 done and released; only the server host is left, which Georgi wants picked last [memory: MEMORY.md Dec 6-7, server-hosting.md].
- **Art:** Georgi plans to model cars himself in Blender once foundations are solid (one very polished car first), maybe a paid credited artist later; until then the code-generated Coupe Proto-7 is the hero car [memory: MEMORY.md Dec 17-18].
- **Working style:** go slowly, solid foundations over speed, fully polished product [memory: MEMORY.md Dec 13, Dec 17].

## Constraints

- **Platforms:** Meridian: browser first (WebGPU-only until the slice; WebGL2 fallback decided after it), then desktop and mobile wrappers [memory: web-racer-2026-12.md, Dec 16 entry]. Unreal: Windows only for now, browser build dropped [memory: aaa-direction-2026-12.md].
- **Performance budgets (Meridian):** 60 fps PC / 30 fps phone; phone draw-call budget 600 (Hollywood low tier is 231 after #48); first download under 50 MB (CI check); car budgets LOD0 250k tris / 80 draws / 4096 px down to LOD3 2k tris, under 30 MB per car with KTX2, phones start at LOD1 [memory: MEMORY.md Dec 17, meridian-dec18.md; meridian-drive `docs/perf-budgets.md`].
- **Determinism:** physics and traffic must hash-match native vs WASM and across browsers (CI determinism matrix) so ghosts and the server replay exactly; Unreal runs are not expected to hash-match [meridian-drive `crates/README.md`].
- **Licences:** code MIT in all three repos; map data ODbL (credit "© OpenStreetMap contributors" must stay); elevation from AWS Terrain Tiles; every dataset/asset listed in `DATA_SOURCES.md` [meridian-drive `README.md`, `DATA_SOURCES.md`]. Metro Rush 99: 100% original IP, no real car brands, logos or trademarked names [metro-rush-99 `AGENTS.md`].
- **Tools that must be used:** Meridian: Bun 1.4.5 as package manager, Vite+ (`vp`) as toolchain, Rust stable with wasm32 target and wasm-bindgen-cli 0.2.130; custom renderer, NOT three.js [memory: web-racer-2026-12.md; meridian-drive `README.md`]. Metro Rush 99: vanilla WebGL2, no external 3D engine [metro-rush-99 `AGENTS.md`].
- **Separate tools stay separate apps** (level editor, car viewer, sound editor, animation sandbox); the editor is 3D-only [memory: web-racer-2026-12.md Dec 16].
- **Liveries:** layered shapes/decals at runtime, no raw image upload, no on-device texture compression [memory: meridian-dec18.md].
- **Budget/cost:** free tiers preferred; server host must be free until traffic justifies paying [memory: server-hosting.md]. GitHub Actions storage is limited on Georgi's plan; public repos do not count [memory: github-actions-storage.md].
- **Git safety:** never force-push or rewrite `main`/`dev`; feature branches only; Georgi merges releases [memory: MEMORY.md Dec 5].
- **Deadlines:** none stated. Unknown.

## Tech stack

- **Meridian Drive** [meridian-drive `README.md`, `package.json`, `crates/README.md`, `.github/workflows/`]:
  - TypeScript monorepo, Bun 1.4.5 workspaces, Node 22.18+, Vite+ 1.10.0 (`vp check` = Oxfmt + Oxlint + typecheck, `vp test` = Vitest), git hooks in `.vite-hooks`.
  - Custom ECS (`packages/ecs`), custom WebGPU renderer (`packages/render`: frame graph, HDR, CSM shadows, clustered lights, IBL/probes, GPU culling, TAA, SSAO, flake paint, bloom/ACES, KTX2 via vendored Basis Universal transcoder).
  - Rust crates: `vehicle` (Pacejka tyres, drivetrain, assists, diffs), `physics-core` (Rapier 0.36, 120 Hz, 3 substeps), `physics-wasm` (wasm-bindgen 0.2.130), `traffic-core`, `vehicle-ffi` (C ABI 1.3 for Unreal), `coords`.
  - Data: OSM Overpass JSON + AWS Terrarium elevation into 256 m tiles; glTF/.glb cars; Zod schemas + JSON Schema export.
  - Hosting: GitHub Pages play-test preview from `dev`; world data as GitHub release assets (`world-hollywood-v3`).
- **Metro Rush 99** [metro-rush-99 `AGENTS.md`, `package.json`, `Dockerfile`]: TypeScript (strict), React UI, Vite, Bun 1.4.4 (CI), vanilla WebGL2 renderer, custom fixed-step physics, Express + `ws` server with SQLite, Zod content schemas, Docker image, Cloudflare Tunnel script, PWA service worker.
- **metro-rush-ue** [metro-rush-ue `README.md`, `Plugins/MeridianVehicle`]: Unreal Engine 5.9 (planned, not installed yet), C++17 engine-free plugin core `MeridianVehicleCore` with a vendored `meridian_vehicle.h` pinned to tag `vehicle-ffi-v1.0.0`, CMake tests, CI on Linux and Windows (MSVC). Git LFS for assets.
