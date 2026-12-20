# metro-rush-ue: repo context

Part of the project handover; project-wide files are one level up in [PROJECT_HANDOVER](../../START_HERE.md). Sources in brackets.

## What lives here

- **What it is:** an NFS-style open-world street racer in UE 5.9 (Windows), real city districts from OpenStreetMap, GT-style car presentation [metro-rush-ue `README.md`; memory: aaa-direction-2026-12.md].
- **What lives here now:** README, MIT licence, LFS attributes, `sync-dev.yml`, `vehicle-core.yml`, and `Plugins/MeridianVehicle` (engine-free C++ core over Meridian's vendored C header, pinned to `vehicle-ffi-v1.0.0`, with CMake tests). No `.uproject` yet [metro-rush-ue tree].
- **Status:** paused until Unreal is installed on Georgi's new PC [memory: aaa-direction-2026-12.md].
- **Local clone:** `%USERPROFILE%\Desktop\Github\metro-rush-ue` [local clone, read-only mount].

## Role in the project

- **Role:** unreal. The Unreal Engine 5 version of the game; written to by the thread "Plan AAA direction for Metro Rush" (PRs #1-#4) [GitHub; agent-handoff group role].
