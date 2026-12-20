# metro-rush-ue: decisions

Part of the project handover; project-wide files are one level up in [PROJECT_HANDOVER](../../START_HERE.md). Sources in brackets.

Cross-repo decisions (Unreal chosen, Rust car model via C ABI, shared formats) are in [GLOBAL_DECISIONS.md](../../GLOBAL_DECISIONS.md) (D9, D16, D17).

## Decisions

| Decision                                                                                                                                                                 | Why                                       | Alternatives rejected  | When             | Session                           | Still valid                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------- | ---------------------- | ---------------- | --------------------------------- | ----------------------------------------------- |
| NFS focus (arcade handling, pursuits, night look) with GT-style car presentation; Windows only for now; first map from Midtown/LA data; Meshy for placeholder art        | Georgi's answers to the game target draft | Browser build          | Dec 13 17:37 UTC | Plan AAA direction for Metro Rush | Yes [memory: aaa-direction-2026-12.md]          |
| Repo public, MIT; feature → `dev` squash, `dev` → `main` merge commit; `sync-dev.yml` pushes with a deploy key because a personal repo can't let Actions bypass rulesets | Same model as the other repos             | GitHub Actions bypass  | Dec 13           | same                              | Yes [memory]                                    |
| Forces-only C ABI: UE keeps the Chaos rigid body and collisions; Rust returns forces                                                                                     | Keep UE collisions                        | Rust owning the body   | Dec 16           | same + Meridian thread            | Yes [memory]                                    |
| Write the engine-free plugin core now; Unreal glue waits for the new PC                                                                                                  | Progress without Unreal installed         | Waiting for everything | Dec 16           | same                              | Yes [memory; project chat 2026-12-16 07:16 UTC] |
| Pin to `vehicle-ffi-v1.0.0`; gate newer calls on `MV_ABI_MINOR`; ask for a new tag when glue starts                                                                      | Stable build                              | Tracking `dev`         | Dec 16-17        | same                              | Yes [thread, 2026-12-16 11:54 UTC]              |
