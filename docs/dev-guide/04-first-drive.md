# 4. First drive (batch A)

**Roadmap phase:** Vertical slice: the first part of LA, the game client and the preview. Released in **v0.1.0** (#41).
**PRs:** #25–#29. **Date:** 16 December 2026.

| Feature                                              | PR  | Test                                                           | Expected                                                                                                             |
| ---------------------------------------------------- | --- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Hollywood + Mulholland area and the world build      | #25 | `bun run --filter @meridian/world-import area hollywood`       | The area built into `data/world/hollywood/`.                                                                         |
| Game client: physics, streamed terrain, chase camera | #26 | <https://g-t-georgiev.github.io/meridian-drive/>               | You start on a Hollywood street. W A S D drives; the camera follows smoothly. Terrain loads around you as you drive. |
| Generated test world                                 | #26 | <https://g-t-georgiev.github.io/meridian-drive/?world=test>    | A small generated world with a hill road; loads in seconds.                                                          |
| Roads, bridge decks, buildings and shaded ground     | #27 | <https://g-t-georgiev.github.io/meridian-drive/>               | Asphalt roads with markings, bridges over gaps, extruded buildings, ground shaded by slope.                          |
| Speed, gear and rpm HUD; telemetry overlay           | #28 | <https://g-t-georgiev.github.io/meridian-drive/>, then press T | Speed, gear and rpm bottom right. T adds telemetry: wheel slip, tyre loads and temperatures, assists and surface.    |
| Play-test preview on GitHub Pages                    | #29 | <https://g-t-georgiev.github.io/meridian-drive/>               | The preview is rebuilt on every merge into `dev` (Actions → "Play-test preview").                                    |

**Limits:**

- Single player only.
- No day and night cycle in the game: a fixed sun.
- Some OpenStreetMap roads are missing their names or lane counts.
