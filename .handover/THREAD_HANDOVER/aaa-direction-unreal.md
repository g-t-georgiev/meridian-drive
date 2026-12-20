# Thread handover: Plan AAA direction for Metro Rush (Unreal track)

Repos: metro-rush-ue (worked), metro-rush-99 (reference), meridian-drive (reference)

Thread: "Plan AAA direction for Metro Rush" (cloud, Dec 13-17 2026, 89 messages, open/idle). Repository: metro-rush-ue (started from metro-rush-99). The latest 10 messages were read; the rest comes from project memory (`aaa-direction-2026-12.md`) and the PR history [see MIGRATION_NOTES.md].

## 1. Objective

Take the game to AAA racing level (Forza Horizon / NFS / Gran Turismo class), slowly, analysis first: review Georgi's inputs (8 architecture PDFs, an AI Studio plan and ZIP in `%USERPROFILE%\Desktop\metro-rush-99-new`), discuss an external engine vs custom, plan a polished product [project chat 2026-12-13 16:27 UTC; memory: aaa-direction-2026-12.md].

## 2. Investigated and discovered

- AI Studio ZIP is based on metro-rush-99 `main` 75414a0 plus its own Dec 10 HUD/garage redesign; builds, 600 tests pass; phase 1 mostly scaffolding (glTF loader misses node rotation/scale and clamps indices at 65535; cook writes only a stats manifest), phase 2 partly real (240 Hz substeps real; slip/camber/brake heat don't drive forces; audio routing unwired). Never merge it wholesale [memory: aaa-direction-2026-12.md].
- Analysis doc: `https://claude.ai/artifact/MX62T3XSjSqbTf2H2gLk3Y`; screenshots in project files `aaa-direction/`.
- UE 5.9 (Dec 2026) has experimental web export and an experimental Unreal MCP server [memory].

## 3. Reasoning and decisions

- Claude recommended Unity 6 (consoles + web); Georgi chose **Unreal Engine 5** (Dec 13 17:22 UTC), browser build dropped, Windows only for now, NFS focus with GT-style car presentation, first map from Midtown/LA, Meshy for placeholder art; repo `metro-rush-ue` public [memory].
- Dec 14: share Meridian's OSM/elevation importer (UE export), car spec JSON + glTF naming, content files, audio layout; UE repo commits generated output only [memory].
- Dec 16: UE runs Meridian's Rust vehicle model via `vehicle-ffi` (forces-only, UE owns the Chaos body and collisions; ABI requirements listed in `web-racer-2026-12.md`); Georgi first chose to wait for his new PC, then OK'd the engine-free core now [memory; project chat 2026-12-16 07:16 UTC].

## 4. Files created, modified or deleted

metro-rush-ue: `README.md`, `.gitignore`, `.gitattributes` (LFS), `LICENSE` (MIT), `.github/workflows/sync-dev.yml`, `.github/workflows/vehicle-core.yml`, `Plugins/MeridianVehicle/**` (core C++, vendored header, `VERSION`, CMake tests). Project files: `metro-rush-ue/notes/ue-physics-for-meridian.md`, `metro-rush-ue/ruleset-{dev,main}.json` [GitHub; project file listing].

## 5. Git branch and commits

### metro-rush-ue

Initial commit c0bf0da on `main` and `dev`; PRs #1 `chore/mit-license`, #2 `ci/sync-dev-after-release`, #3 `ci/sync-dev-deploy-key`, #4 `feat/vehicle-core` (merged Dec 16, `dev` 995bb23) [GitHub PR list].

### metro-rush-99

None; its `main` 75414a0 was read through the AI Studio ZIP [memory: aaa-direction-2026-12.md].

### meridian-drive

None by this thread; the plugin pins tag `vehicle-ffi-v1.0.0` (12a83a5). The C ABI itself was built by the Meridian thread (#16) with this thread's requirements [memory].

## 6. Implemented and verified

Plugin core CI green on Linux and MSVC with a bit-exact hash against the pinned library; Georgi's local clone synced and clean on Dec 16 [memory; thread, 2026-12-16 10:59 UTC].

## 7. Bugs and blockers

Cloud gets 403 on repo settings and rulesets (Georgi applied them); a personal repo can't let GitHub Actions bypass rulesets, hence the deploy key `SYNC_DEV_DEPLOY_KEY` (value never seen by agents). Blocker now: Unreal not installed on the new PC [memory].

## 8. Rejected approaches

Unity 6, Godot (no C# web export), Bevy/Rust (pre-1.0), pure TypeScript (no consoles), Defold; UE's own Midtown exporter (replaced by Meridian's importer); tuning Chaos vehicles [memory].

## 9. Remaining work

Install UE 5.9; add `MetroRush.uproject` from the Vehicle template; plugin glue (sim callback, wheel traces, bones); move the pin to a new vehicle-ffi tag (ABI 1.3); the 2-week vertical slice (plan `https://claude.ai/artifact/XMj7Jyjf5HE5cxi6gL5zph`) with the LA map from the `--ue` export [memory; thread 2026-12-16 11:54 UTC].

## 10. Exact next steps

1. When Georgi says Unreal is installed, ask meridian-drive for a `vehicle-ffi` tag at current `dev` (ABI 1.3). 2. Branch `feat/vehicle-plugin-glue` off metro-rush-ue `dev`, update `VERSION` and the vendored header, keep `vehicle-core.yml` green. 3. Create the `.uproject` and wire the plugin.

## 11. Dependencies on other threads

Depends on "Plan web-native open-world racing game" for the C ABI, coordinates, importer export and car format; that thread informs this one of ABI changes (last: 1.3, Dec 17) [thread, 2026-12-17 06:49 UTC].

## 12. What the coordinator must know

The UE track is paused on hardware; nothing is half-done in Git. The engine-free core gates on `MV_ABI_MINOR`, so newer additive ABIs don't break it.
