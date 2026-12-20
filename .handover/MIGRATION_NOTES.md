# Migration notes

How this handover was made, what it rests on, and what a new agent should know before trusting it. Written 2026-12-20 by the cloud thread "Write full project handover docs" in the Claude project "Metro Rush 99".

## Where the handover lives and why

- Repository **meridian-drive**, branch `docs/project-handover` off `dev` (f582cb4), one PR into `dev`, not merged by the agent. Nothing outside `.handover/` was changed [Georgi, this thread, 2026-12-20 01:36 UTC].
- meridian-drive was chosen over metro-rush-99 because Georgi said so, and because the agent-handoff index on his PC groups the three folders as one project with meridian-drive as **core**, metro-rush-99 as **reference/deprecated** and metro-rush-ue as **unreal**.

## Files

- `PROJECT_HANDOVER/` (project-wide): START_HERE, MASTER_CONTEXT, PROJECT_INSTRUCTIONS, PROJECT_MEMORY, GLOBAL_DECISIONS (cross-repo decisions only), THREAD_REGISTRY (grouped by repo, with "Repos written" and "Repos read"), THREAD_HANDOVERS (index), CURRENT_STATE (project-wide summary), MASTER_ROADMAP, CROSS_THREAD_DEPENDENCIES (incl. cross-repo contracts), OPEN_QUESTIONS, NEXT_ACTIONS (short, links to each repo), REFERENCES ("History only (deprecated)" and "Read only"). START_HERE and THREAD_HANDOVERS are extra index files, not required by the prompt.
- `PROJECT_HANDOVER/REPOS/<repo>/` for meridian-drive (core), metro-rush-ue (unreal) and metro-rush-99 (deprecated): REPO_CONTEXT, INSTRUCTIONS, MEMORY, ARCHITECTURE, DECISIONS (local to the repo), CURRENT_STATE, GIT_STATE, NEXT_ACTIONS.
- Restructure (Georgi, 2026-12-20 02:32 UTC, then his final handover prompt at 02:38 UTC): the first version (commit f587166) had project-wide PROJECT_ARCHITECTURE, CURRENT_STATE and GIT_STATE files; their detail moved into the per-repo files, a short project-wide CURRENT_STATE was kept, and decisions D1-D33 were split between GLOBAL_DECISIONS and each repo's DECISIONS (numbers kept). The only new fact is Georgi's statement that metro-rush-99 is deprecated, which answered an open question.
- `THREAD_HANDOVER/`: one file for each of the 10 project threads other than this one.
- This file.

## How much of each thread was read

| Thread                                                            | Handover file                | Basis                                                                                       |
| ----------------------------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------- |
| Set up branching, CI and branch preview page                      | `branching-ci-previews.md`   | Thread read in full                                                                         |
| Fix police cars stuck in buildings                                | `police-stuck-fix.md`        | Thread read almost in full (first 20 entries; the last few sync entries unread)             |
| Set up tunnel and free server host                                | `tunnel-and-server-host.md`  | Thread read almost in full (first 25 entries; one long message truncated)                   |
| Polish HUD dials, garage and city look                            | `hud-polish-display-case.md` | Thread read in full                                                                         |
| Cut GitHub Actions storage usage                                  | `actions-storage-cleanup.md` | Thread read in full                                                                         |
| Plan web-native open-world racing game                            | `meridian-drive-main.md`     | Latest 15 messages read; the rest from project memory, the repo and PR history              |
| Plan AAA direction for Metro Rush                                 | `aaa-direction-unreal.md`    | Latest 10 messages read; the rest from project memory and PR history                        |
| Close drawbridge gap, add honking, expand cars (audit + refactor) | `code-audit-and-refactor.md` | **Summarised only from the project chat, project memory and PR history**; thread not opened |
| Build data-driven content and level builder                       | `data-driven-content.md`     | **Summarised only from the project chat, project memory and PR history**; thread not opened |
| Make the game an installable offline PWA (phases 4-6)             | `phases-4-to-6-pwa.md`       | **Summarised only from the project chat, project memory and PR history**; thread not opened |

The two long threads that were only partly read are covered mostly by project memory, which those threads kept up to date themselves; treat details from memory as the threads' own notes, not as re-verified facts.

## What was checked against primary sources

- Git state of all three repositories (cloud clones of GitHub and Georgi's local clones through a read-only mount), the full PR list of each repository, releases and tags, workflow files, READMEs and docs indexes.
- Commit SHAs quoted for releases and tags were resolved with `git rev-list`.
- Thread titles, dates, resolve state and reply counts from the project's thread list and chat.

## What was left out on purpose

- Secrets: none were seen. Environment variable and secret **names** (`STORAGE_ADMIN_TOKEN`, `SYNC_DEV_DEPLOY_KEY`, `ICE_SERVERS`, `CLOUDFLARE_TURN_KEY_ID`, `CLOUDFLARE_TURN_KEY_TOKEN`) appear because the code and workflows use them; no values.
- Personal data: no email addresses; Windows paths are written with `%USERPROFILE%`; details about Georgi's computer hardware and his usage-limit pauses in memory were dropped.
- The agent platform's system prompt is not copied; the project-level rules it carries (repository scope, PR attribution) are in PROJECT_INSTRUCTIONS.md.

## Caveats for the next agent

- `https://claude.ai/code/session_…` links come from the coordinator and were not verified; project thread links and artifact links open only from Georgi's claude.ai account.
- The machine sessions on Georgi's PC can be read with the agent-handoff tool (`read_session` with the ids in THREAD_REGISTRY.md) if more detail is needed; that was not done here.
- Where memory and Git disagree, Git is newer and wins. Example: memory's early note of car budgets "LOD0 ~60k" was replaced the same day by the 250k LOD0 tiered budget.
