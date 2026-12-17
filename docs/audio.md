# Audio

The game's sounds are **data**: a sound bank (JSON, [content/audio/](../content/audio/README.md)) says what plays and how it follows the car. The engine reproduces it. A bank can use recorded files, sounds made in an outside synthesiser, or sounds described entirely in the bank as synth graphs.

```
car state + telemetry ──► signals ──► bindings ──► cue mix (gain, rate, cutoff per layer) ──► Web Audio
     (game)            (@meridian/audio, plain numbers, tested without an audio API)          (game)
race events ──► triggers ──► bank events ──► one-shots
```

## Packages

`packages/audio` (`@meridian/audio`) has no audio API, so it runs in the browser, in Node tools and in tests:

| File            | What it does                                                                                                                                                    |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schema.ts`     | The bank format as Zod schemas, `parseSoundBank` (with the version 1 migration) and `soundBankJsonSchema()`, which feeds `content/audio/sound-bank.schema.json` |
| `mix.ts`        | The car's state becomes signals (`carSignals`); bindings become every cue's layer gains, rates and cutoff (`bankMix`)                                           |
| `graph.ts`      | Renders a synth graph to samples, deterministically                                                                                                             |
| `generators.ts` | The built-in generators (engine, squeal, coloured noise), which loop seamlessly                                                                                 |
| `presets.ts`    | The generators as synth graphs (`PRESETS`), for `preset` sources and as starting points                                                                         |
| `sfxr.ts`       | Renders sfxr / jsfxr parameters, with seeded noise; `importSfxr` reads a jsfxr export                                                                           |
| `wav.ts`        | WAV decode (PCM 8–32-bit, float, `smpl` loop points) and encode; `importWav`                                                                                    |
| `sources.ts`    | `renderSource`: any made source (graph, preset, sfxr) to samples                                                                                                |
| `voices.ts`     | Pedestrians' voice bank (`parseVoiceBank`, `voiceBankJsonSchema`) and the `VoiceDirector`: what is heard, with what line and pitch (docs/pedestrians.md, L5)    |

In the game:

- `AudioSystem` (Audio phase) computes signals and mix each frame for the player's car, plays the events triggered that frame, and applies the volume keys.
- The race director raises triggers through `Game.sound()` into the `SoundTriggersService` queue.
- `WebAudioOutput` renders made sources at start. It fetches and decodes files in the background, tries each fallback in turn, and uses their loop points.

## Synth graphs

A graph is a set of named nodes and the node to play (`out`). Nodes:

| Node                            | Parameters                                                                  |
| ------------------------------- | --------------------------------------------------------------------------- |
| `osc`                           | `shape` sine, square, saw or triangle; `hz`                                 |
| `harmonics`                     | `hz`; `partials` `[{ k, amp, phase? }]`                                     |
| `noise`                         | `colour` white, pink or brown; `seed`                                       |
| `const`                         | `value`                                                                     |
| `gain`                          | `in`; `gain`                                                                |
| `mix`                           | `in` (several); `gains`                                                     |
| `mul`                           | `in` (several): ring or amplitude modulation                                |
| `filter`                        | `in`; `mode` lowpass, highpass or bandpass; `hz`; `q`                       |
| `envelope`                      | `in`; `attack`, `hold`, `release` (seconds)                                 |
| `normalise`                     | `in`; `peak`                                                                |
| `engine`, `squeal`, `noiseLoop` | The built-in generators (`engine`: `cylinders`, `rpm`, or the layer's `at`) |

For loops, tones are retuned to a whole number of cycles over the loop's length, so they repeat without a click. For example, a hum with some filtered hiss:

```json
{
  "kind": "synth",
  "seconds": 1,
  "graph": {
    "nodes": {
      "hum": {
        "type": "harmonics",
        "hz": 110,
        "partials": [
          { "k": 1, "amp": 1 },
          { "k": 3, "amp": 0.3 }
        ]
      },
      "hiss": { "type": "noise", "colour": "pink" },
      "soft": { "type": "filter", "in": "hiss", "mode": "lowpass", "hz": 900 },
      "sum": { "type": "mix", "in": ["hum", "soft"], "gains": [1, 0.2] },
      "out": { "type": "normalise", "in": "sum", "peak": 0.8 }
    },
    "out": "out"
  }
}
```

## Tools

`vp run --filter @meridian/audio audio -- <command>` (`packages/audio/tools/audio.ts`):

| Command                                                          | What it does                                                                                                                                                                                         |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `check <bank.json>…`                                             | Validates banks                                                                                                                                                                                      |
| `render <bank.json> <cue\|event> <out.wav> [--layer N]`          | Renders a made sound to a WAV, to listen to it                                                                                                                                                       |
| `import-wav <in.wav> <name> --licence <id> [--formats opus,m4a]` | Transcodes with ffmpeg into `content/audio/sounds/` (Ogg Opus, plus AAC for Safari by default; `ogg` and `wav` are also possible). Reads the WAV's loop points and prints the `file` source to paste |
| `import-sfxr <sound.json>`                                       | Turns a jsfxr / [sfxr.me](https://sfxr.me) export ("Serialize") into an `sfxr` source to paste                                                                                                       |
| `migrate <bank.json>`                                            | Rewrites a version 1 bank as version 2                                                                                                                                                               |

Working with outside tools:

- **Recorded or designed sounds.** Use any DAW or editor (Audacity, Reaper, Ableton…). Export a WAV with loop points set (Audacity and most samplers write the `smpl` chunk), then run `import-wav`. For an engine, record or design it at several steady rpm, on and off load, and give each layer its `at` and `load`.
- **Effects from jsfxr / sfxr.** Make the sound on sfxr.me, "Serialize" it, save the JSON, then run `import-sfxr`. The bank keeps the parameters, which are small, and renders them at load.

## Later: a sound editor

The sound editor will be a separate app, `apps/sound-editor` (not built yet). `apps/editor` stays the level and world editor, the same split as the separate tools in Unity, Godot or Unreal. Its plan:

- edit a bank against its JSON Schema;
- draw synth graphs as node boxes;
- drag bindings over a signal axis;
- audition everything live with the car's signals faked by sliders, or from a recorded drive (a race ghost replays the exact signals);
- import WAVs and sfxr exports through the same functions as the CLI.

Everything it needs is already in `@meridian/audio`, which uses no audio API, so the game and every tool share the same engine.
