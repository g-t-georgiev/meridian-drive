# Races and ghosts

A race is a timed run through a course's gates, against your personal best. Your best run drives beside you as a see-through ghost car.

## Playing

| Key | What it does                                                    |
| --- | --------------------------------------------------------------- |
| R   | Start the world's first course, or restart the current one      |
| C   | Switch to the next course of this world                         |
| Esc | Leave the race (the car stays where it is, free roam continues) |

When a race starts, the car is put on the start line and held on its brakes for a 3-second countdown. Then drive through the gates in order. The next gate has a green banner under its arch, and the finish has a chequered one. At each gate the HUD shows your split against your best: green when you're ahead, red when you're behind. At the finish a card shows your time, whether it's a new personal best and, for an event, the medal and the next one's time.

`?race=<id>` starts that course as the game opens. `?course=<course JSON>` adds a course (in place of a saved one with the same id) and starts it; the editor's **Race here** uses it, so a course can be raced before it is saved.

Courses can also be raced as **events**, for medals, from start markers in free roam: see [events.md](events.md).

Personal bests are kept in the browser's IndexedDB. There is one per world, course and car (the car is identified by a hash of its spec), so a changed car starts a new table.

## Courses

Courses are content files in `content/races/<world>/<id>.json`, loaded for the world being played (`?world=`):

```json
{
  "schemaVersion": 2,
  "id": "hill-sprint",
  "name": "Test hill sprint",
  "world": "test",
  "kind": "sprint",
  "laps": 1,
  "start": { "at": [0, 0], "yaw": 0 },
  "gates": [
    { "at": [0, 100], "heading": 0, "width": 20, "kind": "sector" },
    { "at": [0, 220], "heading": 0, "width": 6, "kind": "slalom", "side": "left" },
    { "at": [0, 340], "heading": 0, "width": 20 }
  ],
  "countdown": 45,
  "route": ["synthetic:0"],
  "offRoute": { "seconds": 4, "metres": 30 }
}
```

- `at` is world metres `[x, z]`. `yaw` and `heading` are radians about +Y, where 0 means towards +Z (the game's convention).
- A gate counts when the car's centre crosses its line forwards, within `width`, in one tick.
- A `sprint` ends at its last gate. A `circuit` ends each lap back through its first gate (put it on the start line), `laps` times.
- `parseCourse` checks the file. A course that fails is skipped with a console warning. A version 1 file (no gate kinds, clock or route) still loads: `migrateCourse` brings it to version 2, its gates checkpoints.

### Gate kinds

| `kind`                 | Looks like                                                             | Counts                                                                                                                                |
| ---------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `checkpoint` (default) | An arch over the road; the finish has a chequered banner               | In order, with a split                                                                                                                |
| `sector`               | Nothing                                                                | A split where the car crosses it. Never required: passing a later gate first skips it, without a split. The finish can't be a sector. |
| `bonus`                | An arch with a gold banner                                             | Like a checkpoint; in a countdown race it adds `bonus` seconds to the clock                                                           |
| `slalom`               | A pole with a flag, blue to pass on its left, red to pass on its right | Only on its `side` of the pole, within `width` metres of it                                                                           |
| `pair`                 | Two orange cones `width` apart                                         | Between the cones (a narrow gate)                                                                                                     |

The green marker shows the next gate to drive through. It skips sectors, hangs over a slalom pole's passing side, and sits low between a cone pair.

### Countdown races

With `countdown`, the clock starts at that many seconds at the green light and counts down (the HUD shows it in amber, red under 10 s). Bonus gates add their seconds, with a "+5.0 s" notice. When it reaches zero the race is over: "Out of time", and the run never becomes a personal best. Without `countdown`, a race is against the clock as before.

### Falling off the map

A car that falls off the edge of the map (or through the ground) goes back onto the route like one that left it ("Off the map: back on the road"), or to its last gate on a course without a route. The clock keeps running, and a replay does it on the same tick. Outside a race, or after the finish, the car goes back to where it came from: a spot on the road it drove, 20 m before it left it, in the same lane and facing the way it was going (on the nearest road if it never was on one, never against the traffic of a one-way road). It counts as fallen once it is 20 m below the nearest road, and below any ground there, and still falling at 12 m/s or more (`apps/game/src/rescue.ts`).

### The route

`route` is the road chain the course follows: road graph edge ids (stable ids, as the editor and the world build use them), in driving order. Each road is driven the way it joins the next. In a race the car is checked against it every tick:

- **Off the route.** The verge is free: up to 6 m beyond the road's edge nothing happens. Further out for `offRoute.seconds` (10 by default), or more than `offRoute.metres` from the road at once (60 by default), the car is put back on the road, standing and facing the way to go, 10 m before the last place it was on it (never further back than its last gate, nor past a gate it missed), with "Off the route: back on the road". After a second out there the HUD counts down: "BACK TO THE ROAD: 8".
- **Where the car is.** It is looked for only near its last place along the route, so a road that crosses or runs beside another part of the route is not taken for it. The clock keeps running. The reset happens in the race system on the tick it is due, so a replay does it on the same tick and still matches.
- **Wrong way.** Driving against the route faster than 3 m/s for a second and a half shows WRONG WAY until the car turns round.
- **Arrows.** Glowing green arrows lie on the road along the whole route, every 25 m and every 10 m in bends, so at a junction they show which road to take.

A course without a route has none of these. If the world's roads no longer have one of the route's ids (an edited road), the course still races, without them, and the console says which ids are missing.

The Hollywood courses follow Mulholland Drive and Hollywood Boulevard, with gates every 300 m, laid out from the road graph. Courses are made and changed in the world editor ([editor.md](editor.md#race-courses)): gates line up with the road they stand on, each gate's kind is picked there, the **Route** tool picks the roads (the shortest way between clicks) and **Auto gates** lays gates out along them. **Save course** writes the file in this layout.

### Traffic

`traffic` sets AI traffic for the race: `off`, `light` or `normal`. Left out, a sprint (a street race from A to B) has **normal** traffic and a circuit has **none** (closed-circuit style). A world that is a race track (`noTraffic` in its manifest) never has any. `trafficSeed` (a 32-bit unsigned integer) picks the traffic; left out, it is made from the course id. The traffic is the same on every attempt until you change the way you drive, and a run with it replays exactly. You meet it as real cars: the ones near you and just ahead are in the physics. No new car appears on the way to the next gate in front of you. See [traffic.md](traffic.md#in-races).

## Ghosts and replays

A run records two things from the moment the car is put on the start line:

- **The traffic it was driven in** (level and seed), when there was any. A replay brings back that traffic, and at the finish its state hash must match too.
- **Every tick's driver input**, in the simulation's 6-byte wire form (`DriverInput::to_wire`), plus the assist levels whenever they change. The physics applies exactly these bytes, so replaying them reproduces the run bit for bit.
- **The chassis pose every 4 ticks**, so the ghost car can be drawn by interpolating keyframes, without simulating it.

The ghost car is the same model, drawn see-through by screen-door dithering (`Material.opacity` swapped in per draw: no sorting, and still depth-tested; a model's own see-through materials, such as glass, are blended instead).

### Why a replay matches exactly

Every attempt starts in a fresh physics world. The terrain along the whole course is loaded first, with tiles added in tile order rather than arrival order, and it stays loaded for the race. Only then is the car spawned on the start line, with the player's assist levels. Nothing from before the race (other bodies, contacts, tiles loaded on the way) reaches the run. Nothing loads or unloads during it either, as long as the car stays within a tile of the course.

A replay (`RaceDirector.replay(ghost)`) goes through exactly the same systems as the run, with the recorded bytes in place of the controls. At the finish, the physics state hash is stored with the ghost. `apps/game/test/race-replay.test.ts` drives the test course, then replays the ghost in the same game and in a new one, and checks that all three hashes match. CI runs it after building the WASM.

If a car leaves the course corridor, the terrain streams around it as usual. That run's ghost still draws correctly from its keyframes, but its inputs are no longer guaranteed to replay exactly.

### Routes over split roads

A route stores road ids, and cutting a road in two in the editor (**Split road**, or a **Junction** on it) gives its pieces new ids when the world is rebuilt. When the editor next opens the rebuilt world, every course whose route ran over a cut road is changed to run over the pieces, in driving order (and over the pieces of a piece cut again), and is saved. Which way the cut road was driven is read from the roads before and after it on the route, or from the start line when it is the route's only road. `splitPieces` (from the edits) and `remapRoute` in `packages/world-import` do the work.

## Where things are

| File                                  | What                                                                                                                             |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `packages/world-import/src/course.ts` | Course schema, validation, gate crossing, the file layout (shared with the editor; `apps/game/src/race/course.ts` re-exports it) |
| `packages/world-import/src/route.ts`  | Routes on the road graph: the path in driving order, shortest way between roads, auto gates (shared with the editor)             |
| `race.ts`                             | Race rules: start lights, splits, sectors, laps, the countdown clock and bonus time, off-route resets and wrong way, in ticks    |
| `ghost.ts`                            | Recorder, wire encoding, keyframe interpolation                                                                                  |
| `run.ts`                              | One attempt: rules plus recording, or a replay                                                                                   |
| `director.ts`                         | Starts and stops attempts, keeps personal bests, owns the gates and ghost                                                        |
| `systems.ts`                          | ECS systems: race input (Input), race step (PostSimulation), ghost (Render)                                                      |
| `race-hud.ts`, `race-scene.ts`        | HUD readout and DOM view; gate arches and the ghost model                                                                        |
| `ghost-store.ts`                      | IndexedDB store for personal bests (in-memory fallback)                                                                          |
