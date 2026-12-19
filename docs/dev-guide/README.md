# Developer test guide

What has been built, phase by phase, and how to test and check each part yourself. It's written for catching up: open a phase, follow its links, and compare what you see with the **Expected** lines.

- **Pages preview:** the game, rebuilt on every merge into `dev`: <https://g-t-georgiev.github.io/meridian-drive/>. Only the game is published. The other apps (sandbox, editor, car viewer) run locally; see [Running locally](#running-locally).
- **WebGPU:** every app needs it, so use current Chrome or Edge. On a phone, use Chrome on Android or Safari on iOS 26 and later.
- **What's not here:** a player manual. Georgi postponed it: players will learn from hints and messages in the game.

## Ecosystem

Meridian Drive is a browser racing game on its own WebGPU renderer, set in real Los Angeles streets. It is built from a few apps, shared packages, Rust crates and data.

```mermaid
flowchart LR
  osm[OpenStreetMap + elevation tiles] --> imp[world-import]
  edits[content/worlds edits] --> imp
  imp --> tiles[world tiles<br/>data/world, release world-hollywood-v3]
  tiles --> game[apps/game]
  tiles --> editor[apps/editor]
  editor -->|edits, courses| content[content/]
  content --> game
  blender[Blender add-on / car-showcase] --> glb[car .glb set + spec JSON]
  glb --> check[car-check, car-ktx2]
  check --> game
  check --> viewer[apps/car-viewer]
  crates[Rust crates: vehicle, physics-core, traffic-core] --> wasm[WASM]
  wasm --> game
  crates --> ffi[vehicle-ffi C ABI] --> ue[Unreal client]
```

- **The game (`apps/game`):** the player's app, and the one on the Pages preview. Free roam, races with ghosts, events with medals, traffic, pedestrians and sound. It's an ECS: systems over typed-array components (`packages/ecs`), with services as classes.
- **The world editor (`apps/editor`):** edits a world in 3D with the game's own renderer and meshes. It edits roads, heights, earthworks, junctions, buildings, land cover and race courses. Edits are saved on top of the OpenStreetMap import, never in it, and **Drive here** or **Race here** opens the game on the result ([editor.md](../editor.md)).
- **The car viewer (`apps/car-viewer`):** a car under the game's renderer before it goes into the game. Levels of detail, paint, lights, the showcase cameras and the checker's report ([car-asset-kit.md](../car-asset-kit.md)).
- **The sandbox and labs:**
  - **`apps/sandbox`** is the renderer alone, with debug views (cascades, probes, stress test, performance overlay).
  - **Labs inside the game:** `?pedlab` stages pedestrians in front of the car, and `?world=test` is a small generated world.
- **The world build (`packages/world-import`):**
  - It turns OpenStreetMap roads, buildings and land cover plus elevation tiles into 256 m world tiles: ground heights, road meshes, earthworks and an overview pyramid.
  - Then it applies the hybrid-map edits from `content/worlds/` ([hybrid-maps.md](../hybrid-maps.md), [world-overview.md](../world-overview.md)).
  - The built Hollywood area is published as a GitHub release (`world-hollywood-v3`) for CI and the preview.
  - `packages/world-render` turns tiles into meshes for both the game and the editor.
- **The Rust crates (`crates/`):**
  - `vehicle` is the car model: tyres, suspension, drivetrain and assists.
  - `physics-core` is the physics world, on Rapier at 120 Hz.
  - `traffic-core` is the traffic and pedestrian perception model.
  - The game runs all three as WASM (`physics-wasm`, `packages/physics`, `packages/traffic`), deterministic across browsers.
  - `vehicle-ffi` gives the same car model a C ABI for the Unreal client, with `coords` mapping the axes ([crates/README.md](../../crates/README.md)).
- **Content (`content/`):** game data, not code:
  - courses in `races/`;
  - events in `events/`;
  - sound and voice banks in `audio/` (JSON, synth graphs and sfxr);
  - modelled cars' `.glb` files in `cars/`;
  - map edits in `worlds/`.

  Car specs, the physics side of a car, live in `crates/vehicle/cars/`.

- **The car asset kit:**
  - the Blender add-on in `tools/blender`;
  - `bun run car-template`, which writes a car's template from its spec;
  - `bun run car-check`, which checks the `.glb` files against the contract;
  - `bun run car-ktx2`, which compresses their textures.
- **The car-showcase project (outside this repository):** where the Coupe Proto-7 is generated and polished. Its files come in only when you ask, after car-check and a side-by-side comparison.
- **CI and the preview:**
  - **On every PR:** GitHub Actions checks formatting, lint, types and tests. It also runs the Rust suite with the determinism matrix, and the headless smoke tests of every app on a software GPU, with draw-call and download budgets.
  - **On every merge to `dev`:** the game is published to GitHub Pages with the Hollywood world.
  - **Releases:** `main` is the release branch.

## Phases

The phases follow the roadmap in the plan doc ("Meridian Drive: architecture and roadmap"). Some work was pulled forward from later roadmap phases; each page says which.

| #   | Page                                       | Roadmap phase                                                      | PRs     | Release |
| --- | ------------------------------------------ | ------------------------------------------------------------------ | ------- | ------- |
| 1   | [Foundations](01-foundations.md)           | Foundations                                                        | #1–#6   | (main)  |
| 2   | [Renderer core](02-renderer-core.md)       | Renderer core                                                      | #7–#18  | (main)  |
| 3   | [Vehicle realism](03-vehicle-realism.md)   | Driving depth, pulled forward                                      | #19–#24 | (main)  |
| 4   | [First drive (batch A)](04-first-drive.md) | Vertical slice                                                     | #25–#29 | v0.1.0  |
| 5   | [Batch B](05-batch-b.md)                   | Vertical slice: editor, audio, race, hero car, phone budget        | #30–#42 | v0.1.0  |
| 6   | [Batch C](06-batch-c.md)                   | LA open world and editor; traffic (Traffic and pedestrians)        | #43–#49 | v0.2.0  |
| 7   | [Batch D](07-batch-d.md)                   | Game modes (events); Traffic and pedestrians                       | #50–#67 | v0.3.0  |
| 8   | [Batch E: car asset kit](08-batch-e.md)    | Vertical slice: the hero car's asset pipeline                      | #68–#74 | next    |
| 9   | [Car graphics](09-car-graphics.md)         | Renderer core (paint, TAA, sky) and Engine hardening (reflections) | #75–#86 | next    |

**next** means merged into `dev` but not released yet: the latest release is v0.3.0.

The roadmap's next gate is the vertical slice's **go or no-go**: 60 fps on your PC, 30 fps on a phone, handling that feels right, and a first download under 50 MB. [Checking the gate](#checking-the-slice-gate) below lists how to measure each.

## Reference: URL options

Options go after the address, joined with `&`, for example `?quality=low&car=coupe`. Options that are only a name, like `?touch`, switch something on. Each table lists every option the app's code reads (`params.get` / `params.has`).

### Game (`apps/game`, the Pages preview)

| Option                             | What it does                                                                                                                                                                                                | Default                                | PR       |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | -------- |
| `?world=<area>`                    | Which world to load from `world/<area>/`. The preview has `hollywood` only.                                                                                                                                 | `hollywood`                            | #26      |
| `?world=test`                      | A generated test world with a hill road: no world data needed (CI uses it).                                                                                                                                 | –                                      | #26      |
| `?at=x,z`                          | Starts on the road nearest that point, in world metres (the editor's **Drive here**).                                                                                                                       | the world's start                      | #32      |
| `?car=coupe`                       | Drives the Coupe Proto-7, the modelled car.                                                                                                                                                                 | the hero GT                            | #74      |
| `?car=sample`                      | Drives the physics' sample coupe (placeholder shape).                                                                                                                                                       | the hero GT                            | #36      |
| `?quality=low` / `medium` / `high` | Forces a quality tier ([table below](#quality-tiers)).                                                                                                                                                      | low on touch-only screens, else medium | #37      |
| `?touch`                           | Shows the on-screen touch controls on any tier.                                                                                                                                                             | on with low                            | #37      |
| `?traffic=off`                     | No ambient traffic.                                                                                                                                                                                         | on                                     | #46      |
| `?traffic=<number>`                | The traffic's random seed: the same number gives the same traffic. The tier sets how many cars.                                                                                                             | `1`                                    | #46      |
| `?peds=off`                        | No pedestrians.                                                                                                                                                                                             | on                                     | #51      |
| `?pedlab`                          | The pedestrian lab: twice as many pedestrians, their perception drawn over the game, and the P and O keys.                                                                                                  | off                                    | #59, #65 |
| `?peddebug`                        | Draws the perception overlay alone, with the normal crowd.                                                                                                                                                  | off                                    | #59      |
| `?race=<id>`                       | Starts that course on load. Hollywood ids: `boulevard-sprint`, `boulevard-time-attack`, `hollywood-block`, `mulholland-drive`, `runyon-canyon`, `dirt-mulholland`, `hills-dirt`. Test world: `hill-sprint`. | –                                      | #35      |
| `?course=<course JSON>`            | Adds a course given in the address and starts it. The editor's **Race here** uses it.                                                                                                                       | –                                      | #44      |
| `?offscreen`                       | Renders into a hidden texture instead of the canvas. Only for headless tests: you see nothing.                                                                                                              | off                                    | #26, #86 |

Not in the game: `?perf`. The performance overlay is only in the sandbox (see [Flags](#flags-docs-and-code-that-disagree)).

### Sandbox (`apps/sandbox`, local only)

The renderer on its own: a car on a ground plane. Drag to orbit, scroll to zoom.

| Option                          | What it does                                                                                                                | Default | PR  |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------- | --- |
| `?model=<url>`                  | Loads any `.glb` instead of the placeholder car.                                                                            | –       | #5  |
| `?still`                        | Stops the animation (wheels and turntable).                                                                                 | off     | #5  |
| `?msaa=<n>`                     | Multisampling: `1` or `4`.                                                                                                  | `4`     | #5  |
| `?cascades`                     | Tints the shadow cascades, one colour each.                                                                                 | off     | #9  |
| `?night`                        | A moonlit night with street lamps and the car's head and tail lights.                                                       | off     | #10 |
| `?probes`                       | Tints surfaces by reflection-probe weight: red is the probe, blue the sky.                                                  | off     | #11 |
| `?env=sky`                      | Lights from the sky alone, without the reflection probe.                                                                    | probe   | #11 |
| `?stress`                       | 5,000 crates in 2 instanced batches, and how many the GPU cull keeps.                                                       | off     | #12 |
| `?nocull`                       | Turns GPU culling off: draws everything.                                                                                    | on      | #12 |
| `?origin=<metres>`              | Moves the whole scene that far east and south (large-world precision). `40000` should look the same as `0`, without jitter. | `0`     | #14 |
| `?perf`                         | The performance overlay: frame, CPU and GPU pass times, draws, instances and memory, against a tier's budget.               | off     | #15 |
| `?tier=high` / `medium` / `low` | The budget `?perf` compares against.                                                                                        | `high`  | #15 |
| `?offscreen`                    | Renders only when a headless test asks.                                                                                     | off     | #5  |

### World editor (`apps/editor`, local only)

| Option          | What it does                                            | Default     | PR  |
| --------------- | ------------------------------------------------------- | ----------- | --- |
| `?world=<area>` | Which world to edit.                                    | `hollywood` | #32 |
| `?offscreen`    | Renders into a hidden texture (the CI smoke test only). | off         | #34 |

### Car viewer (`apps/car-viewer`, local only)

| Option                          | What it does                                                   | Default | PR  |
| ------------------------------- | -------------------------------------------------------------- | ------- | --- |
| `?shot=front` / `rear` / `side` | Opens on one of the car-showcase's three cameras (1600 × 900). | orbit   | #75 |
| `?msaa=1`                       | Multisampling off.                                             | `4`     | #71 |
| `?taa=0`                        | Temporal anti-aliasing off.                                    | on      | #77 |
| `?ao=0`                         | Ambient occlusion and contact shadows off.                     | on      | #78 |
| `?probe=0`                      | No reflection probe at the car (sky reflections only).         | on      | #79 |
| `?bloom=0`                      | Bloom off.                                                     | on      | #84 |
| `?offscreen`                    | Renders only when a headless test asks.                        | off     | #71 |

## Reference: keys and controls

### Game

| Key                     | Gamepad (standard mapping) | Touch (low tier, or `?touch`) | Does                                                                                  | PR  |
| ----------------------- | -------------------------- | ----------------------------- | ------------------------------------------------------------------------------------- | --- |
| W or ↑                  | right trigger              | GO                            | Throttle                                                                              | #26 |
| S or ↓                  | left trigger               | BRAKE                         | Brake; reverse when stopped                                                           | #26 |
| A D or ← →              | left stick                 | ◀ ▶                           | Steer. Keys ramp in and ease back to centre.                                          | #26 |
| Space                   | A                          | HAND                          | Handbrake                                                                             | #26 |
| E / Q                   | RB / LB                    | –                             | Shift up / down (manual gearbox)                                                      | #26 |
| T                       | Y                          | DATA                          | Telemetry overlay on or off                                                           | #28 |
| 1 / 2 / 3               | X steps all three          | –                             | Steps ABS / traction control / stability control: off → low → high                    | #28 |
| M                       | –                          | –                             | Mute or unmute                                                                        | #33 |
| − and = (or numpad − +) | –                          | –                             | Volume down and up                                                                    | #33 |
| R                       | –                          | RACE                          | Starts or restarts the world's race                                                   | #35 |
| C                       | –                          | –                             | Switches to the next course                                                           | #35 |
| Esc                     | –                          | –                             | Leaves the race                                                                       | #35 |
| L                       | –                          | –                             | Events list on or off                                                                 | #52 |
| P                       | –                          | –                             | `?pedlab` only: puts the nearest pedestrian 30 m ahead, frozen for 4 s (a knock-down) | #65 |
| O                       | –                          | –                             | `?pedlab` only: the same, walking (watch them get out of the way)                     | #65 |

Sound starts with the first key press or click (browsers block it before that). Driving slowly into an event's glowing marker starts that event.

### Sandbox and car viewer

- **Sandbox:** drag to orbit, scroll to zoom.
- **Car viewer:** drag to orbit, scroll to zoom. The side panel:
  - **Car:** a generated car (hero GT, Blender template, placeholder) or the repository's modelled cars, such as the Coupe Proto-7.
  - **Spec:** the car spec it's checked against.
  - **Files:** add a car's `.glb` files and spec `.json`, or drop them on the view.
  - **Level:** Auto (by distance, as in the game), or level 0–3.
  - **Light:** Light (day), Dark (night, lamps on), Showcase (grey studio, to compare with the showcase renders), Studio.
  - **Camera:** Orbit, or the Front ¾, Rear ¾ and Side showcase cameras.
  - **Paint:** a colour picker for the `paint` material; **Spec's** puts the spec's colour back.
  - **Turntable:** turns the car.
  - **Steer** and **Spin:** turn and spin the wheels.
  - **Report:** the asset checker's findings.

### World editor

All from [editor.md](../editor.md):

- **Camera:** left-drag pans, right-drag (or Alt+drag) orbits and tilts, the wheel zooms to the cursor, Home frames the whole map.
- **Tools:**
  - **S** select a road. Drag a handle's marker to move it; drag its stem, or Shift+drag, to raise or lower it. Double-click adds a handle; right-click removes one.
  - **R** edits the whole run.
  - **C** splits a road; **J** adds a junction.
  - **G** adds race gates: Delete removes one, [ and ] turn it, F reverses it, + and − widen it.
  - **T** places the start.
  - **L** draws land cover, **B** adds a building, **X** deletes a building. Click corners; double-click or Enter finishes.
- **Undo and save:** Ctrl+Z / Ctrl+Y undo and redo; Ctrl+S saves `content/worlds/<area>/edits.json`.
- **Buttons:**
  - **Save course** writes `content/races/<area>/<id>.json`.
  - **Race here** opens the game on the course.
  - **Drive here** opens the game at the view's centre (`?at=`).
  - **Ground** picks a road's earthworks: auto, embankment or bridge.

## Quality tiers

Picked automatically (low on a touch-only screen, medium otherwise) or with `?quality=`. From `apps/game/src/quality.ts`:

| Setting                                         | Low                       | Medium   | High     |
| ----------------------------------------------- | ------------------------- | -------- | -------- |
| Frame-rate cap                                  | 30 fps                    | none     | none     |
| MSAA                                            | off                       | 4×       | 4×       |
| Max pixel ratio                                 | 1                         | 1.5      | 2        |
| Far terrain ring                                | 2                         | 3        | 3        |
| Shadows                                         | 2 cascades, 1024 px, 90 m | full     | full     |
| Car level-of-detail distance scale              | 0.5                       | 1        | 1.5      |
| Most detailed car level                         | 1                         | 0        | 0        |
| TAA, ambient occlusion, live reflections, bloom | off                       | on       | on       |
| Touch controls                                  | on                        | `?touch` | `?touch` |
| Draw-call budget (checked in CI)                | 600                       | 1,500    | –        |

The low tier also scales its resolution to hold 30 fps (dynamic resolution). Traffic and pedestrian counts also come from the tier ([traffic.md](../traffic.md), [pedestrians.md](../pedestrians.md)).

## What's saved in the browser

- **Volume and mute:** `localStorage` key `meridian.volume`.
- **Race ghosts:** IndexedDB database `meridian-drive`, store `ghosts`.
- **Event medals, best times and runs:** the same database, store `progress`.

To start fresh, clear the site's data in the browser (DevTools → Application → Storage → Clear site data).

## Running locally

```
bun install
bun run --filter @meridian/physics build:wasm              # the physics, once (needs Rust; see the root README)
gh release download world-hollywood-v3 --pattern hollywood.tar.gz --dir data
tar -xzf data/hollywood.tar.gz -C data/world               # or build it: bun run --filter @meridian/world-import area hollywood
```

| App        | Command                                     | Address                                  |
| ---------- | ------------------------------------------- | ---------------------------------------- |
| Game       | `bun run --filter @meridian/game dev`       | <http://localhost:5190/>                 |
| Editor     | `bun run --filter @meridian/editor dev`     | <http://localhost:5191/?world=hollywood> |
| Car viewer | `bun run --filter @meridian/car-viewer dev` | <http://localhost:5183/>                 |
| Sandbox    | `bun run --filter @meridian/sandbox dev`    | <http://localhost:5180/>                 |

The game and editor without world data: add `?world=test` to the game. The editor needs a built world.

Checks: `vp check`, `vp test`, `bun run typecheck`, `cargo test`. Each app's headless smoke test is `bun run --filter @meridian/<app> smoke`. On Windows, add `SMOKE_GPU=1 SMOKE_CHANNEL=msedge` to use the real GPU through Edge.

## Checking the slice gate

| Gate                       | How to check                                                                                                                                                                                     |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 60 fps on your PC          | The preview on medium and high. The game's status line, top left, shows fps. Last measured on 2026-12-18: 57–58 fps (the display's refresh) at 4.4–4.6 ms of GPU time.                           |
| 30 fps on a phone          | The preview on your phone (low by default). The status line's fps should hold near 30, the low tier's cap.                                                                                       |
| Handling feels right       | Drive the hero GT and the coupe on city streets, Mulholland and the dirt roads. Try the assists (1 2 3) and the telemetry (T). Tyre temperature and wear are on ([hero-car.md](../hero-car.md)). |
| First download under 50 MB | CI checks it on every PR: the game build is 12.3 MB (4.2 MB gzipped). The Pages workflow checks the build plus the Hollywood world before it deploys.                                            |

## Flags: docs and code that disagree

Found while writing this guide. Each will be fixed in its own small PR:

1. **`?perf` in the game.** [perf-budgets.md](../perf-budgets.md) says frame times are judged on devices "with the `?perf` overlay", but only the sandbox has `?perf`. The game shows fps in its status line and has no per-pass overlay. Either the game gets `?perf`, or the doc should point to the status line.
2. **The render README's "Not yet" list.** It still lists alpha modes and LOD, but blended glass (#76) and four car levels (#73) exist now.
3. **Options missing from code comments.** The game's header comment in `main.ts` lists most options but not `?at`, `?pedlab` and `?peddebug` (documented in editor.md and pedestrians.md). The car viewer's lists none of `?msaa`, `?taa`, `?ao`, `?probe` and `?bloom`, and `?shot` is only in car-asset-kit.md. This guide is now the full list.
4. **Pedestrians in races.** [pedestrians.md](../pedestrians.md) says pedestrians can join races "once the traffic model runs in the Rust core". That happened in #58, and they're still off in races.

## Keeping this guide current

Every feature PR updates this guide:

- new URL options, keys and settings go in the reference above;
- what to test and the expected results go on its phase's page;
- a new phase gets a new page.

See the [Contributing](../../README.md#contributing) section of the root README.
