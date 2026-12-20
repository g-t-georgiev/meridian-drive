# Current state

As of 2026-12-20 01:40 UTC. Sources in brackets.

## Done and verified

**meridian-drive** (all merged to `dev` f582cb4; CI green on `dev`) [GitHub PR list; memory: MEMORY.md Dec 19 17:32 UTC; thread: Plan web-native racer, 2026-12-19 17:32 UTC]:

- Foundations (#1-#6), renderer core (#7-#12), review follow-ups (#13-#15), vehicle C ABI (#16), vehicle realism (#19-#23), first drive (#25-#29), batch B (#30-#40), batch C (#43-#48), batch D (#50-#65), CI retention (#67), batch E car asset kit (#68-#74), car graphics (#75-#84, #86), dev guide and fixes (#87-#90). Verified by CI on every PR: "Typecheck and test", "Rust and WASM" with the native-vs-WASM determinism matrix (physics, handling, traffic, FFI hashes), "Render smoke test" headless on a software GPU with draw-call and download budgets [meridian-drive `.github/workflows/ci.yml`, `crates/README.md`].
- Draw calls: Hollywood phone (low) tier 231, budget 600 [memory: MEMORY.md Dec 17; meridian-drive #48].
- Render smoke job ~16-17 of its 25 min cap after #86-#90 [memory: meridian-dec18.md].
- Play-test preview live and redeployed after #90 succeeded: <https://g-t-georgiev.github.io/meridian-drive/> (builds from `dev`) [thread: Plan web-native racer, 2026-12-19 18:23 UTC].
- Georgi's local clone synced: `dev` at f582cb4, clean, only `dev` and `main` local [local clone, read-only git, 2026-12-20].

**metro-rush-99**: roadmap phases 1-6 and the audit plan released to `main` (#77, 75414a0, Dec 6); CI, unit tests (`bun test`, ~593 tests at #79) and per-branch Pages previews [GitHub PR list; memory: MEMORY.md; thread: Set up tunnel and free server host]. Police-stuck fix measured in a headless 3-minute chase: cops pinned 64-79% of the time before, ~1% after (#45) [thread: Fix police cars stuck in buildings].

**metro-rush-ue**: engine-free plugin core (#4) with CI on Linux and Windows (MSVC), hash bit-exact against the pinned Meridian library [memory: aaa-direction-2026-12.md; metro-rush-ue `.github/workflows/vehicle-core.yml`].

## In progress

- **Meridian vertical-slice gate:** waiting on Georgi's play-test of the preview (60 fps PC, 30 fps phone, handling, `?perf`, `&quality=low|medium|high`, `&car=coupe`, `?race=mulholland-drive`). No branch; thread "Plan web-native open-world racing game" [thread, 2026-12-19 18:22-18:23 UTC; meridian-drive `docs/dev-guide/README.md`].
- **This handover:** branch `docs/project-handover` in meridian-drive, PR into `dev`, not to be merged by the agent [this thread].
- No other open PRs in any of the three repositories [GitHub API, open PRs, 2026-12-20].

## Broken or unverified

- **Blender add-on** (`tools/blender`, #70) never tested in Blender; Georgi to try its buttons on a real scene [memory: MEMORY.md, meridian-dec18.md].
- **Real FPS on Georgi's PC and phone** not measured yet (the slice gate) [memory: MEMORY.md Dec 19].
- **Live reflection probe cost on CI's software GPU**: noted as a backlog item on the unmerged branch `docs/perf-backlog` (PR #85 closed unmerged) [meridian-drive branch `docs/perf-backlog` 2b47968; memory: meridian-dec18.md].
- **Known renderer gaps** listed in the README at the time: local lights cast no shadows, probe captures lack clustered lights, cached cascades lag moving objects up to 4 frames, alpha modes incomplete (status after the car-graphics batch not re-checked) [memory: web-racer-2026-12.md Dec 15].
- **Unreal glue** (sim callback, traces, bones) not started; Unreal not installed on the new PC [memory: aaa-direction-2026-12.md, meridian-dec16.md].
- **metro-rush-99**: tunnel (`bun run tunnel`) only tested with a fake cloudflared; mission-kind tuning (stunt 2000 pts, escape heat) and phase 4 sound levels never play-tested by ear; multiplayer has no hosted server [memory: server-hosting.md, phase5-content.md, phase4-graphics-sound.md].
- **Coupe Proto-7 design**: GR86-like proportions; the restyle question was never answered [memory: meridian-dec18.md].
- **Stale local refs on Georgi's metro-rush-99 clone:** local branches `claude/project-thread-fqos80` (upstream gone) and `claude/project-thread-vttjjh`, and stale remote-tracking refs `origin/chore/smaller-server-image`, `origin/feat/pedestrian-variety` (deleted on GitHub) [local clone, `git branch -avv`; GitHub `ls-remote`].

## Releases

| Repository     | Latest release                                                                                      | `main`                                                         | Waiting on Georgi                                                                                                                      |
| -------------- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| meridian-drive | `v0.3.0` (2026-12-17 18:41 UTC); also `vehicle-ffi-v1.0.0` tag, world data `world-hollywood-v1..v3` | 6cf3ce5 = v0.3.0; `dev` is 23 commits ahead (#67-#90)          | Play-test of the preview, then his word to cut v0.4.0 (batch E + car graphics + dev guide) [GitHub releases; memory: MEMORY.md Dec 19] |
| metro-rush-99  | No GitHub release; last release PR #77 (2026-12-06)                                                 | 75414a0; `dev` 6 commits ahead (tunnel #78, WebRTC opt-in #79) | Server host choice (Fly.io card unanswered); a release of #78/#79 if wanted [GitHub; memory: server-hosting.md]                        |
| metro-rush-ue  | None                                                                                                | c0bf0da (initial); `dev` 4 commits ahead (#1-#4)               | Unreal install on the new PC before the plugin glue [memory: aaa-direction-2026-12.md]                                                 |
