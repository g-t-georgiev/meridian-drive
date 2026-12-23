---
name: conventional-commits
description: Stage changes and create Git commits following the Conventional Commits 1.0.0 specification. Use when the user asks to commit changes, split commits, or draft commit messages.
argument-hint: "[optional scope or commit hint]"
allowed-tools: Bash(git status *), Bash(git diff *), Bash(git log *), Bash(git add *), Bash(git commit *), Read, Grep
---

# Conventional Commits for Claude Code

Additional user context or hint: `$ARGUMENTS`

## 1. Inspect Repository Context

Run these checks before drafting any commit:

1. `git status --short` and `git diff --staged` (if empty, inspect unstaged changes via `git diff`).
2. `git log -n 8 --oneline` to match existing scope names and style in this repo.
3. Read `CLAUDE.md` if present to respect repository-specific commit or co-author rules.

## 2. Group Into Atomic Commits

- Split unrelated changes (e.g., `feat` vs. `refactor`, tests vs. implementation) into separate commits.
- Stage specific files or hunks (`git add <path>`). Never stage `.env`, credentials, or build artifacts.

## 3. Format Commit Message

Follow `<type>[optional (scope)][optional !]: <description>`:

- **Types:** `feat` (MINOR), `fix` (PATCH), `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`.
- **Header rules:** Imperative mood ("add", not "added"), lowercase first letter, no trailing period, max 72 characters.
- **Breaking changes:** Add `!` before `:` (e.g., `feat(api)!: remove v1 endpoint`) and include a `BREAKING CHANGE: <reason>` footer.
- **Body (optional):** Blank line after header; explain _what_ changed and _why_.

## 4. Safety & Execution

- Present the proposed commit message(s) and file list for confirmation before running `git commit` unless the user explicitly asked to commit immediately.
- Use a HEREDOC (`git commit -m "$(cat <<'EOF' ... EOF)"`) for multi-line messages.
- Never pass `--no-verify` or `--amend` unless explicitly requested.
