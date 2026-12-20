# Thread handover: phases 4 to 6 and the PWA

Repos: metro-rush-99 (worked)

Thread title: "Make the game an installable offline PWA" (cloud, Dec 6 2026, 105 messages, resolved Dec 6 22:33 UTC). It started from Georgi's "Yes, start and do the small extras as well" and covered roadmap phases 4, 5 and 6 and the release. Repository: metro-rush-99. Summarised from project memory, the project chat and the PR history; the thread itself was not opened [see MIGRATION_NOTES.md].

## 1. Objective

Finish the Metro Rush roadmap: phase 4 graphics + sound (as one PR), small extras, phase 5 content, phase 6 PWA, then release `dev`→`main` [project chat 2026-12-06 08:37 UTC; memory: phase4-graphics-sound.md, phase5-content.md, phase6-pwa.md].

## 2. Investigated and discovered

- PR review requests to Georgi fail with GitHub 422 when he is the author [memory: phase4-graphics-sound.md].
- A Vite dev server can serve stale deps (504 Outdated Optimize Dep): restart with `--force` [memory: phase5-content.md].
- Chrome does not reliably re-check a service worker on navigation in tests: call `reg.update()` [memory: phase6-pwa.md].
- 6.5 check: no native wrapper now (iOS ignores fullscreen/orientation, no install prompt; stores only via Capacitor/TWA/Electron) [memory: phase6-pwa.md].

## 3. Reasoning and decisions

Phase 4 in one PR (#63) at Georgi's request; sim move to `packages/sim` in two PRs; phase 5 order changed by Georgi (5.3 peds before 5.4 second city; Chicago Loop from OSM chosen); server host LAST; "Build 6.4 and a 6.5 check"; rule: run the full tests before every push so no branch commit is red [memory: phase4-graphics-sound.md, phase5-content.md, phase6-pwa.md].

## 4. Files created, modified or deleted

`src/engine/{shadowMap,sky,postProcess,sceneShader,environment,lights,music}.ts`, `vehicleMesh.ts`, `AGENTS.md`; `packages/sim/**` (39 files moved); `content/catalog/vehicles/*` (16 cars), `stuntScore.ts`, tail target system, pedestrian prefabs and crowds, `content/levels/chicago`, `scripts/levels/chicagoDesign.ts`; `public/manifest.webmanifest`, `public/icons`, `src/pwa/*`, `scripts/pwaServiceWorker.ts`, `RunOutbox.ts`, `content/packs/old-midtown`, `apps/server/src/content/levelPacks.ts` [memory files above; metro-rush-99 `AGENTS.md`].

## 5. Git branch and commits

### metro-rush-99

`feat/graphics-sound` #63, `chore/smaller-server-image` #64, `feat/roads-past-edge` #65, `refactor/sim-visual-split` #66, `refactor/packages-sim` #67, `feat/car-classes` #68, `feat/mission-kinds` #69, `feat/pedestrian-variety` #70, `feat/chicago-city` #71, `feat/rooms-per-city` #72, `feat/pwa-install` #73, `feat/offline-sw` #74, `feat/offline-sync` #75, `feat/level-packs` #76, release #77 (`main` = 75414a0, Dec 6 22:31 UTC) [GitHub PR list].

## 6. Implemented and verified

All merged with CI; screenshots in Claude project files `screenshots/phase4/`, `phase5/`, `phase6/`; sound levels balanced from an offline render [memory: phase4-graphics-sound.md, phase5-content.md].

## 7. Bugs and blockers

Two intermediate red commits inside #69 explained to Georgi (test update ordering; Pages upload cancelled by concurrency); a relayed sync request was refused by the machine session (needs Georgi's own "sync") [memory: phase5-content.md].

## 8. Rejected approaches

Native wrappers (Tauri/Capacitor) for now; syncing unlocks/run history offline (no accounts) [memory: phase6-pwa.md].

## 9. Remaining work

Nobody has listened to the phase 4 sound balance; mission-kind tuning not play-tested; server host [memory: phase4-graphics-sound.md, phase5-content.md].

## 10. Exact next steps

None here; hosting moved to [tunnel-and-server-host.md](tunnel-and-server-host.md).

## 11. Dependencies on other threads

Continued from [data-driven-content.md](data-driven-content.md); level packs (6.4) need a hosted server to be useful.

## 12. What the coordinator must know

Machine sessions for this thread on Dec 6 ran in the local metro-rush-99 clone (`claude-code:a174bb95-…` "Make a release now" and others) [agent-handoff `list_projects`].
