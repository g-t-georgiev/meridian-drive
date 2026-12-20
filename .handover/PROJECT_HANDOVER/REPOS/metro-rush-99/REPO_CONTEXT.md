# metro-rush-99: repo context

Part of the project handover; project-wide files are one level up in [PROJECT_HANDOVER](../../START_HERE.md). Sources in brackets.

## What lives here

- **What it is:** Metro Rush 99, an original open-world arcade city racer (custom vanilla WebGL2 + strict TypeScript, React UI) inspired by 1999 city racers, with a level editor, headless sim, server-run multiplayer, time trials, PWA, and real LA (Midtown) and Chicago Loop maps from OpenStreetMap [metro-rush-99 `AGENTS.md`].
- **What lives here:** `src/` client, `packages/sim`, `packages/shared`, `packages/content`, `packages/storage`, `apps/server`, `content/`, `scripts/`, `tests/`, `Dockerfile`, CI and per-branch Pages previews [metro-rush-99 tree].
- **Status:** roadmap phases 1-6 released to `main` (#77, Dec 6); tunnel + opt-in WebRTC on `dev` only; server host never chosen; no work since Dec 10 [GitHub; memory: MEMORY.md].
- **Local clone:** `%USERPROFILE%\Desktop\Github\metro-rush-99` [memory: MEMORY.md].

## Role in the project

- **Role:** deprecated (history only). The original game; Georgi named it deprecated [Georgi, this thread, 2026-12-20 02:32 UTC], and his agent-handoff group marks the folder "reference/deprecated" [agent-handoff `list_projects`]. It is also listed in [REFERENCES.md](../../REFERENCES.md).
- **Threads that worked here:** Set up branching, CI and branch preview page; Close drawbridge gap, add honking, expand cars; Build data-driven content and level builder; Fix police cars stuck in buildings; Make the game an installable offline PWA; Set up tunnel and free server host [THREAD_REGISTRY.md].
