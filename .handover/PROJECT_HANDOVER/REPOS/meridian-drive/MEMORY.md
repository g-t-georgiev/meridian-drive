# meridian-drive: memory

Part of the project handover; project-wide files are one level up in [PROJECT_HANDOVER](../../START_HERE.md). Sources in brackets.

Condensed from the Claude project's memory files about Meridian Drive, as read on 2026-12-20. The full project index is in [PROJECT_MEMORY.md](../../PROJECT_MEMORY.md).

## /channel_private/web-racer-2026-12.md (Meridian Drive, Dec 13-17)

- Plan doc: "Meridian Drive: architecture and roadmap". Decisions: entirely custom renderer (WebGPU first; WebGL2 fallback decided after the slice); LA first; open world + open road + city first, then a continuous world with track racing; traffic + pedestrian AI module; name "Meridian Drive" (Dec 14); ASAM OpenDRIVE import as a later definite step (s/t road model prepared now); handling leans Forza Horizon but must cover track, street, off-road and rally; own Rust `vehicle` crate separate from Rapier, all drivers feed one `DriverInput`.
- Repo set-up Dec 14: `dev` default, rulesets, deploy key, `sync-dev.yml`, PR-title check. Toolchain switch to Bun + Vite+ (#6). Georgi lets threads merge their own PRs when green (squash) and then sync his local clone; release PRs `dev`→`main` use a merge commit.
- Phases: foundations #1-#6; renderer core #7-#12; review follow-ups #13-#15; vehicle-ffi #16 (tag `vehicle-ffi-v1.0.0`); release #17; vehicle realism #19-#23 (all new effects off by default); release #24; batch A first drive #25-#29 (Pages preview); batch B #30-#40 (hybrid overlay + spline roads, overview pyramid, editor v0 → 3D-only editor, audio, races + ghost, hero car, phone budget, data-driven audio, road earthworks); v0.1.0 (#41, #42); batch C #43-#48; v0.2.0 (#49); batch D #50-#65; v0.3.0 (#66).
- Editor requirements: large maps with streamed LOD like the game; hybrid maps (OSM base read-only + non-destructive `content/worlds/<name>/edits.json` keyed by stable ids); roads are splines with a separate vertical profile; auto embankment/cut with bridge deck above ~4 m and per-road override.
- World data releases are always new numbered releases (`world-hollywood-vN`), never replaced assets; each publish needs Georgi's OK.
- Gotchas: Overpass API not reachable from the cloud (fetch on the PC); Rapier 0.36 `reset_forces` does not clear torques; headless Chromium can't screenshot a WebGPU canvas; smoke test is Linux-CI only.

## /channel_private/meridian-dec16.md (Meridian Drive)

- Summary of Dec 16: renderer core done, stable road ids, camera-relative rendering, provenance + perf overlay, vehicle C ABI, realism batch, first-drive batch and preview, editor requirements (3D only, hybrid, splines), data-driven sound, tools as separate apps, earthworks, batch B, v0.1.0. UE glue waits for Georgi's new PC.

## /channel_private/meridian-dec18.md (Meridian Drive, Dec 18-19)

- Batch E car asset kit: #68 contract + `bun run car-check`, #69 game loads `.glb`, #70 Blender add-on (UNTESTED in Blender; ask Georgi to try its buttons), #71 car viewer, #72 credits, #73 4-LOD tiers, #74 Coupe Proto-7 (`?car=coupe`).
- Coupe Proto-7: generated in the separate car-showcase session on Georgi's PC (`%USERPROFILE%\Desktop\car-showcase`, `tools/build-car.mjs`), MIT, credit "Coupe Proto-7 by Georgi Georgiev (generated with Claude)"; GR86-like design, restyle question unanswered.
- Budgets (Dec 18): LOD0 250k tris / 80 draws / 4096 px; LOD1 ~15 m 60k/40/2048; LOD2 ~40 m 15k/32/1024; LOD3 100 m+ 2k/20/512; under 30 MB per car with KTX2; phones start at LOD1.
- Car-graphics batch #75-#84: comparison renders, glass, TAA, AO + contact shadows, HDR sky + live reflection probe, KTX2 (Basis Universal transcoder vendored; encoder dev-only), CI sky fix, flake paint, livery doc, bloom + ACES. Follow-up: cheaper live reflection captures for CI.
- Dec 19: dev CI timeouts fixed by #86 (2 offscreen frames in flight); #85 closed (its note is on branch `docs/perf-backlog`). Dev guide #87, doc fixes + `?perf` #88, #89, #90. Smoke job ~16-17 of 25 min.
- Process: a Remote Control push needs Georgi's own OK on his PC; never idle on CI.

## Local Claude Code notes on Georgi's PC

`MEMORY.md`, `ci-waiting.md`, `renderer-core-progress.md` exist for this folder [agent-handoff `list_projects`], but could not be read (see THREAD_REGISTRY "Could not retrieve").
