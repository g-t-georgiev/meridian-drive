# Thread handover: Build data-driven content and level builder

Repos: metro-rush-99 (worked)

Thread: "Build data-driven content and level builder" (cloud, Dec 1-6 2026, 162 messages, resolved Dec 6 08:26 UTC). Repository: metro-rush-99. Summarised from project memory, the project chat and the PR history; the thread itself was not opened [see MIGRATION_NOTES.md].

## 1. Objective

Carry out the engine roadmap (`https://claude.ai/artifact/9RqU3suXeSNqLmBhXzsADW`): data-driven content, level editor, headless sim and multiplayer, then the Dec 5 play-test batch and real-city support [memory: engine-roadmap-2026-12.md, playtest-batch-2026-12-05.md].

## 2. Investigated and discovered

- Overpass API is not reachable from the cloud; OSM extracts fetched on Georgi's PC with `curl.exe` [memory: georgi-local-machine.md].
- Exact 45° crossings share a signal phase with grid roads (avoid or add 3-phase signals) [memory: playtest-batch-2026-12-05.md].
- Playwright editor tips: wait ~200 ms after a tool key; 1600 px viewport [same].

## 3. Reasoning and decisions

Georgi accepted all 8 roadmap recommendations (zod, in-game 2D editor, levels in `content/`, server-validated then authoritative multiplayer, host at 3.8, PWA first, procedural car meshes); audio engine plays JSON sound definitions and files (1.7, his addition); cops-and-robbers rules (one robber, 8 m / 40 km/h / 3 s bust, 3 min escape); 3.8 "just the image" (no host); Conventional Commits titles and `type/short-desc` branches from 3.7 on; no history rewrite; rebuild Midtown as real LA from OSM after real-city support, carried through every system [memory: engine-roadmap-2026-12.md, playtest-batch-2026-12-05.md, MEMORY.md].

## 4. Files created, modified or deleted

`packages/content`, `content/` (catalog, levels, themes, sounds, schema), `src/editor/*` (plan, tools, forms, 3D preview, OSM import), `src/sim/Simulation.ts` (later `packages/sim`), `apps/server/src/race/*`, `authority/*`, `leaderboard/*`, `packages/shared/src/{netsim,simCodec,race,ghost}.ts`, `scripts/devMultiplayer.ts`, `scripts/mp/*`, `Dockerfile`, `apps/server/src/config.ts`, `src/game/{roadNetwork,roadDecks,areas}.ts`, `content/levels/midtown` (real LA), `content/levels/midtown-classic` [memory: engine-roadmap-2026-12.md, midtown-la-rebuild.md; metro-rush-99 `AGENTS.md`].

## 5. Git branch and commits

### metro-rush-99

`claude/project-thread-tiinsk` for #28-#48 (reused), then `feat/leaderboards-ghosts` #49, `feat/deploy-server` #50, `fix/mp-args` #51, `fix/mirror-bridge` #52, `feat/ai-vehicle-physics` #53, `fix/bot-driving` #54, `feat/road-paths` #55, `feat/curved-roads` #56, `feat/turned-buildings` #57, `feat/water-shapes` #58, `feat/editor-road-tools` #59, `feat/osm-import` #60, `feat/midtown-la` #61, `fix/time-trial-layout` #62. Machine-session branches `claude/project-thread-vttjjh` and `claude/project-thread-fqos80` (temporary OSM extract push) [GitHub PR list; local clone].

## 6. Implemented and verified

Roadmap 1.1-3.8 and the play-test batch merged Dec 2-6 with CI; headless checks (e.g. AI surface/water per kind) used for AI driving [memory: playtest-batch-2026-12-05.md].

## 7. Bugs and blockers

Fixed: reverse creep, stuck traffic, park roads, AI wheels (#30); mirror and sunk AI cars (#52). Blockers: cloud/RC cannot delete refs (Georgi deleted `claude/project-thread-fqos80` on GitHub) [memory: midtown-la-rebuild.md].

## 8. Rejected approaches

The invented "Sunset Basin" LA-style map (sketch `https://claude.ai/artifact/1XvcTynczkGa2vF99foHJf`) in favour of real OSM data; rewriting git history [memory: playtest-batch-2026-12-05.md, MEMORY.md].

## 9. Remaining work

Handed to the next thread: phase 4 graphics + sound, small extras, phases 5-6; server host [memory: MEMORY.md Dec 6].

## 10. Exact next steps

None here; see [phases-4-to-6-pwa.md](phases-4-to-6-pwa.md).

## 11. Dependencies on other threads

Agreed file ownership with "Fix police cars stuck in buildings" on Dec 4 [thread: Fix police…].

## 12. What the coordinator must know

Bump a level's `revision` whenever a layout is rebuilt (time-trial records are keyed by it). Keep the ODbL `attribution` on any OSM-built level. The local clone still holds branches `claude/project-thread-fqos80` and `claude/project-thread-vttjjh` [memory: midtown-la-rebuild.md; REPOS/metro-rush-99/GIT_STATE.md].
