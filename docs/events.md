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

## Where things are

| File                                 | What                                                                 |
| ------------------------------------ | -------------------------------------------------------------------- |
| `packages/world-import/src/event.ts` | Event schema, checks, medals for a time                              |
| `apps/game/src/events/director.ts`   | The world's events: entering one, scoring results                    |
| `apps/game/src/events/progress.ts`   | Progress: what a run earns, the IndexedDB store (in-memory fallback) |
| `apps/game/src/events/systems.ts`    | ECS systems: entering and scoring, the start markers, the screens    |
| `apps/game/src/events/events-hud.ts` | Events list, marker prompt and medal: readout and DOM view           |
| `apps/game/src/storage.ts`           | The game's IndexedDB database, shared by ghosts and progress         |
