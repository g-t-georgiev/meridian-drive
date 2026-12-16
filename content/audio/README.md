# Audio content

Sound banks the game (and any other engine, such as the Unreal client) reads to drive its sounds from the vehicle simulation. A bank says **what to play and how its parameters follow the car**, not how a particular audio API plays it: the web client (`apps/game/src/audio/`) maps it onto Web Audio, another engine maps it onto its own mixer.

## `car.json`

`schemaVersion` 1. `master` is the default master volume (0–1). Each cue under `cues` has a `source`: today `procedural` (the client synthesises a loop with `generator` `engine`, `squeal` or `noise`); a `file` source (a small CC0 loop: `{ "kind": "file", "path": "…", "licence": "CC0-1.0" }`) is the planned alternative, credited in `docs/licences.md`.

| Cue          | Driven by                                          | Parameters                                                                                                                                                                                                                                                                              |
| ------------ | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `engine`     | engine rpm, throttle                               | `bands`: loops recorded (or made) at `rpm`; the two bands around the current rpm are equal-power crossfaded, each played at `rpm / band.rpm` speed. `gain` from `offThrottle` to `fullThrottle` with the throttle; `brightness`: a low-pass cutoff that opens with the throttle (load). |
| `tyreSqueal` | per-wheel slip ratio and slip angle, load, surface | Fades in between the `slipRatio` and `slipAngleDeg` ranges (whichever is larger), weighted by each wheel's share of the load, only on `surfaces` and above `minSpeed` m/s. `pitch` rises with the slide.                                                                                |
| `wind`       | speed                                              | `gain` and `cutoffHz` follow the speed across `speed` (m/s).                                                                                                                                                                                                                            |
| `rumble`     | speed, the surface under each wheel in contact     | Per-surface level (`surfaces`, by name), averaged over the wheels on the ground, faded in across `speed`, times `gain`.                                                                                                                                                                 |

Ranges `[a, b]` are smooth-stepped: nothing below `a`, all of it above `b`.

Surface names are the vehicle model's surfaces, in order of their ids: asphalt (0), concrete, cobbles, gravel, dirt, grass, sand, snow, ice, kerb (9).

## In the game

- **M** mutes and unmutes; **-** and **=** step the master volume. Both are kept between visits.
- Browsers start audio only after a key press or a click, so the game's sound starts with your first input.
