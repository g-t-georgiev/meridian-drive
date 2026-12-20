# Current state

Project-wide summary as of 2026-12-20. Each repository's full state is in its own `REPOS/<repo>/CURRENT_STATE.md`. Sources in brackets.

## Done and verified

- **meridian-drive (core):** the vertical slice is complete and merged to `dev` f582cb4 with CI green. That covers foundations, renderer, shared Rust vehicle core, first drive in Hollywood, events, traffic, pedestrians, the car asset kit with the Coupe Proto-7 hero car, the car-graphics batch and the developer guide. The play-test preview is live at <https://g-t-georgiev.github.io/meridian-drive/> → [REPOS/meridian-drive/CURRENT_STATE.md](REPOS/meridian-drive/CURRENT_STATE.md) [GitHub PR list; memory: MEMORY.md Dec 19].
- **metro-rush-ue (unreal):** the engine-free plugin core (#4) builds and tests on Linux and Windows and matches the pinned Meridian library bit for bit → [REPOS/metro-rush-ue/CURRENT_STATE.md](REPOS/metro-rush-ue/CURRENT_STATE.md) [memory: aaa-direction-2026-12.md].
- **metro-rush-99 (deprecated):** roadmap phases 1-6 were released to `main` (#77, Dec 6). The tunnel and WebRTC work sits on `dev` only → [REPOS/metro-rush-99/CURRENT_STATE.md](REPOS/metro-rush-99/CURRENT_STATE.md) [GitHub; Georgi, this thread, 2026-12-20 02:32 UTC].

## In progress

- Meridian vertical-slice gate: waiting on Georgi's play-test (60 fps PC, 30 fps phone) [memory: MEMORY.md Dec 19].
- This handover: meridian-drive branch `docs/project-handover`, PR #91 into `dev`, not merged by the agent [this thread].
- metro-rush-ue: paused until Unreal 5.9 is installed on Georgi's new PC [memory: aaa-direction-2026-12.md].

## Broken or unverified

- Real frame rates on Georgi's PC and phone were never measured [memory: MEMORY.md Dec 19].
- The Blender add-on (meridian-drive #70) was never tested in Blender [memory: meridian-dec18.md].
- No Unreal code has been built in Unreal yet [metro-rush-ue tree].
- Repo-specific items are listed in each `REPOS/<repo>/CURRENT_STATE.md`.

## Releases

| Repo           | Latest release                                                 | `dev` ahead of `main` | Waiting on Georgi                      |
| -------------- | -------------------------------------------------------------- | --------------------- | -------------------------------------- |
| meridian-drive | `v0.3.0` (Dec 17, 6cf3ce5); tag `vehicle-ffi-v1.0.0` (12a83a5) | 23 commits            | Play-test, then his word to cut v0.4.0 |
| metro-rush-ue  | none (`main` c0bf0da)                                          | 4 commits             | Unreal installed on the new PC         |
| metro-rush-99  | no tags; last release PR #77 (`main` 75414a0)                  | 6 commits             | Nothing (deprecated)                   |

[GitHub releases and tags; REPOS/*/GIT_STATE.md]
