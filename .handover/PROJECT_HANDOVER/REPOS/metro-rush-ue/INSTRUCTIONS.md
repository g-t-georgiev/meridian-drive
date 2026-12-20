# metro-rush-ue: instructions

Part of the project handover; project-wide files are one level up in [PROJECT_HANDOVER](../../START_HERE.md). Sources in brackets.

No `CLAUDE.md`, `AGENTS.md` or similar file. The README's branch rules are the standing instructions.

## `README.md` → "Branches" (verbatim)

#### Branches

`main` holds released milestones, `dev` is the integration branch, and work
happens on `type/short-desc` feature branches (for example `feat/race-mode`)
merged into `dev` by pull request. Commits and PR titles follow Conventional
Commits.

## Other rules

- Merge strategy: feature → `dev` squash, `dev` → `main` merge commit, no rebase; auto-delete branches; rulesets protect-dev/protect-main (0 approvals, resolve conversations) applied by Georgi [memory: aaa-direction-2026-12.md].
- Commit generated output only; the tools and formats live in meridian-drive [memory: aaa-direction-2026-12.md].
- Placeholder Meshy models (CC BY 4.0) must be credited in `CREDITS.md` as they are added [metro-rush-ue `README.md`].
