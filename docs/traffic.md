# Traffic

Ambient traffic drives the roads around you in free roam. It is off in races: an attempt starts in a clean physics world, with your car alone, so that it replays exactly.

| URL                 | What it does                                                                   |
| ------------------- | ------------------------------------------------------------------------------ |
| `?traffic=off`      | No traffic                                                                     |
| `?traffic=<number>` | Seeds it (default 1): the same seed and the same driving give the same traffic |

How many cars there are, and how many of the nearest are driven in the physics, come from the quality tier ([perf-budgets.md](perf-budgets.md)): 80 and 8 on high, 60 and 6 on medium, 25 and 3 on low. Low also keeps them within 260 m instead of 380 m.

## The lane graph

`packages/traffic/src/lanes.ts` builds the lanes from the road graph:

- **Road lanes.** Every motorway to residential road gets one lane per lane it has, each way. Forward lanes run from the road's start to its end, backward lanes the other way, both on the right of the divider. Service roads and tracks stay empty. A lane stops 8 m short of each junction (at most a third of the road), so a turn through the junction has room.
- **Connectors.** Through each junction, every lane coming in joins every other road going out, by a smooth curve. It joins the lane at the same position from the divider, or the outermost one there is. A dead end gets a U-turn.
- **Conflicts.** Two connectors of a junction conflict when they come from different lanes and either cross or end in the same lane.
- **Speeds.** Each point of a lane has the most it may be driven at: the road's speed limit (by class where OSM has none), and on a bend whatever keeps the sideways acceleration within 2.5 m/s².

Hollywood has 2,753 road lanes and 4,134 connectors through 901 junctions.

## Driving

`packages/traffic/src/traffic.ts`, one step per 120 Hz tick:

- **Following.** Each car's acceleration comes from the Intelligent Driver Model (`idm.ts`: 1.4 m/s² up, 2.2 m/s² comfortable braking, 2.5 m gap, 1.3 s headway). It brakes for the nearest car ahead along its planned lanes, your car when it is in one of those lanes, and, at a junction it may not enter yet, the stop line. It wants its own pace (85 to 108 % of the limit), eased down ahead of bends and slower lanes.
- **Yielding.** A car asks to enter a junction once it is within braking distance of it. Each step takes the requests in priority order: the higher road class first, then the nearer car, then the older one. A request is granted when its connector conflicts with none already held, and none asked for by a car ahead of it in that order. A granted car holds its connector until it is through. A car that has waited 12 s goes first.
- **Turns.** Each car plans 220 m ahead, picking at each junction: straight on three times as likely as a turn, a U-turn only at a dead end.
- **Spawning.** At the start, cars appear anywhere within the tier's radius (380 m, 260 m on low). After that they appear between 160 m and that radius, out of sight, at least 30 m from another car in the lane. They are dropped 60 m beyond it, at a dead end, or when stuck for a minute more than 100 m away.

## Near you: physics cars

Traffic cars are your car (its physics and model), repainted in six colours. They share your car's models, repainted per car through the draw item's material map, so all of them draw as one instanced batch per part: 25 cars add 16 batches. They have two levels of detail (`apps/game/src/traffic/traffic-system.ts`):

- **Kinematic** (most cars). The traffic model moves them along their lanes. Each is an entity with a `Pose` and a `CarModel`, drawn by the car render system. It sits on the road surface at ride height, nose up or down with the grade.
- **Physical** (the nearest, within 70 m). The car is spawned in the physics where it was, moving at its speed with its wheels rolling (`set_car_speed`, no skid). It gets `CarBody`, `CarTelemetry` and `CarInput`, so the physics and car systems run it like yours, and you can hit it.
  - A `LaneDriver` steers it by pure pursuit towards a point 6 to 28 m ahead on its lanes, with pedals for the model's acceleration. It holds a stop on the handbrake (holding the brake at a standstill would put an automatic into reverse).
  - Its position and speed go back into the model each tick (`Traffic.sync`).
  - Beyond 95 m it goes back to kinematic, from where it got to.
  - A car more than 4 m off its lane for 8 s is a wreck and is taken away.

## Determinism

The model uses a seeded generator (mulberry32) and fixed orders: cars by id, requests by priority, lanes by id. The same seed, with the same focus and obstacles each step, gives the same traffic. In the game, two runs with the same seed and driving give the same traffic and the same physics state hash (`apps/game/test/traffic.test.ts`).

## Cost

0.13 ms a step for 60 cars in Hollywood on a desktop: about 0.26 ms of a 60 Hz frame, against a budget of 1 ms (`trafficMs`). The physical cars' physics counts in the physics budget. `packages/traffic/test` checks a step of the medium tier's 60 cars on a grid against the budget.

## Where things are

| File                                      | What                                             |
| ----------------------------------------- | ------------------------------------------------ |
| `packages/traffic/src/lanes.ts`           | Lane graph: lanes, connectors, conflicts, speeds |
| `packages/traffic/src/idm.ts`             | Car-following model                              |
| `packages/traffic/src/traffic.ts`         | Traffic: following, yielding, plans, spawning    |
| `packages/traffic/src/driver.ts`          | Drives a physics car along its lanes             |
| `packages/traffic/src/rng.ts`             | Seeded random numbers                            |
| `apps/game/src/traffic/traffic-system.ts` | Entities, levels of detail, the system           |
