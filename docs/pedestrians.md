# Pedestrians

Pedestrians walk the sidewalks around you in free roam (`?peds=off` turns them off). How many, and how far out they are drawn, come from the quality tier ([perf-budgets.md](perf-budgets.md)). A `noTraffic` world has none.

- **The sidewalk graph** (`packages/traffic/src/sidewalks.ts`) is built from the road graph:
  - **Sidewalks.** Every street (not motorways, trunk roads, service roads, tracks or tunnels) gets one on each side, 2 m beyond its kerb, cut back from each junction. A sidewalk that would run on another road's carriageway (one side of a divided road, a slip road) is left out.
  - **Corners.** Round each junction, each road's sidewalk is joined to the next road's.
  - **Crossings.** Where three or more roads meet, and at dead ends, each road gets a crossing. At a junction of four or more roads with a main road (tertiary or above), the crossings have walk signals: two phases, opposite legs together, 20 s each.
  - Hollywood has 1,739 sidewalks.
- **Walking** (`crowd.ts`). Each pedestrian walks at its own pace (1.1 to 1.6 m/s) and picks a way at each node: rarely straight back, a crossing less often than staying on its side.
- **Crossing.** A pedestrian waits at the kerb until the signal shows walk (if there is one) and no vehicle within 45 m would reach the crossing within 5 s. While it is on a crossing, it is an obstacle for traffic, which stops for it (but doesn't swerve or honk at it).
- **Reacting to cars.** A vehicle coming at it within 14 m, faster than 3 m/s, makes it step back from the road (up to 2.5 m); over 10 m/s it runs. The fright lasts 1.5 s, then it walks back onto its path.
- **Spawning.** Pedestrians appear on sidewalks around you (out of sight once started) and are dropped when far away.
- **Level of detail.** Beyond 80 m they are stepped every 4th tick, with that tick's time. Only those within the tier's draw distance are drawn.
- **Drawing.** One low-poly figure (legs, torso and arms, head and hands), repainted per look (six), so all of them draw as 3 instanced batches. A bob and a sway as they walk.

## Backlog

- **Pedestrians as physics and hit targets.** They aren't in the physics yet, so a car that reaches one goes through it. They should either dodge in time or be knocked down, without ragdolls. The design is still to be decided with Georgi.
- **Walking footpaths.** Footways and paths from the map data, not only the sidewalks along roads.
- **Cars obeying the walk signals.** Today cars stop only for a pedestrian already on a crossing.
- **Pedestrians in races.** They are off in races now, because they steer the race's traffic and an attempt must replay exactly. They can join races once the traffic model runs in the Rust core.

## Where things are

| File                                   | What                                          |
| -------------------------------------- | --------------------------------------------- |
| `packages/traffic/src/sidewalks.ts`    | Sidewalk graph: sidewalks, corners, crossings |
| `packages/traffic/src/crowd.ts`        | Pedestrians: walking, crossing, reacting      |
| `apps/game/src/traffic/pedestrians.ts` | Pedestrian entities, the figure, the systems  |
