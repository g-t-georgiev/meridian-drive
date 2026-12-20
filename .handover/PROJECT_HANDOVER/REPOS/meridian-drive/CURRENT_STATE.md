# meridian-drive: current state

Part of the project handover; project-wide files are one level up in [PROJECT_HANDOVER](../../START_HERE.md). Sources in brackets.

As of 2026-12-20.

## Done and verified

All merged to `dev` f582cb4, CI green on `dev` [GitHub PR list; memory: MEMORY.md Dec 19 17:32 UTC; thread: Plan web-native racer, 2026-12-19 17:32 UTC]:

- Foundations (#1-#6), renderer core (#7-#12), review follow-ups (#13-#15), vehicle C ABI (#16), vehicle realism (#19-#23), first drive (#25-#29), batch B (#30-#40), batch C (#43-#48), batch D (#50-#65), CI retention (#67), batch E car asset kit (#68-#74), car graphics (#75-#84, #86), dev guide and fixes (#87-#90). Verified by CI on every PR: "Typecheck and test", "Rust and WASM" with the native-vs-WASM determinism matrix (physics, handling, traffic, FFI hashes), "Render smoke test" headless on a software GPU with draw-call and download budgets [meridian-drive `.github/workflows/ci.yml`, `crates/README.md`].
- Draw calls: Hollywood phone (low) tier 231, budget 600 [memory: MEMORY.md Dec 17; meridian-drive #48].
- Render smoke job ~16-17 of its 25 min cap after #86-#90 [memory: meridian-dec18.md].
- Play-test preview live and redeployed after #90 succeeded: <https://g-t-georgiev.github.io/meridian-drive/> (builds from `dev`) [thread: Plan web-native racer, 2026-12-19 18:23 UTC].
- Georgi's local clone synced: `dev` at f582cb4, clean, only `dev` and `main` local [local clone, read-only git, 2026-12-20].

## In progress

- **Vertical-slice gate:** waiting on Georgi's play-test of the preview (60 fps PC, 30 fps phone, handling, `?perf`, `&quality=low|medium|high`, `&car=coupe`, `?race=mulholland-drive`). No branch [thread: Plan web-native racer, 2026-12-19 18:22-18:23 UTC; meridian-drive `docs/dev-guide/README.md`].
- **This handover:** branch `docs/project-handover`, PR #91 into `dev`, CI green, not merged by the agent [this thread].

## Broken or unverified

- Blender add-on (`tools/blender`, #70) never tested in Blender [memory: meridian-dec18.md].
- Real FPS on Georgi's PC and phone not measured yet (the slice gate) [memory: MEMORY.md Dec 19].
- Live reflection probe cost on CI's software GPU: backlog note only on the unmerged branch `docs/perf-backlog` (PR #85 closed) [GitHub; memory: meridian-dec18.md].
- Renderer gaps listed on Dec 15 (local lights cast no shadows, probe captures lack clustered lights, cached cascades lag moving objects up to 4 frames, alpha modes incomplete); their status after the car-graphics batch was not re-checked [memory: web-racer-2026-12.md].
- Coupe Proto-7 restyle question unanswered [memory: meridian-dec18.md].

## Releases

- Latest: `v0.3.0` (2026-12-17); `main` = 6cf3ce5; `dev` 23 commits ahead (#67-#90, plus #91 if merged). Also tag `vehicle-ffi-v1.0.0` (12a83a5) and world data `world-hollywood-v1..v3` [GitHub releases and tags].
- Waiting on Georgi: the play-test, then his word to cut v0.4.0 [memory: MEMORY.md Dec 19].
