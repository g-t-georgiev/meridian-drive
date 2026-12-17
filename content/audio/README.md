# Audio content

Sound banks the game reads to drive its sounds from the vehicle simulation. Any other engine can read them too, such as the Unreal client. A bank says **what to play and how it follows the car**, not how a particular audio API plays it. The web client plays it with Web Audio (`apps/game/src/audio/web-audio.ts`). `@meridian/audio` ([packages/audio](../../packages/audio)) has the schema, the mixer, the synth and the importers. [docs/audio.md](../../docs/audio.md) has the design and the tools.

`sound-bank.schema.json` is the JSON Schema of a bank, generated from the Zod schema in `packages/audio/src/schema.ts`. Point `$schema` at it and editors validate and complete as you type. A test fails when the file is out of date; regenerate it with `vp run --filter @meridian/audio schema`.

## `car.json` (schema version 2)

```jsonc
{
  "$schema": "./sound-bank.schema.json",
  "schemaVersion": 2,
  "id": "car",
  "master": 0.8, // default master volume, 0–1
  "signals": { "slide": { … }, "roughness": { … } }, // how the car becomes signals
  "cues": { "engine": { … }, … }, // continuous sounds
  "events": { "finish": { … }, … } // one-shots
}
```

**Signals** are what sounds follow, recomputed every frame:

| Signal      | What it is                                                                                                                                                                                                              |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `speed`     | Forward speed, m/s                                                                                                                                                                                                      |
| `rpm`       | Engine rpm                                                                                                                                                                                                              |
| `throttle`  | 0–1                                                                                                                                                                                                                     |
| `slide`     | 0–1: how much the tyres slide, per `signals.slide`. Each wheel fades in across `slipRatio` or `slipAngleDeg` (whichever is more), weighted by its share of the load. It only counts on `surfaces` and above `minSpeed`. |
| `roughness` | 0–1: the `signals.roughness.surfaces` level of the surface under each wheel on the ground, averaged over the four wheels                                                                                                |

Surface names are the vehicle model's surfaces, in order of their ids: asphalt (0), concrete, cobbles, gravel, dirt, grass, sand, snow, ice, kerb (9).

**Bindings** set a cue's `gain`, `rate` (playback speed) and `filter.cutoff` from the signals. A binding is one of three things:

- a number;
- a map, `{ "signal": "speed", "from": [6, 70], "to": [0, 0.4], "curve": "smooth" }`. `from` defaults to `[0, 1]` and so does `to`. Values are clamped outside `from`. `to` may fall. The curve is `linear` or `smooth` (smoothstep);
- a list of numbers and maps, multiplied together.

**A cue** plays one or more **layers**, each a looped source:

- **Crossfade.** With `"crossfade": { "signal": "rpm" }`, every layer has an `at` (the rpm it was recorded or made at). The two points around the current rpm are crossfaded at equal power. Each layer plays at `rpm / at` speed; set `"pitch": false` to keep its speed.
- **On- and off-load.** A layer with `"load": "on"` fades in with the throttle, and one with `"load": "off"` fades out, also at equal power. An engine recorded on and off load at each rpm uses both, with two layers per `at`.
- **Gain and filter.** A layer's own `gain` scales it. `filter` is `lowpass`, `highpass` or `bandpass`, with a bound `cutoff` and an optional `q`.

**Events** are one-shots on a `trigger`: `countdown` (each second of the race countdown), `go`, `gate`, `lap`, `finish` and `personalBest`.

**Sources** (any cue layer or event):

| `kind`   | What it is                                                                                                                                                                                                                                                                                                                                                          |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `file`   | A sound file (`.wav`, `.ogg`, `.opus`) under `content/audio/`. `loop` gives loop points in seconds (default: the whole file). `fallback` lists other encodings tried in turn when the browser can't decode the first: Safari before 18.4 has no Ogg Opus, so give an `.m4a`. Every file needs a `licence` and a credit in [DATA_SOURCES.md](../../DATA_SOURCES.md). |
| `synth`  | A declarative synth graph, rendered at load: oscillators, harmonics, noise, filters, envelopes, mixing (see docs/audio.md). `seconds` is the loop length.                                                                                                                                                                                                           |
| `preset` | A built-in generator: `engine` (with `cylinders`), `squeal`, or `noise` (with `colour` white, pink or brown). Shorthand for a one-node synth graph.                                                                                                                                                                                                                 |
| `sfxr`   | sfxr / jsfxr parameters (as jsfxr exports them), rendered at load. Made for short effects.                                                                                                                                                                                                                                                                          |

Today the car's cues are all presets (the sounds from before version 2) and its race sounds are sfxr. Version 1 banks still load: they are migrated on load to the same sound.

## `voices.json` (voice bank, schema version 1)

Pedestrians' voices: what they cry out, and the sounds they make. The schema is `voice-bank.schema.json`, generated with the sound bank's. [docs/pedestrians.md](../../docs/pedestrians.md) (L5) has how they are used.

- `voices`: the voice types, each with a `pitch` range: a pedestrian gets one voice and a pitch in that range.
- `barks`: `scream`, `startled`, `angry`, `concerned` and `relieved`. Each has:
  - `lines` (any sources), a `gain`, and a `range` in metres;
  - a `cooldown` per pedestrian, and optionally a `kindCooldown` across everyone and a `chance` of being said;
  - `jitter`, the pitch variation per line;
  - `byVoice`, optional: one voice's own recorded lines, played as recorded.
- `impacts`: `bang` (a fist on a car) and `thud` (a car hitting someone).
- `maxVoices`: how many play at once. `refDistance`: within it, lines play at full volume.

Every line today is an sfxr placeholder. To use a recording, replace a line with a `file` source with its `licence`, and credit it in DATA_SOURCES.md.

## In the game

- Pedestrians' voices play through the same master, so mute and volume apply to them too.
- **M** mutes and unmutes; **-** and **=** step the master volume. Both are kept between visits.
- Browsers start audio only after a key press or a click, so the game's sound starts with your first input.
