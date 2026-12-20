# meridian-drive: repo context

Part of the project handover; project-wide files are one level up in [PROJECT_HANDOVER](../../START_HERE.md). Sources in brackets.

## What lives here

- **What it is:** Meridian Drive, an open-world racing game for browser, desktop and mobile on a custom TypeScript ECS engine, a custom WebGPU renderer and Rust→WASM physics, set in real Los Angeles streets imported from OpenStreetMap; pre-alpha [meridian-drive `README.md`].
- **What lives here:** apps (game, world editor, car viewer, renderer sandbox), packages (ECS, render, world import/render, physics loader, traffic, audio, perf, car-check), Rust crates (vehicle, physics-core, physics-wasm, traffic-core, vehicle-ffi, coords), content (races, events, audio banks, modelled cars, world edits), the Blender add-on, docs incl. the developer test guide, CI and the Pages preview, and this handover in `.handover/` [meridian-drive tree].
- **Public:** yes, MIT; map data ODbL [meridian-drive `README.md`].
- **Local clone:** `%USERPROFILE%\Desktop\Github\meridian-drive` [memory: web-racer-2026-12.md].

## Role in the project

- **Role:** core. The live, most active repository of the project [agent-handoff `list_projects` group roles; THREAD_REGISTRY.md].
- **Owner of shared contracts** used by metro-rush-ue: the vehicle C ABI, the coordinate convention, the car spec + glTF naming, the importer's Unreal export [memory: web-racer-2026-12.md].
- **Threads that worked here:** Plan web-native open-world racing game; Cut GitHub Actions storage usage (#67); Write full project handover docs (#91) [THREAD_REGISTRY.md].
