# 1. Foundations

**Roadmap phase:** Foundations: the monorepo, CI, the Rust-to-WASM build, the ECS core, WebGPU, and the OpenStreetMap importer v0.
**PRs:** #1–#6, released to `main` in #17. **Dates:** 14–15 December 2026.

## OpenStreetMap and elevation import (#1)

- **What:** `packages/world-import` reads an OpenStreetMap extract plus elevation tiles and writes world tiles: ground heights and roads per 256 m tile. Later phases added much more (see [Batch B](05-batch-b.md)).
- **Test:** `bun run --filter @meridian/world-import area hollywood` (needs network for the downloads).
- **Expected:** `data/world/hollywood/` with `manifest.json` and tile files, and a summary of roads and tiles in the console.
- **Limits:** one area per build. Edits come later (#30).

## ECS core (#3)

- **What:** `packages/ecs`: entities, typed-array components, queries and a fixed-step scheduler (120 Hz, at most 8 steps a frame). The game's systems run on it.
- **Test:** `vp test packages/ecs`.
- **Expected:** all tests pass.

## Physics: Rust vehicle model, Rapier and WASM (#4)

- **What:**
  - `crates/vehicle` is the car model.
  - `crates/physics-core` is the Rapier world.
  - `crates/physics-wasm` plus `packages/physics` load them in the browser.
- **Test:** `cargo test`, then `bun run --filter @meridian/physics build:wasm` and `bun run --filter @meridian/physics test:wasm`.
- **Expected:**
  - Tests pass.
  - The WASM run prints the same state hash as the native reference: physics `ce3a4ddb9ea6c985`. CI checks this on every PR.

## WebGPU renderer and sandbox (#5)

- **What:** the first renderer (`packages/render`), a glTF loader, and the sandbox with a lit placeholder car.
- **Test:** `bun run --filter @meridian/sandbox dev`, then open <http://localhost:5180/>.
- **Expected:**
  - A car on a ground plane.
  - Drag orbits, scroll zooms.
  - The wheels spin and steer.
  - `?still` stops them.
  - `?model=<url to a .glb>` shows another model.

## Tooling and CI (#2, #6)

- **What:**
  - Bun and Vite+ (`vp check`, `vp test`).
  - Git hooks: format on commit, plus a Conventional Commits check on commit messages.
  - A CI check on PR titles.
- **Test:** `bun install` (it installs the hooks), then `vp check` and `vp test`.
- **Expected:** both pass. A commit message like `update stuff` is rejected.
