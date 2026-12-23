# Performance budgets

The targets each device tier must hold. They are encoded in `PERF_BUDGETS` ([`packages/perf/src/budgets.ts`](../packages/perf/src/budgets.ts)), and the performance overlay colours each number against the selected tier: green within budget, amber up to 25 % over, red beyond that.

| Tier       | Device class                           | Frame rate | Resolution                                         | Frame   | GPU   | CPU (main thread) | Physics | Draw calls | GPU memory |
| ---------- | -------------------------------------- | ---------- | -------------------------------------------------- | ------- | ----- | ----------------- | ------- | ---------- | ---------- |
| **High**   | Desktop with a discrete GPU            | 60 fps     | 2560×1440                                          | 16.7 ms | 12 ms | 6 ms              | 2 ms    | 3,000      | 3 GB       |
| **Medium** | Laptop or desktop on an integrated GPU | 60 fps     | 1920×1080                                          | 16.7 ms | 13 ms | 6 ms              | 2 ms    | 1,500      | 1.5 GB     |
| **Low**    | Phone or tablet                        | 30 fps     | 1280×720, dynamic resolution down to 0.6× per axis | 33.3 ms | 26 ms | 12 ms             | 4 ms    | 600        | 512 MB     |

The frame rates and resolutions are the plan's targets. The split between GPU, CPU and physics, and the draw-call and memory caps, are starting points. Revise them once the game client runs real city tiles on real devices of each tier.

- **Frame** is wall-clock time between frames. **GPU** is the sum of the renderer's pass timings from timestamp queries. **CPU** is the renderer's own time to prepare and submit a frame. ECS systems get their own line once the client exists.
- **Physics** is the time for all fixed substeps advanced during one rendered frame (120 Hz × 3 substeps today).
- **Dynamic resolution** (Low tier): `nextResolutionScale` steps the render scale down 5 % while the GPU is over budget, and back up 2 % with 15 % headroom. It never goes below the tier's floor.

**Traffic** ([traffic.md](traffic.md)) has its own line in `PERF_BUDGETS`:

| Tier   | Traffic cars | Of them in the physics | Kept within | Traffic model per frame |
| ------ | ------------ | ---------------------- | ----------- | ----------------------- |
| High   | 80           | 8                      | 380 m       | 1 ms                    |
| Medium | 60           | 6                      | 380 m       | 1 ms                    |
| Low    | 25           | 3                      | 260 m       | 1.5 ms                  |

Traffic cars share the player's car models and are repainted per car, so they draw in the same instanced batches (one per car part and level of detail). They switch level of detail by distance like the player's car, the lowest from 80 m. On the generated test world, 32 cars on medium add 192 draw calls (255 to 447) and 20 on low add 159 (198 to 357).

### Batches the view can't see

Every batch used to be drawn once per view: the camera and each shadow cascade, so a tile's
batch cost a draw call per cascade even when its tile was behind the camera or outside the
cascade. The GPU cull then drew zero instances, but the call was still made. Before the
frame is encoded, the renderer now tests each batch's instances against each view's frustum
on the CPU (`batchesInView` in `packages/render/src/renderer.ts`, the GPU cull's test with a
little slack) and skips a batch in a view where none of its instances can appear. The GPU
cull still decides which instances draw.

Measured in Hollywood at the spawn, 960 × 540:

| Tier   | Traffic | Draw calls before | After |
| ------ | ------- | ----------------- | ----- |
| Low    | off     | 699               | 231   |
| Low    | 25 cars | 840               | 325   |
| Medium | 60 cars | 2,315             | 604   |

Pedestrians, by tier: 120 kept around the player and drawn within 150 m on high, 80 and 120 m on medium, 30 and 70 m on low. They are one figure repainted per look (3 batches). Their model costs about 0.015 ms a step for 30 in Hollywood. Hollywood on low, with traffic and pedestrians, measured up to 334 draw calls.

The physical cars' physics counts in the physics budget. Hollywood with 60 cars takes 0.13 ms a step on a desktop, about 0.26 ms a frame.

## Measuring

Open the sandbox with `?perf` (and `?tier=medium` or `?tier=low` to judge against another tier). For example, `?perf&stress&night` gives 5,000 crates and 22 lights. The overlay shows:

- fps and resolution;
- frame, CPU, GPU and physics times as rolling means and maxima;
- each GPU pass's time (where the browser exposes `timestamp-query`; otherwise `gpu n/a`);
- draw calls, instances and GPU-visible instances per culled view;
- light count;
- estimated GPU memory (buffers and textures, from their descriptors).

Physics shows `n/a` in the renderer sandbox, which doesn't step the simulation. The game client passes its measured step time in `PerfSample.physicsMs`.

## Quality tiers in the game

The game picks a tier when it starts. `?quality=high|medium|low` sets it outright. Otherwise a phone or tablet gets **low** (a touch screen is the only pointer, `(pointer: coarse)` without `(any-pointer: fine)`), and everything else gets **medium**. **High** is only used on request until data from real devices says which ones can hold it. The settings are in [`apps/game/src/quality.ts`](../apps/game/src/quality.ts):

| Tier   | MSAA | TAA, AO, live reflections, bloom | Pixel ratio cap | Frame rate                    | Terrain ring    | Shadows                  | Car detail distances |
| ------ | ---- | -------------------------------- | --------------- | ----------------------------- | --------------- | ------------------------ | -------------------- |
| High   | 4×   | on                               | 2               | display                       | 3 tiles (7 × 7) | 4 cascades, 2048², 150 m | × 1.5                |
| Medium | 4×   | on                               | 1.5             | display                       | 3 tiles (7 × 7) | 4 cascades, 2048², 150 m | × 1                  |
| Low    | off  | off                              | 1               | capped at 30 fps, dynamic res | 2 tiles (5 × 5) | 2 cascades, 1024², 90 m  | × 0.5                |

Bloom adds a soft glow around what's brighter than white after exposure (lamps, the sun on chrome): a chain of half-size levels down to 1/64 and back up. It costs about 0.15 ms at 1920 × 1080 and 0.3 ms at 2560 × 1440.

TAA (temporal anti-aliasing) jitters each frame by a sub-pixel and blends it with the last frames, reprojected by motion vectors. It steadies thin, shimmering detail (wings, mirrors, grilles, fences) that MSAA alone leaves crawling. It costs about 0.16 ms at 1920 × 1080 and 0.3 ms at 2560 × 1440 on a desktop GPU (`apps/car-viewer/scripts/timing.ts`).

AO (screen-space ambient occlusion and contact shadows) darkens creases, wheel arches, grilles and the ground under the car, and grounds the tyres where the shadow maps are too coarse. It needs a depth prepass, which doubles the opaque draw calls (the medium city drive goes from about 616 to 844 of 1,500) but makes the opaque pass cheaper: each pixel is shaded once. The AO itself works at half resolution, so it costs about 0.5 ms at 1920 × 1080 and 1.2 ms at 2560 × 1440. TAA smooths its noise, so it's on only with TAA.

Live reflections: a reflection probe follows the player's car and is recaptured one cube face a frame, so a whole cube every six frames (10 times a second at 60 fps). The road, the buildings and the traffic around it show in its paint and glass. A capture draws only what's within 120 m of the car, so it adds few draw calls (the medium city drive goes from 844 to 868). The filter after each cube costs about 0.4 ms every sixth frame, 0.07 ms a frame on average.

On the low tier, the drawing buffer is first capped at the tier's pixel count (1280 × 720). Then `FrameRateGovernor` ([`packages/perf/src/budgets.ts`](../packages/perf/src/budgets.ts)) holds the 30 fps cap. When rendered frames come further apart than 33 ms, it renders 5 % fewer pixels per axis, down to 0.6×. After a second of frames on time, it steps back up 2 %. It works from the interval between frames, so it needs no GPU timestamps, which most phones don't expose. The status line shows the tier and the resolution being rendered.

## Touch controls

On the low tier (or with `?touch`), on-screen buttons appear:

- bottom left: steer ◀ ▶;
- bottom right: brake and go, with the handbrake above them;
- top right: events, data (telemetry) and race, with a small speed readout under them.

They press the same keys the keyboard does, so the driver controls' ramps, the HUD and the race keys work unchanged. Several fingers work at once, and sliding a finger from ◀ to ▶ follows it. On screens narrower than 480 px, the buttons shrink, the top row sits below the race time, and the speed readout moves down, just above the pedals. The status line is hidden there.

## First download: 50 MB

A player's first download is the game build plus the world data fetched before the first drive: the manifest, the road graph and the terrain tiles around the spawn point. The budget is `FIRST_DOWNLOAD_BUDGET_BYTES`, 50 MB. `vp run --filter @meridian/game budget` checks a build ([`apps/game/scripts/download-budget.ts`](../apps/game/scripts/download-budget.ts)). The spawn point isn't known there, so it counts the 49 largest tiles (the 7 × 7 ring) as an upper bound.

Today, measured on 18 December 2026:

| Part                                             | Raw     | gzip   |
| ------------------------------------------------ | ------- | ------ |
| Game build (JS, physics WASM, HTML)              | 3.2 MB  | 1.1 MB |
| Coupe Proto-7 (its four levels)                  | 8.6 MB  | 2.7 MB |
| Basis Universal transcoder (for KTX2 textures)   | 1.1 MB  | 0.5 MB |
| Hollywood first load (manifest, graph, 49 tiles) | 3.4 MB  | 0.9 MB |
| **First download**                               | 16.3 MB | 5.2 MB |
| The whole Hollywood world, for comparison        | 13.0 MB |        |

The transcoder (51 KB of script, 1.06 MB of WebAssembly) is fetched only when the first KTX2 texture loads, and a car's levels only when it's driven, but the check counts every file in the build, so the figure is an upper bound.

## Checks in CI

- **Download budget:** CI's render smoke job checks the game build. The Pages workflow checks the build plus the Hollywood world before it publishes, so a preview over budget isn't deployed.
- **Draw calls and tier settings:** the game smoke test drives on the medium tier and checks its draw calls against the medium budget (1,500). It then opens the game with `?quality=low` and checks that MSAA is off, the terrain ring is 2, draw calls are within the low budget (600) and the touch controls are present.
- **Draw calls in a dense city:** the same job downloads the published Hollywood world (`world-hollywood-v3`), opens it on the low and medium tiers with traffic, waits for the 3 × 3 full tiles around the car, and fails if any of 30 frames goes over the tier's draw-call budget. Run locally, the smoke test does the same when `data/world/hollywood/` is there and skips it otherwise; `SMOKE_DENSE_WORLD=<area>` picks another imported area and makes it required.
- Frame times aren't checked in CI. The runners render in software (SwiftShader), so their timings say nothing about real devices. Frame times are judged on devices with the game's `?perf` overlay (or the fps in its status line, top left).

## Backlog

- **Cheaper live reflection captures on software GPUs.** Since the live probe at the player's car (G5), CI's render smoke job runs about 1.3 times as long as before it, on SwiftShader: game drive 370 s → 494 s, car viewer 432 s → 533 s after #81 removed the sky's per-pixel struct copy. What's left is most likely the probe itself. Every lit pixel inside its box samples one more cube map (twice on clearcoat paint), and while the car moves one capture face is drawn each frame. Ideas: draw captures at lower levels of detail and over a smaller radius. Measure each change on CI's smoke step times, because SwiftShader isn't available on Windows. The whole job took 15.75 min of its 25 after G7 (#84). On `dev` at #90 it took 8.4 min (game drive 156 s, car viewer 269 s), but times vary between runs: the run before it took 23 min. Do this if it regularly grows past about 22 min.
