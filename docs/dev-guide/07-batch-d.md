# 7. Batch D

**Roadmap phase:** Game modes (events and medals) and Traffic and pedestrians: traffic in Rust, pedestrian AI layers L1–L6. Released in **v0.3.0** (#66).
**PRs:** #50–#67. **Date:** 17 December 2026.

## Traffic in races (#50, #55)

- **Test:** <https://g-t-georgiev.github.io/meridian-drive/?race=boulevard-sprint>, then <https://g-t-georgiev.github.io/meridian-drive/?race=hollywood-block>.
- **Expected:**
  - City races have traffic you meet and can hit. It's seeded, so a replay is exact.
  - The block circuit has no traffic (#55: circuits on normal roads are raced without it).

## Pedestrians v0 (#51)

- **Test:** <https://g-t-georgiev.github.io/meridian-drive/>, drive slowly through a busy street. <https://g-t-georgiev.github.io/meridian-drive/?peds=off> for none.
- **Expected:**
  - Pedestrians walk the sidewalks.
  - They cross at crossings with the signals and react to cars.

## Events and medals (#52, #53, #57)

- **Test:** <https://g-t-georgiev.github.io/meridian-drive/>, press L for the events list. Or drive slowly into a glowing start marker.
- **Expected:**
  - The list shows each event's type, best time, description and medal times.
  - An event starts on the marker. Its message, "drive into the marker to start", shows only near one.
  - At the finish, one card shows the time, the stars, the medal and the next medal's time, with no text on top of other text.
  - At the finish, your time is scored gold, silver or bronze (★★☆). Medals and best times are kept in IndexedDB.
- **Hollywood events:**
  - Boulevard time attack;
  - the block circuit;
  - Mulholland sprint;
  - Runyon Canyon climb (#57);
  - Dirt Mulholland (#57);
  - the Hollywood Hills dirt sprint.
- **More:** [events.md](../events.md).

## Editor: routes follow split roads (#54)

- **What:** a course's route survives a split or a new junction on its roads.
- **Test:** in the editor, split a road a saved course uses, rebuild, then **Race here**.
- **Expected:** the route still follows the road.

## Hillside roads stay level across (#56)

- **Test:** <https://g-t-georgiev.github.io/meridian-drive/?race=runyon-canyon>.
- **Expected:** the car sits flat across the road on hillsides and doesn't slide off its side. This needed the republished world `world-hollywood-v3`.

## Traffic model in Rust (#58)

- **What:** `crates/traffic-core`, run in WASM. It's bit-exact across browsers, and a CI scenario checks that the hash is the same natively and in WASM.
- **Expected:** the same traffic behaviour as before #58.

## Pedestrian AI, layers L1–L6 (#59, #61–#65)

Use the lab: <https://g-t-georgiev.github.io/meridian-drive/?pedlab>.

- **P** puts the nearest pedestrian 30 m ahead, frozen for 4 s.
- **O** puts them there walking.

<https://g-t-georgiev.github.io/meridian-drive/?peddebug> shows the overlay with the normal crowd. More in [pedestrians.md](../pedestrians.md).

| Layer         | PR  | What to do                             | Expected                                                                                                                 |
| ------------- | --- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| L1 perception | #59 | Drive towards pedestrians in `?pedlab` | View cones, lines to the cars each one sees or hears, coloured green to red by scare; labels with traits and top threat. |
| L2 evasion    | #61 | Press O, drive at the walker           | They freeze, step back, sidestep, run, jump or dive, depending on time and traits. The label shows the state.            |
| L3 knock-down | #62 | Press P, drive into them slowly        | Knocked down by severity, then gets up its own way after a while.                                                        |
| L4 bystanders | #63 | Knock someone down near others         | Others scatter, watch, film, help or confront the car (angrier if you stop).                                             |
| L5 voices     | #64 | Sound on, repeat L2–L4                 | Screams, startled, angry, concerned and relieved barks, plus bangs and thuds. Synthetic placeholders.                    |
| L6 polish     | #65 | Watch the crowd                        | Each walks with its own gait, idles with glances.                                                                        |

**Limits:**

- Pedestrians aren't physics bodies: they don't block a car. They do walk around a stopped car and stay out of buildings; to check, stop across a sidewalk and watch.
- They're off in races.
- Cars stop only for someone already on a crossing.
- Voices are synthetic for now: CC0 clips need Georgi's approval of a list first.

## CI (#60, #67)

- #60: every run on `dev` and `main` finishes; only superseded PR runs are cancelled.
- #67: smoke-test images are kept for 2 days, under the run's Artifacts.
