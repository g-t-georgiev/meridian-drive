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

## Measuring

Open the sandbox with `?perf` (and `?tier=medium` or `?tier=low` to judge against another tier). For example, `?perf&stress&night` gives 5,000 crates and 22 lights. The overlay shows:

- fps and resolution;
- frame, CPU, GPU and physics times as rolling means and maxima;
- each GPU pass's time (where the browser exposes `timestamp-query`; otherwise `gpu n/a`);
- draw calls, instances and GPU-visible instances per culled view;
- light count;
- estimated GPU memory (buffers and textures, from their descriptors).

Physics shows `n/a` in the renderer sandbox, which doesn't step the simulation. The game client passes its measured step time in `PerfSample.physicsMs`.
