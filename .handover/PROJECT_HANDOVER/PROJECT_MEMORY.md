# Project memory

The project's agent memory lives in the Claude project "Metro Rush 99", folder `/channel_private/` (an index `MEMORY.md` plus one file per subject). Every thread and the coordinator read and write it. Below, each file is condensed faithfully (facts and decisions kept, chatter dropped), as read on 2026-12-20. Local Windows paths are written as `%USERPROFILE%\...`; personal details unrelated to the project are left out. Where the memory and Git disagree, Git wins and the note says so.

Other note stores:

- **Local Claude Code memory on Georgi's PC** for the meridian-drive folder holds `MEMORY.md`, `ci-waiting.md` and `renderer-core-progress.md` [agent-handoff `list_projects`, 2026-12-20]. Their contents could not be read from this cloud thread (see [THREAD_REGISTRY.md](THREAD_REGISTRY.md) "Could not retrieve").
- **Plan and analysis documents** (claude.ai artifacts, readable only from Georgi's account): Metro Rush audit and ECS refactor plan `https://claude.ai/artifact/Cj7ZdW3x4TkvJMMZwpwDm2`; Metro Rush engine roadmap `https://claude.ai/artifact/9RqU3suXeSNqLmBhXzsADW`; AAA analysis `https://claude.ai/artifact/MX62T3XSjSqbTf2H2gLk3Y`; Unreal game target and slice plan `https://claude.ai/artifact/XMj7Jyjf5HE5cxi6gL5zph`; Meridian Drive architecture and roadmap `https://claude.ai/artifact/RYZdwyszurRpMh1ub9W3ut`; HUD polish display case `https://claude.ai/artifact/Dpf33zPpyTb4VwZdYsjuUc`; LA map sketch "Sunset Basin" (dropped) `https://claude.ai/artifact/1XvcTynczkGa2vF99foHJf` [memory files below].
- **Repository docs that act as memory:** meridian-drive `docs/dev-guide/` (phase-by-phase features and how to test them; every feature PR must update it) and `docs/*.md` [meridian-drive `README.md`].
- **Shared project files folder** (Claude project): OSM extracts `osm/la-downtown.json`, `osm/chicago-loop.json`; UE sample export `web-racer/ue-sample-la-downtown/`; rulesets `meridian-drive/ruleset-{dev,main}.json`, `metro-rush-ue/ruleset-{dev,main}.json`; UE physics notes `metro-rush-ue/notes/ue-physics-for-meridian.md`; screenshots [project file listing, 2026-12-20].

## /channel_private/MEMORY.md (index and running log)

- Branching: feature branches from `dev`, PRs into `dev`; Georgi merges `dev`→`main`. Branch names `type/short-desc`.
- Conventions (Georgi, Dec 5): PR titles in Conventional Commits style so the title doubles as the merge commit message; commits in Conventional Commits; review comments in Conventional Comments (`suggestion:`, `issue (blocking):`).
- Never force-push or rewrite `main`/`dev` (Georgi declined a history rewrite Dec 5; old PR titles #1-#48 were retitled instead).
- Keep Georgi's local clones synced fast-forward-only after merges (`%USERPROFILE%\Desktop\Github\metro-rush-99`, `...\meridian-drive`). Pac-Man reference project (local only): `%USERPROFILE%\Desktop\Github\pacman`.
- Metro Rush 99 history: audit plan done and released (#21, Dec 1); leftovers #24-#26 released #27; Dec 5 play-test batch; phase 3 done (host not chosen); Midtown rebuilt as real LA (#61) with per-layout best times (#62); phase 4 graphics+sound #63; extras #64-#67 (sim moved to `packages/sim`); phase 5 #68-#71 + rooms per city #72; phase 6 PWA #73-#76; release #77 (Dec 6, main = 75414a0). Server hosting: tunnel #78 and opt-in WebRTC #79 merged Dec 7 to `dev`; host choice still open and wanted LAST.
- Dec 10: HUD/garage/city polish display case published, waiting for Georgi's picks.
- Dec 13: new direction to AAA level, go slowly. Inputs in `%USERPROFILE%\Desktop\metro-rush-99-new`. Unreal chosen (repo metro-rush-ue). Same evening a separate parallel web-native racer started, named Meridian Drive on Dec 14.
- Dec 16-17: Meridian built out (shared Rust vehicle core also used by UE via C ABI, first-drive slice, 3D editor, data-driven sound); releases v0.1.0, v0.2.0, v0.3.0 on Dec 17. Batch C, D details as in meridian files below.
- Georgi's Dec 17 rules: while a PR's CI runs, start the next step locally if it can't break anything; open the next PR early only if unrelated; poll CI sparingly. CI on `dev`/`main` must finish for every merge commit (meridian #60).
- Traffic rule: real, collidable, seeded traffic in street races (NFS-like); circuits on normal roads without traffic for now; future dedicated tracks never have civilian traffic.
- Pedestrian rules: realistic dodge mix by time-to-react and scare; no time = hit; knock-down then get up (severity = time down; car near = flee, far = calm); bystanders scatter, help or confront; varied voice barks. Build complex AI in layers, one PR + tests + sandbox each (L1-L6 done). Same layered approach later for police.
- Voice audio: synthetic placeholders now; later CC0 clips (list + licences shown for approval first); long run own/commissioned recordings.
- Art: Georgi models cars in Blender later; Coupe Proto-7 (code-generated in the separate car-showcase session) is the hero car now. Car budgets and livery rule: see meridian-dec18 below.
- Dec 19: car-graphics batch merged; dev CI fixed (#86); dev guide (#87), doc fixes + `?perf` (#88), CI speedups (#89, #90). Waiting on Georgi's play-test of the preview, then v0.4.0 on his word. Player manual postponed; in-game hints preferred.
- Dec 20: this handover thread writes `.handover/` in meridian-drive on `docs/project-handover`, PR into `dev`, not merged.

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

## /channel_private/aaa-direction-2026-12.md (Dec 13-17)

- Analysis of the AI Studio ZIP (based on metro-rush-99 `main` 75414a0): phase 1 mostly scaffolding, phase 2 partly real; never merge the ZIP wholesale.
- Engine discussion: recommended Unity 6 for consoles + web; Georgi chose **Unreal Engine 5** (Dec 13 17:22 UTC), browser build dropped, NFS focus with GT-style presentation, Windows only for now, first map from Midtown/LA data, Meshy for placeholder art. Repo `g-t-georgiev/metro-rush-ue` (public): MIT #1, `sync-dev.yml` #2/#3 with a deploy key secret `SYNC_DEV_DEPLOY_KEY` (value not recorded anywhere here); rulesets protect-dev/protect-main applied by Georgi.
- Shared with Meridian: the OSM/elevation importer with a `--ue` export (cm, Z up; later X south / Y west), car spec JSON + glTF naming (`wheel_FL`.. at hub pivots), content JSON + JSON Schema, audio layout. UE repo only takes generated files.
- Dec 16: UE uses Meridian's Rust vehicle model via `crates/vehicle-ffi` C ABI (forces-only, two-phase wheel contacts, no globals, `abi_version`, MSVC DLL). metro-rush-ue #4 merged: engine-free plugin core pinned to tag `vehicle-ffi-v1.0.0` (12a83a5). Unreal-side glue waits until Unreal is installed on Georgi's new PC. Meridian FFI is now ABI 1.3 (additive); ask for a new tag when UE glue starts.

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

## /channel_private/github-actions-storage.md (Dec 17)

- Actions storage warning came from Georgi's private repos (outside project scope), not the three public repos. meridian-drive #67 cut smoke-test artifact retention to 2 days; 117 old artifacts deleted.

## /channel_private/georgi-local-machine.md

- Folder tools see the Windows clones through a Linux mount with no GitHub network and CRLF files: read status with `git -c core.autocrlf=true`. To fetch or fast-forward, use a Remote Control session in the clone (Georgi's own credentials), `--ff-only` only. Overpass must be fetched on the PC with `curl.exe` and a generic User-Agent. A Remote Control push needs Georgi's explicit OK.
