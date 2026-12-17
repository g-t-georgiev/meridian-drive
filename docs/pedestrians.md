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
- **Perception** (L1 of [the plan](#reacting-to-cars-the-plan), built). Every pedestrian within 60 m of a moving or honking car works out each step what it has noticed of the cars, and the threat each poses. It runs in the Rust core (`crates/traffic-core/src/perception.rs`, in the physics WASM module), so it is the same in every browser. Nothing acts on it yet: the step-back above stays until L2.
  - **Traits**, seeded by the pedestrian's id: a reaction time of 0.2 to 1.2 s (slower when less agile), attentiveness, a phone (one in five: a 35° half-cone instead of 100°, a shorter reach, and a third less hearing), agility by age, and a temperament.
  - **Noticing.** Seen inside the view cone out to 70 m times its attentiveness. Heard within 2 m per m/s of the car's speed (at most 35 m), or 60 m for a horn. A car out of sight and earshot is remembered for 1.5 s.
  - **Reacting.** A car counts as reacted to once it has been noticed for the reaction time.
  - **Threat.** The time to collision assumes the car keeps its course and the pedestrian stands still: it is the time until the car's path is within 1.6 m. The margin is that time less the reaction time still to come (negative: too late). The scare (0 to 1) grows with the closing speed (most at 15 m/s) and with how soon (nothing beyond 4 s). A near miss, its path within 4.5 m, scares half as much at most. A horn adds 0.2.
  - **Cost.** 160 pedestrians among a few cars take under 0.1 ms per step.
  - **`?pedlab`** doubles the pedestrians and draws their perception over the game (`?peddebug` draws it alone): each view cone (drawn up to 10 m), a line to each car seen or heard, coloured green to red by scare, and labels with the traits and the top threat.
- **Spawning.** Pedestrians appear on sidewalks around you (out of sight once started) and are dropped when far away.
- **Level of detail.** Beyond 80 m they are stepped every 4th tick, with that tick's time. Only those within the tier's draw distance are drawn.
- **Drawing.** One low-poly figure (legs, torso and arms, head and hands), repainted per look (six), so all of them draw as 3 instanced batches. A bob and a sway as they walk.

## Backlog

- **Pedestrians as physics and hit targets.** They aren't in the physics yet, so a car that reaches one goes through it. The design is decided and planned in layers: see [Reacting to cars: the plan](#reacting-to-cars-the-plan) below.
- **Walking footpaths.** Footways and paths from the map data, not only the sidewalks along roads.
- **Cars obeying the walk signals.** Today cars stop only for a pedestrian already on a crossing.
- **Pedestrians in races.** They are off in races now, because they steer the race's traffic and an attempt must replay exactly. They can join races once the traffic model runs in the Rust core.

## Reacting to cars: the plan

This is the plan Georgi agreed for how pedestrians and cars meet. It is built in layers, each its own PR, tested and playable before the next one starts. Work starts after the traffic core moves to Rust. Ideally the pedestrians' decisions live in the same Rust crate, so they are deterministic too.

### Architecture

- **A layered behaviour per pedestrian**, chosen by utility AI. Each layer only adds states and their scores; it doesn't change the layers below.
- **A shared blackboard** holds the threats each pedestrian sees and the events of the street ("pedestrian hit at X by car Y", "car stopped", "horn"). Later layers subscribe to those events rather than changing earlier code.
- **Determinism.** Every choice comes from seeds, so it can work in races and replays later.
- **AI level of detail.** Only pedestrians near fast cars run the full model.
- **A sandbox scene.** Each layer ships with tests and with `?pedlab`, a scene where its scenarios can be set off on purpose.

### L1: perception and threat

- **Traits.** Each pedestrian has seeded traits:
  - a reaction time of 0.2 to 1.2 s;
  - attentiveness, including being distracted on a phone;
  - agility, by age and build;
  - temperament (used by L4).
- **Noticing a car.** They see it inside a view cone and hear it by its speed and its horn.
- **Threat.** The time to collision is weighed against the reaction time. A scare factor comes from the car's approach speed and the time to collision.
- **Debug overlay.** It shows view cones, the threats noticed, the time to collision and the scare.
- **Built** (see Perception above). The blackboard of street events starts with L2, its first reader.

### L2: evasion

- **Responses.** Each response is weighted by the scare, the agility and some randomness:
  - freeze for a moment;
  - step back;
  - sidestep;
  - run clear;
  - jump, dive or throw themselves away.
- **Direction.** Away from the car's path and toward free space, not into walls or other cars.
- **Variety.** Several animation variants and randomized timing, so no two dodges look the same.

### L3: contact, knock-down and getting up

- **Outcomes.**
  - With enough time: a clean dodge.
  - With a dodge started too late: a glancing hit.
  - With no time: a hit.
- **Knock-down.** It is procedural: a simple articulated body or blended fall poses, with no ragdoll library at first. The pedestrian slides or tumbles from the impulse. There is no gore and no blood.
- **Getting up.** The hit's severity (its impulse) sets how long they stay on the ground. The timing and the way they get up vary.
  - If the car is still close, they get up fast and run or walk away quickly, afraid of being hit again.
  - If the car is at a safe distance, they get up calmly: they shake off the dust, rub an arm or limp, depending on how bad the hit was.

### L4: bystanders

- **The car stays close or keeps moving.** Most pedestrians nearby scatter.
- **The car stops.** Bystanders react in different ways:
  - some come to help the victim: they kneel and help them up;
  - some come at the car angrily: they yell, gesture and bang on it (a hit on the hood or a window, as a small impulse with a sound);
  - others film or watch.
- **Variety.** The mix is weighted by each pedestrian's temperament and some randomness, with several variants of each, so nothing repeats.

### L5: voice barks

- **The voice bank** is data-driven, in `content/audio`.
  - Categories: scream, startled, angry ("Get out of here!", "What are you doing?!"), concerned or helping, relieved.
  - Several voices, of different genders and ages, varied in pitch and timing.
- **Playback.** Barks are placed in 3D, with cooldowns so they don't spam.
- **Sources.** Recorded or generated speech with a clear licence (CC0, or our own), listed in `DATA_SOURCES.md`. No copyrighted lines, and mild language only (no slurs).

### L6: polish and variation

- More animation variants.
- Tuning from play-tests.

### Tests, for every layer

- the state changes;
- the time to collision and the choice of response;
- the same outcomes every time for scripted approaches.

## Where things are

| File                                    | What                                          |
| --------------------------------------- | --------------------------------------------- |
| `packages/traffic/src/sidewalks.ts`     | Sidewalk graph: sidewalks, corners, crossings |
| `packages/traffic/src/crowd.ts`         | Pedestrians: walking, crossing, reacting      |
| `crates/traffic-core/src/perception.rs` | Perception: traits, noticing, threat (L1)     |
| `packages/traffic/src/perception.ts`    | The game's view of the perception             |
| `apps/game/src/traffic/pedestrians.ts`  | Pedestrian entities, the figure, the systems  |
| `apps/game/src/traffic/ped-debug.ts`    | The `?pedlab` perception overlay              |
