# Start here

Project handover for Georgi's racing-game project (Claude project "Metro Rush 99"), written 2026-12-20 by the cloud thread "Write full project handover docs". It lives in meridian-drive because that is the core repository. Every point names its source in brackets; "Unknown" means the sources don't say.

## Repository map

| Repository                                                                    | Role                      | What lives there                                                                                                                                                                             | Folder                                                                                             |
| ----------------------------------------------------------------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| [g-t-georgiev/meridian-drive](https://github.com/g-t-georgiev/meridian-drive) | **core**: active          | Meridian Drive: web-native open-world racer (TypeScript ECS, custom WebGPU renderer, Rust/WASM physics, OSM world, 3D editor, car viewer); owner of the shared car-physics C ABI and formats | [REPOS/meridian-drive](REPOS/meridian-drive/REPO_CONTEXT.md)                                       |
| [g-t-georgiev/metro-rush-ue](https://github.com/g-t-georgiev/metro-rush-ue)   | **unreal**: paused        | Unreal Engine 5 version; so far an engine-free C++ core over Meridian's car-physics C ABI                                                                                                    | [REPOS/metro-rush-ue](REPOS/metro-rush-ue/REPO_CONTEXT.md)                                         |
| [g-t-georgiev/metro-rush-99](https://github.com/g-t-georgiev/metro-rush-99)   | **deprecated**: reference | The original WebGL2 browser game, roadmap phases 1-6 released                                                                                                                                | [REPOS/metro-rush-99](REPOS/metro-rush-99/REPO_CONTEXT.md); also in [REFERENCES.md](REFERENCES.md) |

Roles as set in the agent-handoff project group on Georgi's PC (core, unreal, reference/deprecated) [agent-handoff `list_projects`, 2026-12-20].

## Reading order

1. [MASTER_CONTEXT.md](MASTER_CONTEXT.md): what the project is, goals, constraints, tech stack.
2. [CURRENT_STATE.md](CURRENT_STATE.md), [NEXT_ACTIONS.md](NEXT_ACTIONS.md) and [OPEN_QUESTIONS.md](OPEN_QUESTIONS.md): what happens now and what waits on Georgi.
3. [REPOS/meridian-drive/](REPOS/meridian-drive/REPO_CONTEXT.md): REPO_CONTEXT, CURRENT_STATE, NEXT_ACTIONS, then ARCHITECTURE, INSTRUCTIONS, DECISIONS, MEMORY, GIT_STATE.
4. [PROJECT_INSTRUCTIONS.md](PROJECT_INSTRUCTIONS.md) and [GLOBAL_DECISIONS.md](GLOBAL_DECISIONS.md): rules and decisions for every repo.
5. [CROSS_THREAD_DEPENDENCIES.md](CROSS_THREAD_DEPENDENCIES.md): cross-repo contracts (C ABI, coordinates, car format, Unreal export).
6. [MASTER_ROADMAP.md](MASTER_ROADMAP.md): milestones per repository.
7. [THREAD_REGISTRY.md](THREAD_REGISTRY.md) and [THREAD_HANDOVERS.md](THREAD_HANDOVERS.md): who did what, per thread.
8. [REPOS/metro-rush-ue/](REPOS/metro-rush-ue/REPO_CONTEXT.md), then [REPOS/metro-rush-99/](REPOS/metro-rush-99/REPO_CONTEXT.md) only if needed.
9. [PROJECT_MEMORY.md](PROJECT_MEMORY.md) and [REFERENCES.md](REFERENCES.md): background, and everything that was only read.
10. [../MIGRATION_NOTES.md](../MIGRATION_NOTES.md): how this handover was made and what it could not see.
