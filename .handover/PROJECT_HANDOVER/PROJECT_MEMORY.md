# Project memory

The project's agent memory lives in the Claude project "Metro Rush 99", folder `/channel_private/` (an index `MEMORY.md` plus one file per subject), read and written by every thread and the coordinator. Here: the index and the cross-repo files, condensed faithfully as read on 2026-12-20. The files about one repository are condensed in that repository's folder: [meridian-drive](REPOS/meridian-drive/MEMORY.md) (`web-racer-2026-12.md`, `meridian-dec16.md`, `meridian-dec18.md`), [metro-rush-99](REPOS/metro-rush-99/MEMORY.md) (`branching-ci-previews`, `code-audit`, `engine-roadmap`, `playtest-batch`, `midtown-la-rebuild`, `phase4`-`phase6`, `server-hosting`, `hud-polish`), [metro-rush-ue](REPOS/metro-rush-ue/MEMORY.md) (`aaa-direction-2026-12.md`). Local Windows paths are written as `%USERPROFILE%\...`; personal details unrelated to the project are left out.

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

## /channel_private/github-actions-storage.md (Dec 17, all repos)

- Actions storage warning came from Georgi's private repos (outside project scope), not the three public repos. meridian-drive #67 cut smoke-test artifact retention to 2 days; 117 old artifacts deleted.

## /channel_private/georgi-local-machine.md (all repos)

- Folder tools see the Windows clones through a Linux mount with no GitHub network and CRLF files: read status with `git -c core.autocrlf=true`. To fetch or fast-forward, use a Remote Control session in the clone (Georgi's own credentials), `--ff-only` only. Overpass must be fetched on the PC with `curl.exe` and a generic User-Agent. A Remote Control push needs Georgi's explicit OK.
