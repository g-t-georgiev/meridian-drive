# metro-rush-99: architecture

Part of the project handover; project-wide files are one level up in [PROJECT_HANDOVER](../../START_HERE.md). Sources in brackets.

`AGENTS.md` (copied in [INSTRUCTIONS.md](INSTRUCTIONS.md)) is the full architecture description; this is the summary.

## Components

- `src/engine` vanilla WebGL2 renderer, physics, audio, particles, input; `src/ecs` data-only ECS with phased fixed systems; `packages/sim` (`@metro/sim`) headless simulation (city bake, missions, vehicles, AI); `src/game` client (`GameWorld`, `GameHost`, event bus); `src/ui`, `src/hooks` React HUD via game events; `src/editor` level editor at `/editor/` (2D plan + 3D preview + OSM import); `src/pwa` install/offline; `packages/shared`, `packages/content` (zod formats), `packages/storage`; `apps/server` Express + WebSocket hub, server-run races, optional server authority, leaderboards/ghosts, level packs; `content/` JSON catalog, levels (Midtown LA, Chicago Loop, hidden Midtown Classic), themes, sounds, stations; `scripts/` dev:mp, tunnel, OSM import.

## Data flow

Level JSON → `cityBake` (no GPU) → `CitySim` + visuals; `Simulation` stepped from player inputs; React reads only through hooks on `GameHost.events`; the server relays car states, runs races and optional server authority over WebSocket; WebRTC links are optional and display-only; time trials are re-driven by the server from recorded inputs [metro-rush-99 `AGENTS.md`].

## Build, test and deploy

`bun install`, `bun run test`, `npm run lint` (tsc), `npm run build`, `bun run content:build`, `bun run dev:mp`, `bun run tunnel`, `bun run osm:import`, `docker build -t metro-rush-99 .`. CI `ci.yml` (type check, test, build, image job), `pages.yml` per-branch previews at <https://g-t-georgiev.github.io/metro-rush-99/> (runs from `main`'s copy via `workflow_run`), `sync-dev.yml`. No hosted server [metro-rush-99 `AGENTS.md`, `.github/workflows/`; memory: branching-ci-previews.md, server-hosting.md].

## Conventions

Feature branches `type/short-desc` off `dev` (from roadmap 3.7 on; earlier `claude/project-thread-*`), Conventional Commits titles, Georgi merges `dev`→`main`; strict TypeScript; 100% original IP; vanilla WebGL2 only; run the full tests before every push [metro-rush-99 `AGENTS.md`; memory: MEMORY.md, phase5-content.md].
