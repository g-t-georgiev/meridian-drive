# Project instructions

Standing instructions that apply to the whole project, as found on 2026-12-20. Each repository's own instructions are copied in its folder: [meridian-drive](REPOS/meridian-drive/INSTRUCTIONS.md) (README "Contributing"), [metro-rush-99](REPOS/metro-rush-99/INSTRUCTIONS.md) (`AGENTS.md` and its spec skill, verbatim), [metro-rush-ue](REPOS/metro-rush-ue/INSTRUCTIONS.md) (README "Branches"). No repository has a `CLAUDE.md`, `GEMINI.md` or `.cursor` rules; only metro-rush-99 has an `AGENTS.md` [`find -maxdepth 3` over the three clones].

## Claude project "Metro Rush 99": project-level instructions

What the project configuration gives every Claude thread [this thread's session context, 2026-12-20]:

- Repositories in scope: `g-t-georgiev/metro-rush-99`, `g-t-georgiev/metro-rush-ue`, `g-t-georgiev/meridian-drive`.
- PR attribution: every pull request body starts with an HTML comment naming the requester's GitHub login and a line "_Requested by **Georgi** · [project thread](link)_"; after creating a PR, assign `g-t-georgiev` and request their review (best effort; GitHub refuses the review request on PRs Georgi authored).
- Commit trailers: commits end with a `Co-Authored-By: Claude ...` line and a `Claude-Session:` link to the session.
- No free-text project instructions were set beyond these. The agent platform's own system prompt is not copied here.

## Georgi's standing rules for every repository (from project memory)

- Feature branches `type/short-desc` off `dev`; PRs into `dev`; `dev`→`main` releases on Georgi's word; `sync-dev.yml` fast-forwards `dev` after a release; never merge `main` into `dev` [memory: MEMORY.md, branching-ci-previews.md].
- Conventional Commits for commits, branch names and PR titles (the title is the merge commit message); Conventional Comments in reviews [memory: MEMORY.md, Dec 5].
- Never force-push or rewrite `main` or `dev` [memory: MEMORY.md, Dec 5].
- Keep Georgi's local clones fast-forwarded after merges; a push from his PC needs his own OK [memory: MEMORY.md, georgi-local-machine.md, meridian-dec18.md].
- Ask before creating account-bound resources (hosting, cloud accounts) and before publishing data releases [memory: server-hosting.md, web-racer-2026-12.md].
- Go slowly; solid foundations over speed; show options (display case, PR list) before big batches [memory: MEMORY.md Dec 13, Dec 17; hud-polish-2026-12.md].
