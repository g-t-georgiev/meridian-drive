# meridian-drive: next actions

Part of the project handover; project-wide files are one level up in [PROJECT_HANDOVER](../../START_HERE.md). Sources in brackets.

## Short term

1. Georgi reviews and merges the handover PR #91 (`docs/project-handover` → `dev`) [this thread].
2. Georgi play-tests <https://g-t-georgiev.github.io/meridian-drive/?perf> on PC and phone (`&quality=low|medium|high`, `&car=coupe`, a race) against the Expected lines in `docs/dev-guide/` [meridian-drive `docs/dev-guide/README.md`].
3. Fix findings as `fix/<short-desc>` PRs into `dev`, each updating `docs/dev-guide/`, merged when green [meridian-drive `README.md`].
4. On Georgi's word: release PR `dev`→`main` (`chore(release): v0.4.0 …`, merge commit), annotated tag `v0.4.0`, GitHub release, fast-forward his local clone [memory: web-racer-2026-12.md].
5. Ask Georgi to try the Blender add-on buttons on a real scene [memory: meridian-dec18.md].
6. Agree the next phase (suggested: grow the world + deeper driving before multiplayer) and show the PR list before pushing [memory: MEMORY.md Dec 19].
7. When the Unreal glue starts: tag `vehicle-ffi` at the current ABI (1.3) for metro-rush-ue [memory: aaa-direction-2026-12.md].
8. Tidy-up on Georgi's OK: delete or merge `docs/perf-backlog`.

## Long term

continuous world beyond Hollywood, other terrains and track racing, OpenDRIVE import, `apps/server` and multiplayer, sound editor app, livery editor, WebGL2 fallback decision, Electron/Capacitor, Georgi's own Blender cars, CC0 then recorded voices, police AI in layers [meridian-drive `README.md`; memory: web-racer-2026-12.md, MEMORY.md].
