# meridian-drive: instructions

Part of the project handover; project-wide files are one level up in [PROJECT_HANDOVER](../../START_HERE.md). Sources in brackets.

meridian-drive has no `CLAUDE.md`, `AGENTS.md`, `GEMINI.md` or `.cursor` rules. Its standing rules for contributors and agents are in the README and enforced by hooks and CI [`find -maxdepth 3`; meridian-drive `README.md`].

## `README.md` → "Contributing" (verbatim)

#### Contributing

Feature branches (`type/short-desc`, e.g. `feat/world-import`) open pull requests into `dev`
(squash merge); `dev` is released to `main` with a merge commit. Commits and PR titles follow
Conventional Commits; reviews use Conventional Comments.

Every feature PR updates the [developer test guide](docs/dev-guide/README.md):

- new URL options, keys and settings go in its reference;
- what to test, and the expected result, go on the phase's page.

Also in that README: the pre-commit hook runs `vp staged` and the commit-msg hook rejects subjects that are not Conventional Commits; `.github/workflows/pr-title.yml` checks PR titles the same way [meridian-drive `README.md`, `.github/workflows/pr-title.yml`].

## Rules from project memory that apply here

- Threads may merge their own feature PRs (squash) once CI is green; release PRs `dev`→`main` (merge commit), tags and GitHub releases only on Georgi's word [memory: web-racer-2026-12.md].
- Each world data change is a new numbered `world-hollywood-vN` release, never a replaced asset, published only with Georgi's OK [memory: web-racer-2026-12.md].
- While CI runs, start the next step locally; open the next PR early only if unrelated; fix slow CI at the root, never by raising limits or dropping checks [memory: MEMORY.md, meridian-dec18.md].
- Build complex AI in layers, one PR with tests and a sandbox scene each [memory: MEMORY.md Dec 17].
- After merges, fast-forward Georgi's local clone; a push from his PC needs his own OK [memory: meridian-dec18.md].
