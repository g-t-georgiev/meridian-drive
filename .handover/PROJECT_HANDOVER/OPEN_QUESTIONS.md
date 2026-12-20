# Open questions

## Open questions

| Question                                                                                                                 | Who answers                             | What it blocks                                              | Source                                                                |
| ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------- | ----------------------------------------------------------- | --------------------------------------------------------------------- |
| Does the Meridian preview pass the slice gate (60 fps PC, 30 fps phone, handling feel, <50 MB first download)?           | Georgi (play-test)                      | v0.4.0 release and the next phase                           | memory: MEMORY.md Dec 19; thread: Plan web-native racer, 2026-12-19   |
| Cut v0.4.0 (`dev`→`main`) after the play-test?                                                                           | Georgi                                  | Release                                                     | same                                                                  |
| Which phase comes after the gate? Claude suggested growing the world and deeper driving before multiplayer               | Georgi                                  | Next Meridian batch                                         | memory: MEMORY.md Dec 19                                              |
| WebGL2 fallback: build it or stay WebGPU-only? Decided "after the slice"                                                 | Georgi                                  | Platform reach (older browsers)                             | memory: web-racer-2026-12.md Dec 16                                   |
| Do the Blender add-on buttons work on a real scene?                                                                      | Georgi (testing in Blender)             | Confidence in the car pipeline before he models his own car | memory: meridian-dec18.md                                             |
| Restyle the Coupe Proto-7's GR86-like signature features before shipping?                                                | Georgi                                  | Final look of the hero car                                  | memory: MEMORY.md Dec 18, meridian-dec18.md                           |
| Which free host for the Metro Rush server (Fly.io recommended, Oracle, Koyeb)?                                           | Georgi (card from Dec 7 never answered) | Online multiplayer of metro-rush-99 outside the tunnel      | memory: server-hosting.md; thread: Set up tunnel and free server host |
| HUD/garage/city polish picks (9 picks A/B/C)                                                                             | Georgi                                  | That polish pass in metro-rush-99 (likely superseded)       | memory: hud-polish-2026-12.md                                         |
| When is Unreal installed on the new PC, and which vehicle-ffi tag should UE pin next (1.3)?                              | Georgi; then the UE thread              | All Unreal work after #4                                    | memory: aaa-direction-2026-12.md                                      |
| Sound editor app: when?                                                                                                  | Georgi                                  | Planned tool (`apps/sound-editor`)                          | meridian-drive `README.md` Tools table                                |
| Delete the unmerged `docs/perf-backlog` branch or merge its note?                                                        | Georgi                                  | Nothing (tidy-up)                                           | GitHub branches; PR #85 closed                                        |
| Delete stale local branches in the metro-rush-99 clone (`claude/project-thread-fqos80`, `claude/project-thread-vttjjh`)? | Georgi                                  | Nothing (tidy-up)                                           | local clone `git branch -avv`                                         |

## Blockers

- **Meridian Drive:** nothing technical blocks; work is paused until Georgi's play-test and his word on v0.4.0. Unblock: Georgi opens <https://g-t-georgiev.github.io/meridian-drive/?perf> on PC and phone and reports [thread: Plan web-native racer, 2026-12-19 18:22 UTC].
- **metro-rush-ue:** blocked on Unreal Engine 5.9 not being installed (new PC). Unblock: install UE 5.9 + Visual Studio with C++ game development, then resume the UE thread [memory: aaa-direction-2026-12.md; metro-rush-ue `README.md`].
- **metro-rush-99 hosting:** blocked on the host choice and on Georgi creating any account (agents must ask before creating account-bound resources) [memory: server-hosting.md].
- **Agent limits seen in this project:** cloud sessions cannot change repository settings, rulesets, secrets, deploy keys or Pages settings (403), cannot create tags or delete refs through the proxy, and cannot reach the Overpass API; those steps go through Georgi or a Remote Control session on his PC with his OK [memory: web-racer-2026-12.md, midtown-la-rebuild.md, georgi-local-machine.md].

## Answered since the first version

- Is metro-rush-99 still developed? No: Georgi declared it deprecated; metro-rush-ue is the Unreal repo and meridian-drive the core [Georgi, this thread, 2026-12-20 02:32 UTC].
