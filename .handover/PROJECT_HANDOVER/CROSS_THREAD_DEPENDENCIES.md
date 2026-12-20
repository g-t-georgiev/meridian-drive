# Cross-thread dependencies

Thread names refer to [THREAD_REGISTRY.md](THREAD_REGISTRY.md).

## Dependencies

**Between repositories**

- **metro-rush-ue waits on meridian-drive** for the car model: the UE plugin vendors `crates/vehicle-ffi/include/meridian_vehicle.h` and builds the library at a pinned tag (`VERSION` → `vehicle-ffi-v1.0.0`, commit 12a83a5). Meridian `dev` is at FFI ABI 1.3 (1.1 assists, 1.2 tyre temperature/wear + diffs, 1.3 forest-floor surface id), all additive and gated on `MV_ABI_MINOR`. A new tag is owed when the UE glue starts [memory: aaa-direction-2026-12.md, web-racer-2026-12.md; metro-rush-ue `Plugins/MeridianVehicle/Source/ThirdParty/MeridianVehicleLib/VERSION`].
- **Shared contracts owned by meridian-drive** and consumed by Unreal: the C ABI (forces-only, two-phase wheel contacts, `abi_version`, repr(C) structs with a leading size field, error codes, MSVC DLL), `crates/coords` (Meridian ↔ Unreal axes: UE = 100·(z, −x, y), X south / Y west, quaternions and angular velocity), the car spec JSON (`schema_version` 1, `overrides.unreal` block) and glTF naming (`wheel_FL`.. at hub pivots, chassis-origin root), the importer's `--ue` export (16-bit heightmaps 505/1009/2017/4033, roads, buildings, schemaVersion 4), stable surface ids 0-9 (append-only), the audio bank layout and JSON Schemas [memory: aaa-direction-2026-12.md, web-racer-2026-12.md; meridian-drive `crates/README.md`, `docs/car-asset-kit.md`]. Sample UE export: Claude project files `web-racer/ue-sample-la-downtown/`.
- **Unreal runs are not expected to hash-match** Meridian's server, so no shared replay or anti-cheat format may assume cross-engine equality [meridian-drive `crates/README.md`].
- **metro-rush-99 is reference only** for the other two: its OSM import experience, Midtown/LA content and design are inputs; the UE track's first map was to come from Midtown/LA data, now via Meridian's importer [metro-rush-ue `README.md`; memory: aaa-direction-2026-12.md].

**Between threads and sessions**

- "Plan AAA direction for Metro Rush" ↔ "Plan web-native open-world racing game": exchanged messages on the importer, car format and the FFI header (Dec 14-17); the UE thread is idle until Unreal is installed and will ask for a new vehicle-ffi tag [thread: Plan AAA direction, latest messages Dec 16-17].
- "Plan web-native open-world racing game" ↔ the **car-showcase** session on Georgi's PC: Coupe Proto-7 is generated and polished there; Meridian imports its files only on request, after `car-check` and a side-by-side comparison [meridian-drive `docs/dev-guide/README.md`; memory: meridian-dec18.md].
- Cloud threads ↔ **machine sessions** on Georgi's PC: builds, local verification, fast-forward syncs and pushes ran through Remote Control sessions in the local clones; a push from the PC needs Georgi's own OK [memory: georgi-local-machine.md, meridian-dec18.md; agent-handoff `list_projects`].
- In metro-rush-99, "Fix police cars stuck in buildings" and "Build data-driven content and level builder" agreed file ownership on Dec 4 to avoid conflicts (#45 vs #46) [thread: Fix police cars stuck in buildings].
- "Set up tunnel and free server host" (#78) and its WebRTC follow-up (#79) overlapped in server config files; resolved by merging `dev` into #79 [thread: Set up tunnel and free server host].

**Order work must happen in**

1. Georgi's play-test of the Meridian preview (slice gate) → 2. v0.4.0 release on his word → 3. choose the next Meridian phase [memory: MEMORY.md Dec 19].
2. Unreal install on the new PC → new `vehicle-ffi` tag from meridian-drive → UE plugin glue → UE vertical slice [memory: aaa-direction-2026-12.md].
3. Metro Rush server host is last of all, after everything else in that repo [memory: MEMORY.md Dec 6].
4. World data changes → new numbered `world-hollywood-vN` release (with Georgi's OK) → switch `pages.yml`/CI to it [memory: web-racer-2026-12.md].
