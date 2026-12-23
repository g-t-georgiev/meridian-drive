# Rules for coding agents

Set-up, commands and how to contribute are in [README.md](README.md). This file holds the
repository's own rules for the skills in `.claude/skills/` and `.agent/skills/`. Where a skill
says something else, this file wins.

## Branches

- Name branches `type/short-desc`, e.g. `feat/world-import` or `fix/police-stuck`. The type is one
  of the commit types below; use the short forms `feat/` and `fix/`.
- Never use an agent prefix (`claude/`, `ai/`, `codex/`, `cursor/`) or a generated name such as
  `claude/project-thread-*`. If you were started on such a branch, create a properly named one
  before the first push.
- Branch from `dev` and open the pull request into `dev`. Do not push straight to `dev` or `main`.

## Commits

- Follow Conventional Commits. The types are `feat`, `fix`, `docs`, `style`, `refactor`, `perf`,
  `test`, `build`, `ci`, `chore` and `revert`. The commit-msg hook rejects anything else.
- On your own feature branch, commit without asking for confirmation first.
- Pull request titles follow the same format, because the squash merge uses the title as the commit
  message.
- Never rewrite the history of `dev` or `main`.

## Reviews

Write review comments as Conventional Comments, e.g. `issue (blocking): ...` or `suggestion: ...`.
