# metro-rush-ue: architecture

Part of the project handover; project-wide files are one level up in [PROJECT_HANDOVER](../../START_HERE.md). Sources in brackets.

## Components

- `Plugins/MeridianVehicle/Source/MeridianVehicleCore`: engine-free C++17 core in the Unreal frame (centre-of-mass re-centring) over the vendored `ThirdParty/MeridianVehicleLib/include/meridian_vehicle.h`, version pinned in `VERSION` to `vehicle-ffi-v1.0.0`. `Tests/Core` CMake tests. No `.uproject` yet (added with the first vertical-slice step).

## Data flow

Meridian's Rust `vehicle` crate → `vehicle-ffi` C ABI (forces-only: the host owns the rigid body and collisions, asks for wheel queries, traces them, sets contacts, steps) → `MeridianVehicleCore` (Unreal frame, centre-of-mass re-centring) → future UE plugin glue. Map data comes from Meridian's importer `--ue` export (cm, X south, Y west, Z up) [memory: aaa-direction-2026-12.md, web-racer-2026-12.md].

## Build, test and deploy

`vehicle-core.yml` reads the pinned Meridian version, checks tag, commit and vendored header match, builds the vehicle library and its reference hash, builds and runs the core tests on Linux and Windows (MSVC). `sync-dev.yml` fast-forwards `dev` to `main` with a deploy key. Unreal itself is not built yet. Requirements: Windows 10/11, UE 5.9, Visual Studio 2026 (or 2022 17.14+) with C++ game development, Git LFS [metro-rush-ue `.github/workflows/`, `README.md`].

## Conventions

Same branch model and Conventional Commits as the other repos [metro-rush-ue `README.md`].
