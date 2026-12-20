# Git state

Read-only commands only (`git status -sb`, `git branch -avv`, `git log -1`, `git rev-list --left-right --count`, `git ls-remote --heads`), run on 2026-12-20 ~01:40 UTC in two places: Georgi's local clones (read through a read-only folder mount; `git -c core.autocrlf=true` because the Windows checkout is CRLF) and fresh cloud clones of GitHub. Local remote-tracking refs are as of each clone's last fetch.

## meridian-drive

- Local clone: `%USERPROFILE%\Desktop\Github\meridian-drive`
- Current branch: `dev`, tracking `origin/dev`, up to date (0 ahead, 0 behind).
- HEAD: `f582cb49eb40b317e6a893e6d9d0c3927684c1f2` perf(car-viewer): the smoke test's shots cross from the page as bytes, and our studio set is half size (#90)
- Local branches: `dev` f582cb4 [origin/dev]; `main` 6cf3ce5 [origin/main].
- Remote branches (GitHub): `dev` f582cb4, `main` 6cf3ce5 (`6cf3ce54718bbb09226748bb42cc81c73be611ae`, chore(release): v0.3.0 …), `docs/perf-backlog` 2b47968 (PR #85 closed unmerged). After this handover is pushed: also `docs/project-handover`.
- `main` vs `dev`: `dev` is 23 commits ahead of `main`, 0 behind.
- Tags: `v0.1.0`, `v0.2.0`, `v0.3.0`, `vehicle-ffi-v1.0.0`, `world-hollywood-v1`, `world-hollywood-v2`, `world-hollywood-v3`.
- Uncommitted changes: 0. Stashes: 0.

## metro-rush-99

- Local clone: `%USERPROFILE%\Desktop\Github\metro-rush-99`
- Current branch: `dev`, tracking `origin/dev`, up to date.
- HEAD: `8134803d49e51d73875be803647530c578c76aac` feat(net): opt-in direct WebRTC links, server-authoritative, with TURN relay
- Local branches: `dev` 8134803 [origin/dev]; `main` 75414a0 [origin/main]; `claude/project-thread-fqos80` 0d78cdd [upstream gone]; `claude/project-thread-vttjjh` 4e9def9 (no upstream shown).
- Remote branches (GitHub): `dev` 8134803, `main` 75414a0 (`75414a0c3c59675b3956e7eee4d085c426a86a5c`, chore(release): release roadmap phases 1-6 (#28-#76)). The local clone still lists stale `origin/chore/smaller-server-image` and `origin/feat/pedestrian-variety`, which no longer exist on GitHub (needs `git fetch --prune`).
- `main` vs `dev`: `dev` 6 commits ahead, 0 behind.
- Tags: none.
- Uncommitted changes: 0. Stashes: 0.

## metro-rush-ue

- Local clone: `%USERPROFILE%\Desktop\Github\metro-rush-ue`
- Current branch: `dev`, tracking `origin/dev`, up to date.
- HEAD: `995bb23df58c79159a585e8cfdd2907ad851ce1c` feat(vehicle): add the engine-free core of the MeridianVehicle plugin (#4)
- Local branches: `dev` 995bb23 [origin/dev]; `main` c0bf0da [origin/main].
- Remote branches (GitHub): `dev` 995bb23, `main` c0bf0da (`c0bf0daa5a5cc6d06b6cb1c21d851a7a91ecc57c`, chore: initial repository setup for the Unreal project).
- `main` vs `dev`: `dev` 4 commits ahead, 0 behind.
- Tags: none.
- Uncommitted changes: 0. Stashes: 0.

## Open pull requests

None in any of the three repositories before this handover's PR [GitHub API `pulls?state=open`, 2026-12-20].
