# 5. Batch B

**Roadmap phase:** Vertical slice, the rest of it: the editor v0, audio, one race, the hero car and the phone budget. Released in **v0.1.0** (#41).
**PRs:** #30–#42. **Dates:** 16–17 December 2026.

## World editing

- **Hybrid-map edits (#30):** edits in `content/worlds/<area>/edits.json` are applied over the OpenStreetMap import at build time ([hybrid-maps.md](../hybrid-maps.md)).
- **Overview pyramid (#31):** coarse far tiles for big maps, so the whole map draws when you zoom out ([world-overview.md](../world-overview.md)).
- **World editor v0 and 3D (#32, #34):**
  - **Run it:** `bun run --filter @meridian/editor dev`, then <http://localhost:5191/?world=hollywood>.
  - **Expected:** the whole map in 3D, zooming down to street level with the game's own meshes. S selects a road and its handles can be dragged. Ctrl+S saves.
- **Road earthworks (#40):**
  - **What:** a road with its own height shapes the ground under it: an embankment or cut, with a bridge deck above about 4 m. In the editor, pick **Ground** → auto, embankment or bridge for a road.
  - **Expected:** after a rebuild, the road sits on a slope of earth or on a deck in both the editor and the game, never floating.

## Audio (#33, #38)

- **Engine, tyre, wind and surface sounds (#33).**
  - **Test:** <https://g-t-georgiev.github.io/meridian-drive/>. Press a key or click once, then drive. M mutes, − and = change the volume.
  - **Expected:**
    - The engine follows rpm and load, the tyres squeal when sliding, and wind rises with speed.
    - Gravel and dirt sound different from asphalt.
    - The volume is remembered (`localStorage` `meridian.volume`).
- **Sounds as data (#38):** `content/audio/car.json`, checked against a JSON schema. A sound can be a file, a synth graph or an sfxr preset, and WAV files can be imported ([audio.md](../audio.md)).
  - **Test:** `vp test packages/audio`.

## Races with a replayable ghost (#35)

- **Test:** <https://g-t-georgiev.github.io/meridian-drive/?race=boulevard-sprint>, or press R in free roam. C switches course, Esc leaves.
- **Expected:**
  - A countdown, then gates to drive through and a timer.
  - At the finish, your time.
  - On the next attempt, a translucent ghost of your best run drives with you. Ghosts are kept in IndexedDB.

## The hero car (#36)

- **What:** a generated GT, the default car: `crates/vehicle/cars/hero-gt.json`, with three levels of detail and tyre temperature and wear switched on ([hero-car.md](../hero-car.md)).
- **Test:** <https://g-t-georgiev.github.io/meridian-drive/>. Compare with <https://g-t-georgiev.github.io/meridian-drive/?car=sample>, the plain physics sample.
- **Expected:** a sleek red GT with spinning, steering wheels.

## Quality tiers, touch controls and the phone budget (#37)

- **Test:** <https://g-t-georgiev.github.io/meridian-drive/?quality=low>, <https://g-t-georgiev.github.io/meridian-drive/?quality=medium>, <https://g-t-georgiev.github.io/meridian-drive/?quality=high>, and <https://g-t-georgiev.github.io/meridian-drive/?touch> on a desktop. On a phone, open <https://g-t-georgiev.github.io/meridian-drive/>.
- **Expected:**
  - Low runs at 30 fps with fewer effects and on-screen buttons: ◀ ▶, GO, BRAKE, HAND, RACE, DATA.
  - Medium and high have sharper shadows and more detail.
- **CI:** checks the first download stays under 50 MB, and draw calls stay within each tier's budget.

## Maintenance

- #39 makes the FFI allocation test count only its own thread.
- #42 renames the reference examples to `physics-reference` and `vehicle-reference`.
