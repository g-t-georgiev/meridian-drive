# 4. First drive (batch A)

**Roadmap phase:** Vertical slice: the first part of LA, the game client and the preview. Released in **v0.1.0** (#41).
**PRs:** #25–#29. **Date:** 16 December 2026.

| Feature                                              | PR  | Test                                                           | Expected                                                                                                                                                                                  |
| ---------------------------------------------------- | --- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hollywood + Mulholland area and the world build      | #25 | `bun run --filter @meridian/world-import area hollywood`       | The area built into `data/world/hollywood/`.                                                                                                                                              |
| Game client: physics, streamed terrain, chase camera | #26 | <https://g-t-georgiev.github.io/meridian-drive/>               | You start on a Hollywood street. W A S D drives; the camera follows smoothly. Terrain loads around you as you drive.                                                                      |
| Generated test world                                 | #26 | <https://g-t-georgiev.github.io/meridian-drive/?world=test>    | A small generated world with a hill road; loads in seconds.                                                                                                                               |
| Roads, bridge decks, buildings and shaded ground     | #27 | <https://g-t-georgiev.github.io/meridian-drive/>               | Asphalt roads with markings, bridges over gaps, extruded buildings, ground shaded by slope.                                                                                               |
| Speed, gear and rpm HUD; telemetry overlay           | #28 | <https://g-t-georgiev.github.io/meridian-drive/>, then press T | Speed, gear and rpm bottom right. All HUD text sits on dark panels, readable against sky and pale ground. T adds telemetry: wheel slip, tyre loads and temperatures, assists and surface. |
| Play-test preview on GitHub Pages                    | #29 | <https://g-t-georgiev.github.io/meridian-drive/>               | The preview is rebuilt on every merge into `dev` (Actions → "Play-test preview").                                                                                                         |

**Added since:** a car that falls off the map is put back.

- **Test:** in <https://g-t-georgiev.github.io/meridian-drive/?at=1400,927>, drive east along Hollywood Boulevard until the ground ends.
- **Expected:** after a short fall you stand on the boulevard again, in the lane you drove and facing the way you were going, 20 m before the place you left the road. The road ends about 250 m before the map does there. AI cars don't drive off: they leave at the end of a road that leads nowhere. In a race you go back to your last gate, with "Off the map: back to the last gate" ([race.md](../race.md#falling-off-the-map)).

**Added since:** the camera keeps the car in view under and beside things.

- **Test:** in <https://g-t-georgiev.github.io/meridian-drive/?at=188,-816>, stop under the bridge and turn around. Then back the car against a wall.
- **Expected:** the camera stays under the bridge with the car. When a wall, pillar or hillside is between them, it moves in front of it at once and eases back out as you drive away. Right against a wall it rises and looks over the roof. Other cars don't move it.

**Added since:** the car stands still when you let go of everything (auto-hold).

- **Test:** in <https://g-t-georgiev.github.io/meridian-drive/>, press nothing for half a minute. The start is on a slight downhill slope. Then drive off, let go at speed, and stop on a hill.
- **Expected:** the car stays where it is and reads 0 km/h, on hills too. It drives off at once when you accelerate, and still rolls on when you let go at speed ([vehicle](../../crates/vehicle/README.md#standing-still)).

**Limits:**

- Single player only.
- No day and night cycle in the game: a fixed sun.
- Some OpenStreetMap roads are missing their names or lane counts.
