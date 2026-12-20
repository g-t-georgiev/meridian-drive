# Thread handover: Cut GitHub Actions storage usage

Repos: meridian-drive (worked), metro-rush-99 (reference), metro-rush-ue (reference)

Thread: "Cut GitHub Actions storage usage" (cloud, Dec 17 2026, 4 messages plus status cards, resolved). Repositories: all three (cleanup in meridian-drive). Read in full [thread messages 2026-12-17 18:51-19:01 UTC].

## 1. Objective

Respond to GitHub's "0.45 of 0.5 GB Actions storage used" email [project chat, Georgi 2026-12-17 18:48 UTC].

## 2. Investigated and discovered

metro-rush-99, metro-rush-ue and meridian-drive are public, so their storage is not billed; the likely source is Georgi's private repositories, outside this project's scope. Only meridian-drive had artifacts (smoke-test screenshots, 90-day retention) [thread, 18:54 UTC].

## 3. Reasoning and decisions

Shorten retention to 2 days; leave the Pages artifact (expires after 1 day) alone [thread, 18:54 UTC].

## 4. Files created, modified or deleted

meridian-drive `.github/workflows/ci.yml`: `retention-days: 2` on the smoke-test artifact [PR #67].

## 5. Git branch and commits

### meridian-drive

`ci/artifact-retention`, PR #67, merged Dec 17 19:01 UTC; 117 old artifacts deleted through the API [GitHub PR list; thread].

### metro-rush-99

None (only checked for artifacts: none found).

### metro-rush-ue

None (only checked for artifacts: none found).

## 6. Implemented and verified

117 old artifacts deleted (~35 MB → ~8 MB); no releases, tags or caches touched [thread, 18:54 UTC].

## 7. Bugs and blockers

Private repos not reachable from the project [thread].

## 8. Rejected approaches

None.

## 9. Remaining work

Georgi can check per-repo usage at github.com/settings/billing/usage and set a $0 Actions budget [thread, 18:54 UTC].

## 10. Exact next steps

None unless Georgi adds the private repo that uses the storage.

## 11. Dependencies on other threads

None.

## 12. What the coordinator must know

Keep new CI artifacts short-lived [memory: github-actions-storage.md].
