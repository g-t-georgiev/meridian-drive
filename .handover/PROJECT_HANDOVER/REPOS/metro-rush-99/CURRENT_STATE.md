# metro-rush-99: current state

Part of the project handover; project-wide files are one level up in [PROJECT_HANDOVER](../../START_HERE.md). Sources in brackets.

## Done and verified

- Roadmap phases 1-6 and the audit plan released to `main` (#77, 75414a0, Dec 6); CI, unit tests (`bun test`, ~593 tests at #79) and per-branch Pages previews [GitHub PR list; memory: MEMORY.md; thread: Set up tunnel and free server host]. Police-stuck fix measured in a headless 3-minute chase: cops pinned 64-79% of the time before, ~1% after (#45) [thread: Fix police cars stuck in buildings].
- Tunnel (#78) and opt-in WebRTC (#79) merged to `dev` (8134803), 593 tests pass; not released [GitHub; thread: Set up tunnel and free server host].

## In progress

Nothing. No open PRs; last activity Dec 10 (HUD display case, unanswered) [GitHub; THREAD_REGISTRY.md].

## Broken or unverified

- `bun run tunnel` only tested with a fake `cloudflared` [memory: server-hosting.md].
- Mission-kind tuning (stunt, escape) and phase 4 sound balance never play-tested by ear [memory: phase5-content.md, phase4-graphics-sound.md].
- Multiplayer has no hosted server; level packs need one [memory: server-hosting.md, phase6-pwa.md].
- Stale local refs in Georgi's clone (see [GIT_STATE.md](GIT_STATE.md)).

## Releases

No GitHub releases or tags. Last release PR #77 (Dec 6), `main` = 75414a0; `dev` 6 commits ahead. Nothing waiting: Georgi declared the repo deprecated [Georgi, this thread, 2026-12-20 02:32 UTC]; the host choice only matters if he revives it [GitHub; memory: server-hosting.md].
