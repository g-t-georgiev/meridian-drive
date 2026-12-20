# Thread handover: Set up tunnel and free server host

Repos: metro-rush-99 (worked)

Thread: "Set up tunnel and free server host" (cloud, Dec 7 2026, 16 messages, resolved Dec 13 by the coordinator). Repository: metro-rush-99. Read almost in full [thread messages 2026-12-07 16:43-18:29 UTC].

## 1. Objective

A Cloudflare Tunnel for play-tests with friends from Georgi's PC, then a free cloud host (pay only if traffic grows) [thread root]. Added mid-thread: make WebRTC direct links opt-in, display-only, with TURN, shipped before the host choice [thread, coordinator relay 16:52 UTC].

## 2. Investigated and discovered

- Free hosts (Dec 2026): Fly.io (runs the Docker image, always on, 1 GB volume, ~$3.50 of the $5 monthly usage credit, card needed, pay-as-you-go above), Oracle Always Free (Arm VM, reclaim when idle, card + phone), Koyeb free (sleeps, no disk); Render free and Cloudflare Workers left out [thread, 16:49-16:50 UTC; memory: server-hosting.md].
- Bug: if every player in a room was linked directly, the server stopped getting their car states and races never saw checkpoints; fixed in #79 [thread, 17:01 UTC].

## 3. Reasoning and decisions

- Tunnel: quick trycloudflare tunnel, no account; server on `HOST=127.0.0.1`, `TRUST_PROXY=1` [memory: server-hosting.md].
- WebRTC: off by default, Net/DB checkbox with an IP-sharing warning, server always gets every state and decides races; TURN via `ICE_SERVERS` or `CLOUDFLARE_TURN_KEY_ID`/`_TOKEN` env vars (names only; no values recorded) [thread, 17:01 UTC].
- Host: Fly.io recommended; decision card posted, never answered; ask before creating account-bound resources [thread, 16:49 UTC].

## 4. Files created, modified or deleted

`scripts/tunnel.ts`, `scripts/tunnel/args.ts`, `docs/play-test-tunnel.md`, `apps/server/src/config.ts` (HOST, ICE), `apps/server/src/iceServers.ts`, `createAppServer.ts`, `src/network/RealtimeClient.ts`, `sessionParams.ts`, `NetPreference` [metro-rush-99 `AGENTS.md`; thread].

## 5. Git branch and commits

### metro-rush-99

`feat/cloudflare-tunnel` PR #78 (merged 18:25 UTC), `feat/webrtc-opt-in` PR #79 (merged 18:28 UTC, `dev` 8134803). Not released to `main` [GitHub PR list].

## 6. Implemented and verified

585 → 593 tests pass; tunnel tested only with a stand-in `cloudflared` (the cloud can't reach Cloudflare); WebRTC tested in real Chromium tabs (two linked, a third on WebSocket) [thread, 16:49-18:26 UTC].

## 7. Bugs and blockers

#78/#79 conflicts in `config.ts` and `createAppServer.ts`, resolved by merging `dev` into #79 [thread, 18:27 UTC]. Host choice blocked on Georgi.

## 8. Rejected approaches

Render free (sleeps, wipes disk), Cloudflare Workers (server rewrite); WebRTC on by default [thread, 16:49 UTC].

## 9. Remaining work

Pick the host (wanted last); first real tunnel run on Georgi's PC (`winget install --id Cloudflare.cloudflared`, then `bun run tunnel`); release #78/#79 to `main` [thread, 18:21 UTC; memory: server-hosting.md].

## 10. Exact next steps

1. Ask Georgi which host (Fly.io recommended) once he wants Metro Rush online. 2. With his OK and his account, deploy the existing Docker image with a volume on `/data`. 3. Open a `dev`→`main` release PR for #78/#79.

## 11. Dependencies on other threads

None active. The HUD polish thread was started while this one waited [project chat 2026-12-10 19:06 UTC].

## 12. What the coordinator must know

Georgi later asked whether metro-rush-99 still matters (marked reference/deprecated on his PC); confirm before spending effort here [agent-handoff `list_projects`].
