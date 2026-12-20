# metro-rush-ue: memory

Part of the project handover; project-wide files are one level up in [PROJECT_HANDOVER](../../START_HERE.md). Sources in brackets.

Condensed from the Claude project's memory, as read on 2026-12-20. No local Claude Code sessions or notes exist for this folder [agent-handoff `list_projects`]. Shared project file: `metro-rush-ue/notes/ue-physics-for-meridian.md` (UE physics notes sent to the Meridian thread on Dec 16).

## /channel_private/aaa-direction-2026-12.md (Dec 13-17)

- Analysis of the AI Studio ZIP (based on metro-rush-99 `main` 75414a0): phase 1 mostly scaffolding, phase 2 partly real; never merge the ZIP wholesale.
- Engine discussion: recommended Unity 6 for consoles + web; Georgi chose **Unreal Engine 5** (Dec 13 17:22 UTC), browser build dropped, NFS focus with GT-style presentation, Windows only for now, first map from Midtown/LA data, Meshy for placeholder art. Repo `g-t-georgiev/metro-rush-ue` (public): MIT #1, `sync-dev.yml` #2/#3 with a deploy key secret `SYNC_DEV_DEPLOY_KEY` (value not recorded anywhere here); rulesets protect-dev/protect-main applied by Georgi.
- Shared with Meridian: the OSM/elevation importer with a `--ue` export (cm, Z up; later X south / Y west), car spec JSON + glTF naming (`wheel_FL`.. at hub pivots), content JSON + JSON Schema, audio layout. UE repo only takes generated files.
- Dec 16: UE uses Meridian's Rust vehicle model via `crates/vehicle-ffi` C ABI (forces-only, two-phase wheel contacts, no globals, `abi_version`, MSVC DLL). metro-rush-ue #4 merged: engine-free plugin core pinned to tag `vehicle-ffi-v1.0.0` (12a83a5). Unreal-side glue waits until Unreal is installed on Georgi's new PC. Meridian FFI is now ABI 1.3 (additive); ask for a new tag when UE glue starts.
