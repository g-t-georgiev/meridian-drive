# Events

An event is a course raced for medals. Each world has a list of them, and each one stands as a glowing start marker in free roam. Drive slowly into a marker, or pick the event from the list, and its race starts. At the finish, your time is scored against the event's gold, silver and bronze times, and the best medal and time you have earned are kept.

## Playing

- **Markers.** Each event's start marker is a ring on the ground, 7 m across, with a beam of light in its middle. It is coloured by type: street race red, time attack amber, circuit blue, challenge green. Markers are drawn within 600 m and hidden during races.
- **Starting an event.** Near a marker, a prompt names the event and the stars you have. Drive into the ring below 90 km/h and the event's race starts (at speed you drive straight through).
  - Ending a race on a marker doesn't start it again: drive out of it (20 m) first.
  - Neither does starting the game on one.
- **Events list.** **L** or the **EVENTS** button opens the world's events, with:
  - the stars won, out of all there are;
  - for each event: its type, best time, a line about it and its medal times.

  Click an event to start it.

- **Racing.** Inside an event, the race keys work as usual (R restarts, Esc leaves). The event lasts while its course is set up. Under the race result it shows the medal (★★☆), whether it's new, and the time for the next one.
- **Medals.**
  - A finish at or under the gold time earns gold (3 stars), under silver earns silver (2), under bronze earns bronze (1).
  - A slower finish counts as a run, with no medal.
  - So does running out of time on a countdown course.
  - A replay earns nothing.
- **Progress.** The best medal, the best time and the number of runs for each event are kept in the browser's IndexedDB (the `progress` store of the `meridian-drive` database, beside the race ghosts). In tests, and where the browser refuses storage, they are kept in memory.

## Event files

Events are content files in `content/events/<world>/<id>.json`:

```json
{
  "schemaVersion": 1,
  "id": "hill-sprint",
  "name": "Test hill sprint",
  "description": "Up the test road through three arches.",
  "world": "test",
  "type": "race",
  "course": "hill-sprint",
  "traffic": "light",
  "medals": { "gold": 14, "silver": 16, "bronze": 19 }
}
```

| Field         | What                                                                                                                           |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `type`        | `race`, `time-attack`, `circuit` or `challenge`: how it is listed and the marker's colour                                      |
| `course`      | A course of the same world, in `content/races/<world>/`; the course's kind (sprint, circuit, countdown) decides the race rules |
| `car`         | The car it is meant for (`hero` for now, the only one); optional                                                               |
| `traffic`     | `off`, `light` or `normal`, in place of the course's own traffic level; optional                                               |
| `medals`      | Gold, silver and bronze finish times in seconds, gold the fastest                                                              |
| `marker`      | Where the start marker stands, `[x, z]`; optional, the course's start line by default                                          |
| `description` | One line for the events list; optional                                                                                         |

A file that fails the checks (`parseEvent`) is skipped with a warning in the console. So is an event whose course isn't found in the world.

## Hollywood's events

| Event                           | Type        | Course                  | Length             | Traffic | Gold   | Silver | Bronze |
| ------------------------------- | ----------- | ----------------------- | ------------------ | ------- | ------ | ------ | ------ |
| Runyon Canyon climb             | challenge   | `runyon-canyon`         | 1.1 km             | off     | 1:27.5 | 1:35.0 | 1:46.0 |
| Dirt Mulholland                 | challenge   | `dirt-mulholland`       | 0.75 km            | off     | 52.0   | 56.5   | 1:03.0 |
| Mulholland sprint               | race        | `mulholland-drive`      | 3.4 km             | light   | 3:27.5 | 3:46.0 | 4:12.0 |
| Hollywood Boulevard time attack | time-attack | `boulevard-time-attack` | 2.5 km             | normal  | 1:10.0 | 1:16.0 | 1:25.0 |
| Hollywood block circuit         | circuit     | `hollywood-block`       | 3.1 km lap, 2 laps | off     | 3:49.0 | 4:09.0 | 4:38.0 |
| Hollywood Hills dirt sprint     | challenge   | `hills-dirt`            | 0.46 km            | off     | 40.0   | 43.5   | 48.5   |

**How the courses were laid out.** Each course follows a route on the road graph, made as the editor makes one: picked roads joined by the shortest way (`extendRoute`), then gates set along it by `autoGates`. A few were then adjusted:

- **Mulholland Drive** runs to the end of its route, through the hairpins at the west end. Until the hill roads were levelled across (see [editor.md](editor.md), Earthworks), the cars slid off there, so it used to finish before them.
- **Runyon Canyon** and **Dirt Mulholland** are dirt tracks with no traffic; like the dirt sprint, they allow 10 s or 60 m off the track before a reset.
- **Hollywood Boulevard** has a countdown of 69 s and three bonus gates (+6 s each) on its every other sector.
- **The dirt sprint** allows 10 s or 60 m off its track before a reset.

**How the medal times were set.** A test driver drove each course in the game, with no traffic:

- **The driver:** it followed the route by pure pursuit and set its speed from the bends ahead (lateral grip 3 to 4 m/s², braking 7 m/s²).
- **The bot time:** its fastest clean run, with no resets.
- **Margins:** gold is that time +3 %, silver +12 %, bronze +25 %, each rounded to half a second.
- **The bot runs** (seconds):
  - Mulholland: 201.57 (the whole route; 203.47 for the shorter one before)
  - Runyon Canyon: 84.99
  - Dirt Mulholland: 50.4
  - Boulevard: 68.01
  - Block: 222.38 for 2 laps
  - Dirt: 38.93
- **Traffic:** circuits on city roads are raced with no traffic (as decided for city circuits; closed tracks will have none either). The sprints add traffic, which the bot didn't have, so the margins also cover the time lost to it.

## Where things are

| File                                 | What                                                                 |
| ------------------------------------ | -------------------------------------------------------------------- |
| `packages/world-import/src/event.ts` | Event schema, checks, medals for a time                              |
| `apps/game/src/events/director.ts`   | The world's events: entering one, scoring results                    |
| `apps/game/src/events/progress.ts`   | Progress: what a run earns, the IndexedDB store (in-memory fallback) |
| `apps/game/src/events/systems.ts`    | ECS systems: entering and scoring, the start markers, the screens    |
| `apps/game/src/events/events-hud.ts` | Events list, marker prompt and medal: readout and DOM view           |
| `apps/game/src/storage.ts`           | The game's IndexedDB database, shared by ghosts and progress         |
