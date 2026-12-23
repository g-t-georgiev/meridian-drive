# Pedestrians

Pedestrians walk the sidewalks around you in free roam (`?peds=off` turns them off). How many, and how far out they are drawn, come from the quality tier ([perf-budgets.md](perf-budgets.md)). A `noTraffic` world has none.

- **The sidewalk graph** (`packages/traffic/src/sidewalks.ts`) is built from the road graph:
  - **Sidewalks.** Every street (not motorways, trunk roads, service roads, tracks or tunnels) gets one on each side, 2 m beyond its kerb, cut back from each junction. A sidewalk that would run on another road's carriageway (one side of a divided road, a slip road) is left out.
  - **Corners.** Round each junction, each road's sidewalk is joined to the next road's.
  - **Crossings.** Where three or more roads meet, and at dead ends, each road gets a crossing. At a junction of four or more roads with a main road (tertiary or above), the crossings have walk signals: two phases, opposite legs together, 20 s each.
  - Hollywood has 1,739 sidewalks.
- **Walking** (`crowd.ts`). Each pedestrian walks at its own pace (1.1 to 1.6 m/s) and picks a way at each node: rarely straight back, a crossing less often than staying on its side.
  - **Its own walk** (L6). Someone on a phone walks at 0.8 of their pace with their head down. An amble sways more; a brisk walk bobs more and leans into it.
  - **Standing about** (L6). Waiting to cross, watching or filming, they shift their weight and now and then glance aside (not while waiting on a phone).
- **Crossing.** A pedestrian waits at the kerb until the signal shows walk (if there is one) and no vehicle within 45 m would reach the crossing within 5 s. While it is on a crossing, it is an obstacle for traffic, which stops for it (but doesn't swerve or honk at it).
- **Buildings.** Nobody goes into one (`buildings.ts`: the footprints of the loaded tiles). A step off the sidewalk stops at a wall or slides along it, someone running from a car turns along the wall, and a walker whose sidewalk runs into a building turns back.
- **Standing cars.** A walker goes round a car slower than 1.5 m/s that is in its way, on the side with less to go, then back onto its path.
- **Reacting to cars.** In the game they perceive cars and evade them (below). Without the perception (the crowd model alone, in tests), a simpler rule applies: a vehicle coming at it within 14 m, faster than 3 m/s, makes it step back from the road (up to 2.5 m), and over 10 m/s it runs. The fright lasts 1.5 s, then it walks back onto its path.
- **Perception** (L1 of [the plan](#reacting-to-cars-the-plan), built). Every pedestrian within 60 m of a moving or honking car works out each step what it has noticed of the cars, and the threat each poses. It runs in the Rust core (`crates/traffic-core/src/perception.rs`, in the physics WASM module), so it is the same in every browser.
  - **Traits**, seeded by the pedestrian's id: a reaction time of 0.2 to 1.2 s (slower when less agile), attentiveness, a phone (one in five: a 35° half-cone instead of 100°, a shorter reach, and a third less hearing), agility by age, and a temperament.
  - **Noticing.** Seen inside the view cone out to 70 m times its attentiveness. Heard within 2 m per m/s of the car's speed (at most 35 m), or 60 m for a horn. A car out of sight and earshot is remembered for 1.5 s.
  - **Reacting.** A car counts as reacted to once it has been noticed for the reaction time.
  - **Threat.** The time to collision assumes the car keeps its course and the pedestrian stands still: it is the time until the car's path is within 1.6 m. The margin is that time less the reaction time still to come (negative: too late). The scare (0 to 1) grows with the closing speed (most at 15 m/s) and with how soon (nothing beyond 4 s). A near miss, its path within 4.5 m, scares half as much at most. A horn adds 0.2.
  - **Cost.** 160 pedestrians among a few cars take under 0.1 ms per step.
  - **`?pedlab`** doubles the pedestrians and draws their perception over the game (`?peddebug` draws it alone): each view cone (drawn up to 10 m), a line to each car seen or heard, coloured green to red by scare, and labels with the traits and the top threat.
  - **The lab's keys** (L6), to play-test without hunting for someone. **P** puts the nearest pedestrian 30 m ahead in the car's path, frozen for 4 s (a knock-down and its bystanders). **O** puts one there walking (they get out of the way). Each takes the nearest within 250 m.
- **Evasion** (L2, built; `crates/traffic-core/src/evasion.rs`). Once a pedestrian has reacted to a car that scares it (0.15 or more) and whose path comes at it or near it, it picks one move:
  - **The moves.** Freeze, step back, sidestep, run, jump or dive. Each is scored by its preference, which depends on the scare, the pedestrian's agility and the time it has, times how well it clears the car's path in that time (squared). A random factor of 0.7 to 1.3 is applied, so pedestrians in the same spot don't all do the same.
  - **Typical outcomes.**
    - A slow car gets a step back or aside.
    - A fast car some way off gets a run.
    - With under a second left, the agile jump or dive and the slow mostly freeze.
    - A move too short for the time left still starts, and the car may hit the pedestrian anyway. L3 handles the contact.
  - **Each move's shape.**
    - Speed and distance scale with agility.
    - A short hesitation comes first, longer for the less agile.
    - A jump lifts it 0.3 to 0.6 m, and it lands on its feet.
    - A dive lifts it and lays it face down. It stays down for 0.5 to 2.8 s, then takes 0.6 s to get up.
    - A freeze holds for 0.4 to 1.2 s.
  - **The way it goes.** Out of the car's path, to the side it is already on. On a sidewalk it would rather go away from the road. It avoids the other side when another car's path in the next 3 s crosses the way there. Running and diving also take it a little away from the car.
  - **On the path.** It goes at most 3.5 m off its path. Any further distance is run along the path, in the direction closer to its escape direction. Afterwards it walks back onto its path.
  - **Determinism.** Each evasion is seeded by the world's seed, the pedestrian, the car and how many times that pedestrian has evaded. The same seed and driving play out the same.
  - **In `?pedlab`** the label shows each pedestrian's state (freezing, stepping, sidestepping, running, jumping, diving, down).
- **Contact** (L3, built; `crates/traffic-core/src/contact.rs`). A moving car (over 1.5 m/s) that touches a pedestrian knocks it. The car counts as a box of its length and width, and the pedestrian as a circle of 0.3 m. Only the end the car drives towards, or its side, does it; a reversing car knocks with its back.
  - **Outcome.** The severity is the impact speed over 15 m/s, capped at 1. A front hit counts in full. A corner (the outer quarter of the front) counts 0.6, and the side 0.3; both are glancing.
    - Under 0.2 it only staggers: pushed aside and along, keeping its feet.
    - Otherwise it is knocked down. It is thrown along the car's way, more to the side when glancing. A fast front hit throws it up over the bonnet; otherwise it barely leaves the ground.
    - It tumbles head over heels and spins while it flies. Landing takes 40% of its speed, then it slides to a stop at 7 m/s² and comes to rest face down or on its back.
  - **Down.** It stays down for 0.8 s plus up to about 8 s more, by the severity and less for the agile. While it is thrown, down or getting up, it is an obstacle for traffic, which stops for it.
  - **Getting up.** How it gets up depends on where the car is then.
    - With the car within 15 m, it scrambles up (0.5 to 2 s) and runs away from the car for 2.5 to 4.5 s.
    - Otherwise it gets up slowly (1.2 to 5 s, longer after a worse hit). Then, by severity:
      - a light hit: it shakes the dust off or rubs an arm;
      - a medium one: also a limp;
      - a bad one: mostly a limp of 5 to 37 s, at under half its pace.
  - **The car.** Each knock pushes back on the car that did it, if it is in the physics (the player's, and physical traffic cars). The push is an impulse of the pedestrian's 75 kg times its throw speed, at bumper height. A 70 km/h hit slows the car by about 3 km/h. Pedestrians aren't rigid bodies in the physics: the impulse is how they push back.
  - **Seeded** like the rest: the knock and the get-up come from the world's seed, the pedestrian, the car and its count of evasions and knocks.
  - **The figure.** It tumbles and lies by leaning the whole figure (no animation clips yet). Shaking off is a quick wide sway, rubbing an arm a slight stoop, and limping a dip and a lurch to one side.
- **Bystanders** (L4, built; `crates/traffic-core/src/bystander.rs`). A knock-down (not a stagger) makes an incident where the victim is. Bystanders react to it:
  - **Witnessing.** Everyone within 18 m notices, and those facing it within 40 m (their view cone, narrow on a phone). Witnesses are looked for every 10 steps.
  - **The scene.** The car is "about" at first. It has "stopped" once it has stood still within 25 m of the victim for 1.5 s, and "gone" once it is over 40 m away.
  - **While the car is about.** Witnesses mostly scatter, more the closer the car is: they run from it for 1.5 to 3 s. Some stop and watch; a few film, more of those on a phone.
  - **Once it has stopped or gone.** Those watching or filming take a second part, and new witnesses join. The weights depend on temperament (calm to hot-headed), distance and a seeded random factor.
    - **Help.** Mostly the calm and near. They hurry to the victim, kneel by it while it is down, stoop over it as it gets up, then go on.
    - **Confront.** Only the hot-headed, and only with the car stopped. They stride to the car's nearest side, yell and gesture, and bang on it every 0.4 to 2 s. Each bang is a 120 N·s push down on the car's body (and a bang sound, L5). They give up after 3 to 19 s, or when the car drives off.
    - **Watch** for 6 to 15 s, **film** for 8 to 20 s, or **leave** (walk on, away from the scene).
  - **The end.** An incident ends 8 s after the victim is up (or at 90 s), and everyone in it walks on. A bystander a car comes at drops its part to get out of the way.
  - **The figure.** It stands still to watch. Filming is leaning back a touch. Kneeling lowers the figure and bends it over. Yelling is a quick wide sway and bounce, and a bang a lean into the car.
- **Voices** (L5, built with synthetic placeholders; `content/audio/voices.json`, `packages/audio/src/voices.ts`).
  - **What they cry out.** The crowd reports shouts each step:
    - a scream when knocked down or diving;
    - startled when jumping, running or staggered;
    - angry on reaching a car to confront and at each bang;
    - concerned on reaching someone down;
    - relieved (a groan or sigh) on getting up, unless they run for it.
      Bangs and knocks (not staggers) are reported as impacts: `bang` and `thud`.
  - **Who says it how.** Each pedestrian has one of three voices (low, middle, high), picked from its id. The voice sets the pitch its lines play at, varied a little per line.
  - **What is heard.** The director in `@meridian/audio`:
    - drops what is out of each kind's range;
    - keeps cooldowns per pedestrian and per kind, and a chance of saying it;
    - never plays the same line twice running;
    - plays at most 6 at once, the nearer first.
      The game places each line in 3D (Web Audio panner, inverse distance), around the camera facing the car. Voices go through the car's master, so M and the volume keys work on them.
  - **The sounds for now** are sfxr placeholders, made at load: wordless, voice-like tones. Nothing is downloaded or recorded.
  - **The plan for sources.** Next, CC0 clips (once the list is approved). Later, our own recordings. Either goes in as `file` sources with their licence (and a credit in `DATA_SOURCES.md`), with no code change:
    - in a kind's `lines`, played at each voice's pitch;
    - or in `byVoice`, one voice's own recorded lines, played as recorded.
- **Spawning.** Pedestrians appear on sidewalks around you (beyond the draw distance once started) and are dropped when far away.
- **Level of detail.** Beyond 80 m they are stepped every 4th tick, with that tick's time. Only those within the tier's draw distance are drawn.
- **Footing.** Each stands on the highest surface no more than 0.6 m above where it stood, so it stays on the ground under a bridge. Its height changes at 2.5 m/s at most.
- **Drawing.** One low-poly figure (legs, torso and arms, head and hands), repainted per look (six), so all of them draw as 3 instanced batches. A bob and a sway as they walk.

## Backlog

- **Pedestrians as rigid bodies.** A car knocks them down and they push back on it (Contact above), but they aren't bodies in the physics: they don't block a car, and cars pass through one lying down. The rest of the plan is in layers: see [Reacting to cars: the plan](#reacting-to-cars-the-plan) below.
- **Walking footpaths.** Footways and paths from the map data, not only the sidewalks along roads.
- **Cars obeying the walk signals.** Today cars stop only for a pedestrian already on a crossing.
- **Pedestrians in races.** They are off in races, because they steer the race's traffic and an attempt must replay exactly. The traffic model has run in the Rust core since #58, which was the condition for this. What's left is running the pedestrians' race-time decisions in that core too, seeded with the race, so a replay stays exact.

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
- **Built** (see Evasion above). The figure has no animation clips yet, so a dive is the whole figure tilting to lie face down. A jump is the figure lifted. Walls aren't known to the model, so for now the sidewalk's away-from-the-road side stands in for free space.

### L3: contact, knock-down and getting up

- **Built** (see Contact above). The knock-down is procedural, a tumbling and leaning figure, not yet an articulated body.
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
- **Built** (see Bystanders above). There is no filming animation or phone model yet, and the blackboard of street events is the crowd's list of incidents.

### L5: voice barks

- **The voice bank** is data-driven, in `content/audio`.
  - Categories: scream, startled, angry ("Get out of here!", "What are you doing?!"), concerned or helping, relieved.
  - Several voices, of different genders and ages, varied in pitch and timing.
- **Playback.** Barks are placed in 3D, with cooldowns so they don't spam.
- **Sources.** Recorded or generated speech with a clear licence (CC0, or our own), listed in `DATA_SOURCES.md`. No copyrighted lines, and mild language only (no slurs).
- **Built** (see Voices above), with synthetic placeholders. Next come CC0 clips (once a list is approved), then our own recordings.

### L6: polish and variation

- More animation variants.
- Tuning from play-tests.
- **Built:** each pedestrian's own walk, slower and head down on a phone, idle weight shifts and glances, and the lab's P and O keys (see above). Next is tuning from play-tests with those keys, and limb animation once the figure has a rig.

### Tests, for every layer

- the state changes;
- the time to collision and the choice of response;
- the same outcomes every time for scripted approaches.

## Where things are

| File                                                                                         | What                                               |
| -------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `packages/traffic/src/sidewalks.ts`                                                          | Sidewalk graph: sidewalks, corners, crossings      |
| `packages/traffic/src/crowd.ts`                                                              | Pedestrians: walking, crossing, reacting           |
| `packages/traffic/src/buildings.ts`                                                          | Building footprints they stay out of               |
| `crates/traffic-core/src/perception.rs`                                                      | Perception: traits, noticing, threat (L1)          |
| `crates/traffic-core/src/evasion.rs`                                                         | Evasion: choosing a move and its way (L2)          |
| `crates/traffic-core/src/contact.rs`                                                         | Contact: knocks, throws and getting up (L3)        |
| `crates/traffic-core/src/bystander.rs`                                                       | Bystanders: witnessing, their parts (L4)           |
| `content/audio/voices.json`, `packages/audio/src/voices.ts`, `apps/game/src/audio/voices.ts` | Voices: the bank, its director, playing in 3D (L5) |
| `packages/traffic/src/perception.ts`                                                         | The game's view of perception and evasion          |
| `apps/game/src/traffic/pedestrians.ts`                                                       | Pedestrian entities, the figure, the systems       |
| `apps/game/src/traffic/ped-debug.ts`                                                         | The `?pedlab` perception overlay and its keys      |
