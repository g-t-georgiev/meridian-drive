# metro-rush-99: memory

Part of the project handover; project-wide files are one level up in [PROJECT_HANDOVER](../../START_HERE.md). Sources in brackets.

Condensed from the Claude project's memory files about Metro Rush 99, as read on 2026-12-20.

## /channel_private/branching-ci-previews.md (Metro Rush 99, Dec 1)

- `dev` cut from `main`; work on feature branches from `dev`. CI `.github/workflows/ci.yml` (bun 1.4.4, frozen install, lint, build). `pages.yml` builds every branch under `/b/<slug>/` with a landing page, triggered by `workflow_run` of CI, so it only runs from `main`'s copy. Pages Source must be "GitHub Actions" (Georgi sets it).
- `sync-dev.yml` (PR #22) fast-forwards `dev` to `main` on every push to `main`; never propose `main`→`dev` merges.

## /channel_private/code-audit-2026-12.md (Metro Rush 99, Dec 1)

- Audit doc: 18 ranked bugs, spec gaps, ECS critique, refactor plan. PRs into `dev`: #5 critical fixes + test harness + GameHost (game loop out of React), #6 ECS core, #7 data components + prefabs, #8 single-job systems (AI no longer drives through buildings), #9 App.tsx split + ProgressionService, #10 SettingsService + telemetry split, #11 heading-up circular minimap.
- Georgi's decisions: DELETE routes behind `STORAGE_ADMIN_TOKEN`, PUT open + rate limited; menus pause the whole sim; WebGL restore preserves session state; UI talks to the game only through hooks on the game event bus (Pac-Man pattern).
- Spec gaps #12-#15 (wreck fails races, rivals follow roads, traffic lights, police roadblocks/ramming), low bugs #16-#19, perf + small spec batch #20, leftovers #24-#26. All merged Dec 1.

## /channel_private/engine-roadmap-2026-12.md (Metro Rush 99, Dec 1-6)

- Roadmap doc phases: 0 in-flight, 1 content foundation (JSON content, zod, kind registry, bake vs visuals, JSON audio), 2 in-game 2D editor, 3 headless sim + multiplayer (server-validated then authoritative), 4 graphics/sound, 5 more cars/missions/second city, 6 PWA (Tauri later). Georgi accepted all 8 recommendations (zod, in-game editor, levels in repo, host at 3.8, PWA first, procedural car meshes).
- Done: 1.1-1.7 (#28-#35), 2.1-2.6 (#36-#41), 3.1 (#42), 3.2 dev:mp (#43), 3.3 server races (#44), 3.4 server authority (#46), 3.5 interpolation + delta states (#47), 3.6 cops and robbers (#48; rules chosen by Georgi Dec 4), 3.7 time trials/leaderboards/ghosts (#49), 3.8 Docker image + health + limits (#50; Georgi chose "just the image for now", no host). Known gap then: building colliders AABB (fixed later by #57).
- Phase 4 as ONE PR (#63) at Georgi's request; small extras as separate PRs.

## /channel_private/playtest-batch-2026-12-05.md (Metro Rush 99)

- Dec 5 play-test asks: mirror + bridge (#52), AI cars on the player's physics (#53; traffic strictly on roads and rules, police may cut grass in pursuit but never water), bots drive like players (#54), roads at any angle (#55), curves + freeways (#56), turned buildings (#57), water of any shape (#58), editor road/area tools (#59), OSM import (#60).
- Georgi (Dec 5): real-city support first, then rebuild Midtown as a real LA district from OSM (invented "Sunset Basin" layout dropped); every real-city feature must reach all systems (AI, physics, minimap, editor, missions, multiplayer, render).

## /channel_private/midtown-la-rebuild.md (Metro Rush 99, Dec 6)

- #61: Midtown is real downtown LA from OSM; old city kept hidden as `midtown-classic` (test fixture); mission ids unchanged. Recipe: `bun run osm:import data/osm/la-downtown.json --id midtown ...` then `data/tools/design.ts` (local, git-ignored). Extract also in project files `osm/la-downtown.json`.
- #62: level `revision`; time-trial records keyed `<id>.r<rev>`; bump on layout rebuilds.

## /channel_private/phase4-graphics-sound.md (Metro Rush 99, Dec 6)

- #63 shadows, sky/lights/weather/post + quality tiers, car meshes, mixer/3D sound/engine voices/radio, `AGENTS.md`. Sound levels balanced offline; nobody has listened yet (ask Georgi for ear feedback). Extras #64 smaller image, #65 roads past edge, #66/#67 sim to `packages/sim` (`@metro/sim`).

## /channel_private/phase5-content.md (Metro Rush 99, Dec 6)

- #68 16 cars, classes compact/sport/heavy/special, class races; #69 mission kinds delivery/escape/stunt/tail (tuning not play-tested); #70 pedestrian body types and crowds; #71 Chicago Loop from OSM (`scripts/levels/chicagoDesign.ts`); #72 rooms tied to a city. Rule: run the full tests before every push so no branch commit is red.

## /channel_private/phase6-pwa.md (Metro Rush 99, Dec 6)

- #73 install (manifest, icons, Install button), #74 offline service worker, #75 offline run outbox, #76 level packs from the server. 6.5 verdict: no native wrapper now (iOS limits; stores only via Capacitor/TWA/Electron).

## /channel_private/server-hosting.md (Metro Rush 99, Dec 7)

- Georgi wants a Cloudflare Tunnel for friend play-tests (done, #78, `bun run tunnel`, needs cloudflared installed on his PC, first real run untested) and then a FREE cloud host. Researched: Fly.io (recommended; $5/month usage credit with card, no hard cap), Oracle Always Free, Koyeb free, Render free. Decision card posted, never answered. Ask before creating any account-bound resources.
- Georgi: WebRTC direct links off by default, display-only, TURN optional, player toggle, ship before the host (#79). Both merged to `dev` Dec 7 (8134803), not released to `main`.

## /channel_private/hud-polish-2026-12.md (Metro Rush 99, Dec 10)

- Polish ask: analog speedo + tacho, optional manual gearbox with over-rev damage, pedestrian AI, city/roads/signals, 3D garage/tuning/repair. Rule: show a display case with options before implementing. Display case published with 9 picks (A/B/C); suggestions: dial A, gearbox C, over-rev A, gauge A, peds A, signals A, markings A, dressing C, garage A. Status: waiting for picks (never answered; superseded by the Dec 13 direction change).
