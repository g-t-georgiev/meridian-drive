# 9. Car graphics

**Roadmap phase:** Renderer core features that were still missing (TAA, clearcoat and flake paint, sky, bloom), plus reflections from Engine hardening. Not released yet: in `dev`, after v0.3.0.
**PRs:** #75–#86. **Dates:** 18–19 December 2026.

The yardstick is the car-showcase project's own renders. The viewer's `?shot=` cameras match them, and `apps/car-viewer/scripts/compare.ts` scores the mean difference out of 255 (lower is closer):

| Shot  | Before | After |
| ----- | ------ | ----- |
| Front | 37.1   | 15.5  |
| Rear  | 38.6   | 17.9  |
| Side  | 34.1   | 18.4  |

To score it yourself, run in `apps/car-viewer` with the showcase renders folder:

```
SMOKE_GPU=1 SMOKE_CHANNEL=msedge bun scripts/smoke.ts
bun scripts/compare.ts test-output <car-showcase>/renders test-output/compare
```

For a visual check in the viewer, pick the Coupe Proto-7, Light → Showcase, and Camera → Front ¾, Rear ¾ or Side. Or open <http://localhost:5183/?shot=front>.

| Step | Feature                                                                 | PR  | Turn it off to compare (viewer) | Expected                                                                                            |
| ---- | ----------------------------------------------------------------------- | --- | ------------------------------- | --------------------------------------------------------------------------------------------------- |
| G1   | Showcase cameras and the comparison script                              | #75 | –                               | `?shot=front` frames the car exactly like the showcase render.                                      |
| G2   | Blended glass and double-sided materials                                | #76 | –                               | See-through windows with the interior visible, tinted, with reflections.                            |
| G3   | Temporal anti-aliasing (desktop tiers)                                  | #77 | `?taa=0`                        | Smooth edges on thin trim and wheel spokes; no crawling while the turntable runs.                   |
| G4   | Ambient occlusion and contact shadows                                   | #78 | `?ao=0`                         | Soft darkening in creases and wheel arches; the car sits on the ground.                             |
| G5   | Studio softboxes, the sun's aureole, a live reflection probe at the car | #79 | `?probe=0`                      | Long softbox highlights along the body. In the game, the street reflects in the paint as you drive. |
| G6   | Metallic flake paint and a smooth clearcoat                             | #82 | –                               | Up close, sparkling flakes under a glassy coat. The colour shifts towards the edges.                |
| G7   | Bloom, the ACES reference tone curve, sRGB output, a vignette           | #84 | `?bloom=0`                      | Lamps and sun glints glow; very bright colours fade to white instead of clipping.                   |
| G8   | KTX2 car textures (Basis Universal)                                     | #80 | –                               | Same look, a quarter of the GPU memory. `bun run car-ktx2 <file.glb>` compresses a car's textures.  |

In the game, TAA, AO, live reflections and bloom are on for medium and high, and off for low. Compare <https://g-t-georgiev.github.io/meridian-drive/?car=coupe&quality=high> with <https://g-t-georgiev.github.io/meridian-drive/?car=coupe&quality=low>.

**Frame times** on Georgi's PC, measured on 2026-12-18 with the coupe:

| Tier   | Resolution  | FPS          | GPU time |
| ------ | ----------- | ------------ | -------- |
| Low    | 1280 × 720  | 30 (its cap) | 0.5 ms   |
| Medium | 1920 × 1080 | 58           | 2.1 ms   |
| High   | 2560 × 1440 | 58           | 3.6 ms   |

In Hollywood, with the streets and traffic, medium and high hold 57–58 fps at 4.4–4.6 ms of GPU time ([perf-budgets.md](../perf-budgets.md)).

**CI fixes:**

- #81: the sky no longer copies its softbox array for every pixel, which was slow on the software GPU.
- #86: offscreen, the game keeps at most two frames in flight. The smoke job dropped from timing out to 11.7 minutes.
- Black areas while driving: an infinite or NaN pixel in the lighting (very smooth clearcoat where the surface, camera and sun line up) stayed in TAA's history, and bloom spread it over 64-pixel blocks. The lighting is now finite there, and TAA and bloom drop bad values.
  - **Test:** drive Hollywood on medium or high for a few minutes, turning so the sun is behind the camera and on the car. `vp run --filter @meridian/sandbox smoke` checks both parts.
  - **Expected:** no black blocks. The smoke test prints 0 non-finite samples and 0 black pixels after the NaN material.

**Limits:**

- Our paint reads a little lighter than the showcase's.
- The lamp strips are brighter and more cyan than in its renders.
- The sun shadow is harder than its flat studio light.
- Part of these gaps comes from material values in the car files, which the car-showcase session can tune when Georgi asks.
