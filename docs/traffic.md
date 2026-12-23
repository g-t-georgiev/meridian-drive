# Traffic

Ambient traffic drives the roads around you in free roam. Races have their own traffic, seeded from the course, so that a run with traffic still replays exactly (see [In races](#in-races)). A world flagged `noTraffic` in its manifest (a race track rather than a city) has none at all.

| URL                 | What it does                                                                   |
| ------------------- | ------------------------------------------------------------------------------ |
| `?traffic=off`      | No traffic                                                                     |
| `?traffic=<number>` | Seeds it (default 1): the same seed and the same driving give the same traffic |

How many cars there are, and how many of the nearest are driven in the physics, come from the quality tier ([perf-budgets.md](perf-budgets.md)): 80 and 8 on high, 60 and 6 on medium, 25 and 3 on low. Low also keeps them within 260 m instead of 380 m.

## Where it runs

The traffic model is written in Rust (`crates/traffic-core`). The game runs it in WebAssembly, in the same module as the physics (`TrafficSim` in `crates/physics-wasm`). `packages/traffic` gives the game a view of it: `Traffic`, with one `TrafficCar` object per car while that car lives, updated after each step. An engine can link the crate natively.

It is in Rust for determinism across browsers. Its maths is IEEE arithmetic and `libm`. A browser's own `Math.sin`, `cos`, `atan2` and `hypot` may round differently from engine to engine, and the model doesn't use them. So race traffic, and a ghost driven through it, replay bit for bit in any browser and natively. CI checks this (see [Determinism](#determinism)).

## The lane graph

`crates/traffic-core/src/lanes.rs` builds the lanes from the road graph:

- **Road lanes.** Every motorway to residential road gets one lane per lane it has, each way. Forward lanes run from the road's start to its end, backward lanes the other way, both on the right of the divider. Service roads and tracks stay empty. A lane stops 8 m short of each junction (at most a third of the road), so a turn through the junction has room.
- **Jogs.** Where a road splits in two, the map often draws a short slanting piece from one centreline to the other. A lane starts after such a piece (within 20 m of the junction, no further sideways than half the road) when the road then lines up with another one there, so traffic drives straight past it.
- **Connectors.** Through each junction, every lane coming in joins every other road going out, by a smooth curve. Lanes and curves never fold back on themselves, however tight the corner. It joins the lane at the same position from the divider, or the outermost one there is. Straight on, where the numbers of lanes differ, it joins the lane that lies straight ahead. A dead end gets a U-turn.
- **Conflicts.** Two connectors of a junction conflict when they come from different lanes and either cross or end in the same lane.
- **Speeds.** Each point of a lane has the most it may be driven at: the road's speed limit (by class where OSM has none), and on a bend whatever keeps the sideways acceleration within 2.5 m/s².

- **Tunnels.** A tunnel that isn't opened as an underpass ([hybrid-maps.md](hybrid-maps.md)) isn't built, so it has no lanes: its road ends there.

Hollywood has 2,753 road lanes and 4,134 connectors through 901 junctions.

## Driving

`crates/traffic-core/src/traffic.rs`, one step per 120 Hz tick:

- **Following.** Each car's acceleration comes from the Intelligent Driver Model (`idm.rs`: 1.4 m/s² up, 2.2 m/s² comfortable braking, 2.5 m gap, 1.3 s headway). It brakes for the nearest car ahead along its planned lanes, your car when it is in one of those lanes, and, at a junction it may not enter yet, the stop line. It wants its own pace (85 to 108 % of the limit), eased down ahead of bends and slower lanes.
- **Yielding.** A car asks to enter a junction once it is within braking distance of it. Each step takes the requests in priority order: the higher road class first, then the nearer car, then the older one. A request is granted when its connector conflicts with none already held, and none asked for by a car ahead of it in that order. A granted car holds its connector until it is through. A car that has waited 12 s goes first.
- **Turning.** A kinematic car's front axle is on its lane and its rear axle is pulled along behind it (2.7 m back), as on a real car. The lane is a line with corners, but the car only turns by driving: around its rear axle, never sideways or on the spot.
- **Turns.** Each car plans 220 m ahead, picking at each junction: straight on three times as likely as a turn, a U-turn only at a dead end.
- **Spawning.** At the start, cars appear anywhere within the tier's radius (380 m, 260 m on low). After that they appear between 160 m and that radius, out of sight, at least 30 m from another car in the lane. They are dropped 60 m beyond it, at a dead end, or when stuck for a minute more than 100 m away.

- **Reacting to you.** A car brakes for your car in its lanes. When your car closes in fast (more than 4 m/s faster, within 45 m, within 4 m of its lane), from behind or head-on, the car moves over within its lane, up to 1.4 m, away from your side (to the kerb when you are dead behind or ahead), and sounds its horn: `Traffic.honks` lists the cars that did in the last step, at most one horn per car every 3 s. The game passes them to `TrafficDirector.onHonk`, a hook for a horn sound (the sound bank has no horn yet). It eases back once you have gone. It moves over no faster than about a third of its speed, so a standing car stays put. A physical car's driver aims that far to the side.

## Near you: physics cars

Traffic cars are your car (its physics and model), repainted in six colours. They share your car's models, repainted per car through the draw item's material map, so all of them draw as one instanced batch per part: 25 cars add 16 batches. They have two levels of detail (`apps/game/src/traffic/traffic-system.ts`):

- **Kinematic** (most cars). The traffic model moves them along their lanes. Each is an entity with a `Pose` and a `CarModel`, drawn by the car render system. It sits on the road surface at ride height, nose up or down with the grade.
- **Physical** (the nearest, within 70 m). The car is spawned in the physics where it was, moving at its speed with its wheels rolling (`set_car_speed`, no skid). It gets `CarBody`, `CarTelemetry` and `CarInput`, so the physics and car systems run it like yours, and you can hit it.
  - A `LaneDriver` steers it by pure pursuit towards a point 6 to 28 m ahead on its lanes, with pedals for the model's acceleration. It holds a stop on the handbrake (holding the brake at a standstill would put an automatic into reverse).
  - Its position and speed go back into the model each tick (`Traffic.sync`).
  - Beyond 95 m it goes back to kinematic (`Traffic.release`), from where it got to and the way it points, and eases back to the middle of its lane.
  - A car more than 4 m off its lane for 8 s is a wreck and is taken away.

## In races

A race has traffic by its course's `traffic` level: by default **normal** for a sprint (a street race) and **off** for a circuit (closed-circuit style); a course can set `off`, `light` or `normal` itself. On a race track world (`noTraffic`), never.

- **Its own traffic.** When an attempt is set up, the ambient traffic and the last attempt's are taken away, and a fresh traffic model is made, seeded from the course (`trafficSeed`, or a hash of its id). It is stepped on every tick from the run's first, in the same order as everything else in the fixed step, and only then.
- **Fixed settings.** How much traffic and how many physics cars are fixed per level (`apps/game/src/race/race-traffic.ts`), not taken from the quality tier, so a run driven on a phone replays the same on a desktop: light is 10 cars with 3 in the physics, normal 22 with 5, within 300 m.
- **The cars you are about to meet are real.** Besides the nearest within 70 m, cars up to 150 m ahead of you (in front of your heading) go into the physics first. You hit them and they hit you, and both cars feel it (no damage yet).
- **The way to the next gate stays clear.** No car appears within the gate's half-width plus 6 m of the line from your car to the next gate (up to 250 m ahead). Cars already there still drive through.
- **Replays.** The ghost keeps the traffic it was driven in (level and seed), and a replay brings back exactly that, whatever the course says now. At the finish the ghost also keeps the traffic's state hash. `apps/game/test/race-replay.test.ts` drives into a traffic car, then replays the run in a new game: the physics hash and the traffic hash match.
- **The ghost car** is only drawn. It touches nothing, and the traffic doesn't see it.

### Towards multiplayer

The same pieces carry over to races with other players. The traffic is a pure function of its seed and what it is given each tick: the step, the focus and the obstacles (the players' cars). A server that owns the race can run it, from the course's seed, in the same fixed step as the physics. It then sends the clients the traffic's state (or only its seed and the ticks of anything that changed it) along with the cars'. The clients draw it and predict it between updates. Two changes are needed: every player's car is an obstacle (today only yours is), and which cars are in the physics is decided around all of them. The traffic hash gives the server and the clients a cheap check that they agree.

## Determinism

The model uses a seeded generator (mulberry32) and fixed orders: cars by id, requests by priority, lanes by id. The same seed, with the same focus and obstacles each step, gives the same traffic. In the game, two runs with the same seed and driving give the same traffic and the same physics state hash (`apps/game/test/traffic.test.ts`).

Across platforms: `traffic_core::scenario::reference_hash` runs 80 cars on an 8 × 8 grid for 60 s. Around them, a player car laps a block, with a keep-clear zone ahead of it and its two nearest cars driven as physical ones. CI's determinism matrix runs that scenario natively (`cargo run --release -p traffic-core --example traffic-reference`) and in WebAssembly (`packages/physics` `hashes:wasm`), and requires the same hash.

## Cost

0.1 ms a step for 60 cars in Hollywood on a desktop (in WebAssembly, copying the cars' state out included): about 0.2 ms of a 60 Hz frame, against a budget of 1 ms (`trafficMs`). The physical cars' physics counts in the physics budget. `packages/traffic/test` checks a step of the medium tier's 60 cars on a grid against the budget.

## Pedestrians

Pedestrians walk the sidewalks around the player: see [pedestrians.md](pedestrians.md).

## Where things are

| File                                      | What                                             |
| ----------------------------------------- | ------------------------------------------------ |
| `crates/traffic-core/src/lanes.rs`        | Lane graph: lanes, connectors, conflicts, speeds |
| `crates/traffic-core/src/idm.rs`          | Car-following model                              |
| `crates/traffic-core/src/traffic.rs`      | Traffic: following, yielding, plans, spawning    |
| `crates/traffic-core/src/scenario.rs`     | Test grids, the cross-platform reference run     |
| `crates/physics-wasm/src/traffic.rs`      | `TrafficSim`: the model in the WASM module       |
| `packages/traffic/src/traffic.ts`         | The game's view of the model: cars, steps        |
| `packages/traffic/src/driver.ts`          | Drives a physics car along its lanes             |
| `packages/traffic/src/rng.ts`             | Seeded random numbers (the crowd's)              |
| `packages/traffic/src/sidewalks.ts`       | Sidewalk graph: sidewalks, corners, crossings    |
| `packages/traffic/src/crowd.ts`           | Pedestrians: walking, crossing, reacting         |
| `apps/game/src/traffic/pedestrians.ts`    | Pedestrian entities, the figure, the systems     |
| `apps/game/src/traffic/traffic-system.ts` | Entities, levels of detail, the system           |
| `apps/game/src/race/race-traffic.ts`      | Race traffic: levels, defaults, seed             |
