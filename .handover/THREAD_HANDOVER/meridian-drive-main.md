# Thread handover: Plan web-native open-world racing game (Meridian Drive)

Repos: meridian-drive (worked), metro-rush-ue (reference)

Thread: "Plan web-native open-world racing game" (cloud, Dec 13-19 2026, 362 messages, open, waiting on Georgi). Repository: meridian-drive (core). Its builds and syncs ran through a machine session on Georgi's PC (`claude-code:118b460f-…`, 4,496 messages, and four earlier ones). The latest 15 messages were read; the rest comes from project memory (`web-racer-2026-12.md`, `meridian-dec16.md`, `meridian-dec18.md`, `MEMORY.md`), the repo and the PR history [see MIGRATION_NOTES.md].

## 1. Objective

Alongside the Unreal track, build a cross-platform (browser, desktop, mobile PWA/native) AAA-style open-world racer: city, open-road (NFS/Forza Horizon) and circuit (GT) events, missions, single + multiplayer, own level editor loading OSM; stack: TypeScript core, own WebGPU renderer, Rust→WASM physics, glTF, WebSocket/WebRTC, Blender models; own repo [project chat 2026-12-13 21:42 UTC; memory: web-racer-2026-12.md].

## 2. Investigated and discovered

- Overpass is unreachable from the cloud (fetch on the PC); AWS Terrarium elevation is reachable [memory].
- Rapier 0.36 `reset_forces` does not clear torques; headless Chromium can't screenshot a WebGPU canvas; Dawn + lavapipe crash in the container; the smoke test works only on Linux CI [memory].
- Dec 19: dev CI timed out after the car-graphics merges because the offscreen smoke queued ~240 frames with no backpressure; fixed by keeping at most 2 frames in flight (#86) [memory: meridian-dec18.md].
- GitHub write API gave intermittent 500s on Dec 17; retrying worked [memory: MEMORY.md].

## 3. Reasoning and decisions

See [GLOBAL_DECISIONS.md](../PROJECT_HANDOVER/GLOBAL_DECISIONS.md) (D10, D16, D17, D30) and [REPOS/meridian-drive/DECISIONS.md](../PROJECT_HANDOVER/REPOS/meridian-drive/DECISIONS.md) (D11-D32): custom renderer (WebGPU-only until the slice), LA first, name Meridian Drive, Bun + Vite+, own Rust vehicle crate shared with Unreal via C ABI, hybrid editor with splines (3D only), earthworks rule, separate tool apps, data-driven audio, traffic and pedestrian rules, layered AI, world data release rule, car quality and budgets, Coupe Proto-7 hero car, livery rule, CI rules, dev guide. Georgi authorised the thread to merge its own feature PRs when green (squash); releases need his word [memory: web-racer-2026-12.md].

## 4. Files created, modified or deleted

The whole repository: `packages/*`, `crates/*`, `apps/{game,editor,car-viewer,sandbox}`, `tools/blender`, `content/*`, `docs/*` (incl. `docs/dev-guide/`), `DATA_SOURCES.md`, `THIRD_PARTY_NOTICES.md`, `.github/workflows/{ci,pages,pr-title,sync-dev}.yml` [meridian-drive tree at `dev` f582cb4]. Project files: `meridian-drive/ruleset-{dev,main}.json`, `web-racer/ue-sample-la-downtown/`, `web-racer/web-racer-scratch.bundle`.

## 5. Git branch and commits

### meridian-drive

One `type/short-desc` branch per PR, PRs #1-#90 (all merged except #85, closed; its branch `docs/perf-backlog` 2b47968 remains). Releases: #17, #24 (to `main`), v0.1.0 (#41, merge 6830edf), v0.2.0 (#49, d1a8812), v0.3.0 (#66, 6cf3ce5). Tags `vehicle-ffi-v1.0.0` (12a83a5), `world-hollywood-v1..v3`. `dev` = f582cb4. Machine-session branch `build/bun-vite-plus` became PR #6 [GitHub; memory].

### metro-rush-ue

None; its `sync-dev.yml` was copied as a template [memory: web-racer-2026-12.md].

## 6. Implemented and verified

Foundations, renderer core, vehicle realism, first drive, batches B-E, car graphics, dev guide (see [MASTER_ROADMAP.md](../PROJECT_HANDOVER/MASTER_ROADMAP.md)). Verified by CI on every PR (typecheck/test, Rust + WASM determinism matrix, headless render smoke with budgets) and the Pages preview, which redeployed green after #90 [meridian-drive `.github/workflows/ci.yml`; thread 2026-12-19 18:23 UTC].

## 7. Bugs and blockers

Fixed: hillside roads (#56), CI timeouts (#86, #89, #90), no-alloc test flake (#39), byte-swapped UE heightmap (#16), road edges up to 34 cm above ground (#28). Open: Blender add-on untested; live reflection probe cost on CI's software GPU (backlog note on `docs/perf-backlog`); Coupe restyle question [memory]. Agent limits: cloud can't change repo settings/secrets/rulesets or create tags; a machine-session push needs Georgi's own OK [memory].

## 8. Rejected approaches

three.js WebGPURenderer; pnpm (replaced by Bun); a 2D editor view; overwriting world release assets; raising CI time limits instead of fixing root causes; a coded placeholder car instead of the Coupe Proto-7 [memory].

## 9. Remaining work

Slice gate play-test; v0.4.0 release; next phase choice; sound editor app; WebGL2 fallback decision; continuous world, OpenDRIVE, multiplayer server, wrappers; Georgi's Blender cars; a new vehicle-ffi tag for Unreal [memory; meridian-drive `README.md`].

## 10. Exact next steps

1. Wait for Georgi's play-test report from <https://g-t-georgiev.github.io/meridian-drive/?perf> (PC and phone). 2. Fix findings as `fix/*` PRs into `dev`, each updating `docs/dev-guide/`. 3. On his word, open the release PR `dev`→`main` titled `chore(release): v0.4.0 …`, merge with a merge commit, tag `v0.4.0`, publish the GitHub release, sync his local clone fast-forward-only. 4. Propose the next phase as a PR list before pushing [thread 2026-12-19 17:32-18:23 UTC; memory].

## 11. Dependencies on other threads

Provides the C ABI, coordinates, importer `--ue` export and car format to "Plan AAA direction for Metro Rush"; gets the Coupe Proto-7 from the car-showcase session on Georgi's PC [memory: meridian-dec18.md, aaa-direction-2026-12.md].

## 12. What the coordinator must know

This is the live thread of the project. It is idle until Georgi play-tests; nothing is half-done in Git apart from this handover PR. The preview builds from `dev`, so it already has everything after v0.3.0 [thread 2026-12-19 18:23 UTC].
