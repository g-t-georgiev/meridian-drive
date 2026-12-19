# 2. Renderer core

**Roadmap phase:** Renderer core: frame graph, lighting, PBR, shadows, sky and reflections, GPU culling. Also the architecture follow-ups from the plan review.
**PRs:** #7–#18, released to `main` in #17 and #24. **Dates:** 15–16 December 2026.

Test everything here in the **sandbox**: `bun run --filter @meridian/sandbox dev`, then <http://localhost:5180/>.

| Feature                                                  | PR  | Test URL (sandbox)            | Expected                                                                                                    |
| -------------------------------------------------------- | --- | ----------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Frame graph and HDR pipeline, separate tonemap pass      | #7  | `/`                           | The car lit with bright highlights that roll off smoothly instead of clipping.                              |
| Textured PBR materials with mipmaps and tangents         | #8  | `/?model=<textured .glb>`     | Textures sharp up close, no shimmer far away; normal maps catch the light.                                  |
| Cascaded shadow maps (PCF, cached far cascades)          | #9  | `/?cascades`                  | The car's shadow on the ground. Each cascade tinted in its own colour, from near to far.                    |
| Clustered forward lighting (point and spot lights)       | #10 | `/?night`                     | Moonlit night, street lamps lighting pools on the ground, the car's head and tail lights.                   |
| Image-based lighting, prefiltered sky, reflection probes | #11 | `/?probes`, `/?env=sky`       | `?probes`: red where the probe reflects, blue where the sky does. `?env=sky`: reflections of the sky alone. |
| GPU frustum culling with indirect instanced draws        | #12 | `/?stress`, `/?stress&nocull` | 5,000 crates; the overlay counts how many the cull keeps. `nocull` draws all of them and should be slower.  |
| Stable road ids and versioned output formats             | #13 | –                             | World files carry `schemaVersion`; ids stay the same across rebuilds (`vp test packages/world-import`).     |
| Camera-relative rendering (large-world precision)        | #14 | `/?origin=40000`              | Exactly the same picture as `/`, without jitter, although the scene is 40 km away from the origin.          |
| Data provenance and the performance overlay              | #15 | `/?perf`, `/?perf&tier=low`   | The overlay: frame, CPU and per-pass GPU times, draws, instances and memory against the tier's budget.      |
| Vehicle C ABI for Unreal, shared coordinates             | #16 | –                             | `cargo test -p vehicle-ffi` passes. Tag `vehicle-ffi-v1.0.0`. FFI hash `29dd5e79272693e4` in CI.            |
| Credits screen text, regional elevation credits          | #18 | –                             | [DATA_SOURCES.md](../../DATA_SOURCES.md) lists every data source and its credit line.                       |

Try `?perf&stress&night` to see the overlay under load: 5,000 crates and 22 lights.

**Limits** (from [packages/render/README.md](../../packages/render/README.md)):

- no shadows from point and spot lights;
- probe captures have no local lights;
- no occlusion culling (Hi-Z).

Later phases added glass, LODs, TAA, AO, bloom and a live probe (see [Car graphics](09-car-graphics.md)).
