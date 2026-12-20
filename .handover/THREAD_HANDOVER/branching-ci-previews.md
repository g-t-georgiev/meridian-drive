# Thread handover: Set up branching, CI and branch preview page

Repos: metro-rush-99 (worked)

Thread: "Set up branching, CI and branch preview page" (cloud, Dec 1 2026, resolved). Repository: metro-rush-99. Read in full for this handover [thread messages 2026-12-01 14:11-15:12 UTC].

## 1. Objective

Create `dev` from `main` with feature branches off `dev`; add a CI workflow and a GitHub Pages landing page listing every active branch (last commit message, hash, time), each opening that branch's game build [thread root, Georgi, 2026-12-01 14:11 UTC].

## 2. Investigated and discovered

- The repo's build setup and an outdated `bun.lock` that would have failed CI [thread, 14:14 UTC].
- Preview builds tried to open `wss://…github.io/ws` (no backend on Pages) and the favicon 404'd under the branch path [project chat, Georgi 15:07 UTC].

## 3. Reasoning and decisions

- `pages.yml` is triggered by `workflow_run` of CI so it runs from `main`'s copy; this lets any branch deploy without loosening the `github-pages` environment protection, but previews only start once the file reaches `main` [thread, 14:14 UTC; memory: branching-ci-previews.md].
- Preview builds are marked as having no server: no socket, SQLite storage option hidden, HUD shows `WS: offline` [thread, 15:09 UTC].

## 4. Files created, modified or deleted

- `.github/workflows/ci.yml`: install, type check, build on pushes and PRs into `dev`/`main`.
- `.github/workflows/pages.yml`: per-branch builds under `/b/<slug>/` with a landing page.
- `bun.lock`: refreshed.
- Game icon/favicon and offline preview flag (PR #3; exact paths not re-read). [thread; PRs #1, #3]

## 5. Git branch and commits

### metro-rush-99

Branch `claude/project-thread-068anl`; PR #1 (ci: add CI and per-branch GitHub Pages previews) and PR #3 (ci: keep branch previews offline and add a favicon) into `dev`; #2 and #4 were the `dev`→`main` releases [GitHub PR list].

## 6. Implemented and verified

Built `main` and `dev` locally, opened the landing page at desktop and phone widths, drove a build headless with no errors; Pages deploy from `main` succeeded at 14:40 UTC; after #3, a preview ran 8 s with no socket attempts or failed requests [thread, 14:14-15:09 UTC].

## 7. Bugs and blockers

- Cloud session could not change Pages Source (Georgi set "GitHub Actions") or delete the merged branch (Georgi did) [thread, 14:14, 14:42 UTC].

## 8. Rejected approaches

A push-triggered Pages workflow per branch (would need looser environment protection) [memory: branching-ci-previews.md].

## 9. Remaining work

None in this thread. Later, `sync-dev.yml` (PR #22/#23) was added by the audit thread [memory: branching-ci-previews.md].

## 10. Exact next steps

None. For metro-rush-99, previews live at <https://g-t-georgiev.github.io/metro-rush-99/>.

## 11. Dependencies on other threads

Every later metro-rush-99 thread uses this CI and preview setup.

## 12. What the coordinator must know

The same branch model (`main` ← `dev` ← `type/short-desc`, sync-dev after releases) was copied to metro-rush-ue and meridian-drive [memory: aaa-direction-2026-12.md, web-racer-2026-12.md].
