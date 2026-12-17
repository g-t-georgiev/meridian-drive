# Races and ghosts

A race is a timed run through a course's gates, against your personal best. Your best run drives beside you as a see-through ghost car.

## Playing

| Key | What it does                                                    |
| --- | --------------------------------------------------------------- |
| R   | Start the world's first course, or restart the current one      |
| C   | Switch to the next course of this world                         |
| Esc | Leave the race (the car stays where it is, free roam continues) |

When a race starts, the car is put on the start line and held on its brakes for a 3-second countdown. Then drive through the gates in order. The next gate has a green banner under its arch, and the finish has a chequered one. At each gate the HUD shows your split against your best: green when you're ahead, red when you're behind. At the finish it shows your time and whether it's a new personal best.

`?race=<id>` starts that course as the game opens. `?course=<course JSON>` adds a course (in place of a saved one with the same id) and starts it; the editor's **Race here** uses it, so a course can be raced before it is saved.

Personal bests are kept in the browser's IndexedDB. There is one per world, course and car (the car is identified by a hash of its spec), so a changed car starts a new table.

## Courses

Courses are content files in `content/races/<world>/<id>.json`, loaded for the world being played (`?world=`):

```json
{
  "schemaVersion": 1,
  "id": "hill-sprint",
  "name": "Test hill sprint",
  "world": "test",
  "kind": "sprint",
  "laps": 1,
  "start": { "at": [0, 0], "yaw": 0 },
  "gates": [{ "at": [0, 100], "heading": 0, "width": 20 }]
}
```

- `at` is world metres `[x, z]`. `yaw` and `heading` are radians about +Y, where 0 means towards +Z (the game's convention).
- A gate counts when the car's centre crosses its line forwards, within `width`, in one tick.
- A `sprint` ends at its last gate. A `circuit` ends each lap back through its first gate (put it on the start line), `laps` times.
- `parseCourse` checks the file. A course that fails is skipped with a console warning.

The Hollywood courses follow Mulholland Drive and Hollywood Boulevard, with gates every 300 m, laid out from the road graph. Courses are made and changed in the world editor ([editor.md](editor.md#race-courses)): gates line up with the road they stand on, and **Save course** writes the file in this layout.

## Ghosts and replays

A run records two things from the moment the car is put on the start line:

- **Every tick's driver input**, in the simulation's 6-byte wire form (`DriverInput::to_wire`), plus the assist levels whenever they change. The physics applies exactly these bytes, so replaying them reproduces the run bit for bit.
- **The chassis pose every 4 ticks**, so the ghost car can be drawn by interpolating keyframes, without simulating it.

The ghost car is the same model, drawn see-through by screen-door dithering (`Material.opacity` in the renderer: no sorting, and still depth-tested).

### Why a replay matches exactly

Every attempt starts in a fresh physics world. The terrain along the whole course is loaded first, with tiles added in tile order rather than arrival order, and it stays loaded for the race. Only then is the car spawned on the start line, with the player's assist levels. Nothing from before the race (other bodies, contacts, tiles loaded on the way) reaches the run. Nothing loads or unloads during it either, as long as the car stays within a tile of the course.

A replay (`RaceDirector.replay(ghost)`) goes through exactly the same systems as the run, with the recorded bytes in place of the controls. At the finish, the physics state hash is stored with the ghost. `apps/game/test/race-replay.test.ts` drives the test course, then replays the ghost in the same game and in a new one, and checks that all three hashes match. CI runs it after building the WASM.

If a car leaves the course corridor, the terrain streams around it as usual. That run's ghost still draws correctly from its keyframes, but its inputs are no longer guaranteed to replay exactly.

## Where things are

| File                                  | What                                                                                                                             |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `packages/world-import/src/course.ts` | Course schema, validation, gate crossing, the file layout (shared with the editor; `apps/game/src/race/course.ts` re-exports it) |
| `race.ts`                             | Race rules: countdown, splits, laps, times in ticks                                                                              |
| `ghost.ts`                            | Recorder, wire encoding, keyframe interpolation                                                                                  |
| `run.ts`                              | One attempt: rules plus recording, or a replay                                                                                   |
| `director.ts`                         | Starts and stops attempts, keeps personal bests, owns the gates and ghost                                                        |
| `systems.ts`                          | ECS systems: race input (Input), race step (PostSimulation), ghost (Render)                                                      |
| `race-hud.ts`, `race-scene.ts`        | HUD readout and DOM view; gate arches and the ghost model                                                                        |
| `ghost-store.ts`                      | IndexedDB store for personal bests (in-memory fallback)                                                                          |
