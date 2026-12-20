# Next actions

## Short term

1. **Review and merge this handover PR** (meridian-drive, branch `docs/project-handover` → `dev`). Georgi only; the agent was told not to merge [this thread].
2. **Play-test the Meridian preview** (no branch): <https://g-t-georgiev.github.io/meridian-drive/?perf> on PC and phone, add `&quality=low|medium|high`, `&car=coupe`, try a race (R, or `?race=mulholland-drive`); compare with the Expected lines in `docs/dev-guide/`. Report fps, handling and any bugs [meridian-drive `docs/dev-guide/README.md`; thread: Plan web-native racer, 2026-12-19].
3. **Fix what the play-test finds**: feature branches `fix/<short-desc>` off `dev`, one PR each, merge when CI is green, update `docs/dev-guide/` [meridian-drive `README.md`; memory: MEMORY.md].
4. **Cut v0.4.0** on Georgi's word: release PR `dev` → `main` (merge commit), then annotated tag `v0.4.0` and a GitHub release with the notes (batch E, car graphics, dev guide); `sync-dev.yml` fast-forwards `dev`; sync the local clone fast-forward-only [memory: web-racer-2026-12.md release flow].
5. **Ask Georgi to try the Blender add-on buttons** (`tools/blender`, `docs/car-asset-kit.md`) on a real scene [memory: meridian-dec18.md].
6. **Decide the next Meridian phase** with Georgi (suggested: grow the world + deeper driving before multiplayer), then show the PR list before pushing, as done for earlier batches [memory: MEMORY.md Dec 18-19].
7. **Tidy-ups when Georgi agrees:** delete or merge `docs/perf-backlog` (meridian-drive); `git fetch --prune` and delete stale local branches in the metro-rush-99 clone [GIT_STATE.md].

## Long term

- Meridian: continuous LA world beyond Hollywood, other terrains, track racing, OpenDRIVE import; multiplayer with an authoritative server (`apps/server`, still to come) and WebRTC extras; sound editor app; livery editor (layered shapes/decals); WebGL2 fallback decision; Electron and Capacitor builds; police AI built in layers like the pedestrians [meridian-drive `README.md`; memory: web-racer-2026-12.md, MEMORY.md, meridian-dec18.md].
- Art: Georgi's own Blender cars replace the Coupe Proto-7; maybe a credited artist later; ped voices move from synthetic to CC0 (licences approved first) to own recordings [memory: MEMORY.md Dec 17-18].
- Unreal: install UE 5.9 on the new PC, add `MetroRush.uproject`, write the plugin glue against a new vehicle-ffi tag, then the 2-week vertical slice with the LA map from Meridian's `--ue` export [memory: aaa-direction-2026-12.md; metro-rush-ue `README.md`].
- metro-rush-99: pick the free server host last (Fly.io recommended), release #78/#79 to `main` if wanted; otherwise keep it as the design and data reference [memory: server-hosting.md; agent-handoff `list_projects`].
