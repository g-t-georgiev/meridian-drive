# Project instructions

Standing instructions for agents found in the three repositories and in this project's configuration, copied as found on 2026-12-20. Headings inside each copy are pushed down two levels so they nest under their source. No repository has a `CLAUDE.md`, `GEMINI.md` or `.cursor` rules file; only metro-rush-99 has an `AGENTS.md` [`find -maxdepth 3` over the three clones]. Georgi's standing rules given in conversation live in project memory: see [PROJECT_MEMORY.md](PROJECT_MEMORY.md) and the summary in [GLOBAL_DECISIONS.md](GLOBAL_DECISIONS.md).

## Claude project "Metro Rush 99": project-level instructions

What the project configuration gives every Claude thread [this thread's session context, 2026-12-20]:

- Repositories in scope: `g-t-georgiev/metro-rush-99`, `g-t-georgiev/metro-rush-ue`, `g-t-georgiev/meridian-drive`.
- PR attribution: every pull request body starts with an HTML comment naming the requester's GitHub login and a line "_Requested by **Georgi** · [project thread](link)_"; after creating a PR, assign `g-t-georgiev` and request their review (best effort; GitHub refuses the review request on PRs Georgi authored).
- Commit trailers: commits end with a `Co-Authored-By: Claude ...` line and a `Claude-Session:` link to the session.
- No free-text project instructions were set beyond these. The agent platform's own system prompt is not copied here.

## meridian-drive `README.md` → "Contributing"

#### Contributing

Feature branches (`type/short-desc`, e.g. `feat/world-import`) open pull requests into `dev`
(squash merge); `dev` is released to `main` with a merge commit. Commits and PR titles follow
Conventional Commits; reviews use Conventional Comments.

Every feature PR updates the [developer test guide](docs/dev-guide/README.md):

- new URL options, keys and settings go in its reference;
- what to test, and the expected result, go on the phase's page.

Also in that README: the pre-commit hook runs `vp staged` and the commit-msg hook rejects subjects that are not Conventional Commits; `.github/workflows/pr-title.yml` checks PR titles the same way [meridian-drive `README.md`, `.github/workflows/pr-title.yml`].

## metro-rush-ue `README.md` → "Branches"

#### Branches

`main` holds released milestones, `dev` is the integration branch, and work
happens on `type/short-desc` feature branches (for example `feat/race-mode`)
merged into `dev` by pull request. Commits and PR titles follow Conventional
Commits.

## metro-rush-99 `AGENTS.md` (verbatim)

### Metro Rush 99 — Project Agent Instructions

This repository is a monorepo for **Metro Rush 99**, a custom vanilla WebGL2 +
strict TypeScript open-world arcade city racer inspired by _Midtown Madness_
(1999).

#### Project Skills

Before modifying gameplay systems, vehicle physics, AI agents, city streaming,
WebGL2 shaders/effects, or HUD/camera features, read and follow the project
skill:

- **`.agents/skills/midtown-madness-1999-spec/SKILL.md`** — Reference
  specification and implementation directives for 1999 arcade-sim mechanics,
  mass-ratio physics, ESRB "E" pedestrian evasion, open-city routing, and retro
  rendering authenticity.

#### Repository Structure

- `src/engine/` — Custom vanilla WebGL2 renderer (`renderer.ts`), math library
  (`math.ts`), procedural 3D meshes (`mesh.ts`; cars in `vehicleMesh.ts`, one
  shaped body per `bodyStyle` plus wheels, arches, mirrors and lights),
  fixed-timestep loop (`time.ts`),
  raycast vehicle physics & spatial hash grid (`physics.ts`), audio engine
  (`audio.ts`: buses and game cues; `soundPlayer.ts` plays JSON sound
  definitions and audio files), instanced particles (`particles.ts`), and plugin-based
  `GameInputController` (`input/`).
  Graphics (roadmap phase 4): `renderFrame()` draws a sun shadow map
  (`shadowMap.ts`: a box that follows the camera, 3x3 PCF), the sky
  (`sky.ts`) and the scene into the post target, then `present()` runs
  `postProcess.ts` (bloom, colour grade per theme, vignette, FXAA). The
  scene shader is `sceneShader.ts` (per-pixel shadows, up to 16 point or
  spot lights from `lights.ts`, lit windows from the facade alpha, wet
  roads, snow, fog). `environment.ts` turns time of day + weather into
  every lighting number (`environmentFor`), tinted by the theme's sky and
  fog. `GraphicsQuality` low is the 1999 look (blob shadows, no post),
  medium and high set map size, light count and effects
  (`QUALITY_SETTINGS`). Items opt out of the shadow pass with
  `castShadow: false`; see-through items are drawn after the opaque ones.
  Audio (roadmap 4.5-4.7): the mixer is master plus one bus per
  `SoundBus` (`AudioEngine.setVolume`). A sound played with a `position`
  goes through a PannerNode; the listener is the camera (`setListener`).
  `updateEmitters` keeps keyed world loops (other cars' engines, sirens)
  from step to step. The player's tyres play `tyre-roll`, `tyre-dirt`,
  `tyre-wade` or `screech` by surface (`tyreLevels`). `music.ts`
  (`MusicPlayer`) plays a radio station definition live, scheduling notes
  ahead of the audio clock, with an intensity (speed, police chase) that
  switches tracks and opens a filter.
- `src/ecs/` — data-only ECS: sim components (`components.ts`), client-only
  ones for drawing, the camera and engine voices (`presentationComponents.ts`), world resources
  (`resources.ts`), per-step ECS events (`events.ts`), the sim's own fixed
  systems (`simSystems.ts`: vehicle physics, props, mission), the client's
  input, network and render systems (`systems.ts`), AI brains that only write `SteeringComponent`
  (`aiSystems.ts`), shared single-job agent systems for locomotion and
  collision (`agentSystems.ts`), and the client's agent pose sync and police
  lights (`agentVisualSystems.ts`). Fixed systems run in phases:
  `input` → `simulation` → `collision` → `gameplay` → `presentation`.
- `src/editor/` — The level editor (roadmap phase 2), its own page at
  `/editor/` (`editor/index.html`, a second Vite input). `levelSource.ts`
  opens a bundled level or a JSON file and validates it like the content
  build; `levelEdits.ts` holds the pure edits (roads, block painting) on
  the level as written in its file; `pathEdits.ts` the edits for roads at
  any angle (`roads.paths`: points, heights, width, kind, curves) and for
  outlines of any shape (water, river channels, parks, plazas), used by the
  plan's Roads (P) and Areas (A) tools; `entityPick.ts` outlines and picks
  entities; `schemaFields.ts` reads field specs from the zod level schema
  and `SchemaForm.tsx` renders them (the inspector, mission, population and
  level forms); `levelWarnings.ts` finds valid-but-wrong layouts;
  `viewport.ts` is the 2D plan camera; `Preview3D.tsx` is the 3D view
  (Plan / Split / 3D in the toolbar), built with the game's own
  `createCityWorld` and `WebGL2Renderer` from the editor's bake and rebuilt
  after each edit; `orbit.ts` is its camera and picking rays, `gizmo.ts` its
  move (x, z, free) and turn handles, and `pickEntity3D` in `entityPick.ts`
  picks by each outline raised to its height;
  `osm/` turns OpenStreetMap data (OSM XML or Overpass JSON, `osmData.ts`)
  into a level (`osmToLevel.ts`: roads with bridge heights, water and
  coastline, parks, plazas, buildings as our own prefabs, no OSM names),
  used by the editor's "Import OSM…" dialog (`OsmImportDialog.tsx`, which
  can also fetch an area from Overpass) and by `bun run osm:import <file>
  --id <id>`; an imported level carries the ODbL credit in its
  `attribution` field, shown under the minimap. Keep that credit on any
  level built from OSM data;
  `planDraw.ts` draws the bake; `devSave.ts` talks to the dev-only save
  endpoint (`scripts/devLevelApi.ts`, a Vite plugin: `PUT
  /api/dev/levels/:id` writes `content/levels/<id>/level.json` with
  `formatContentJson` from `@metro/content`, so saved files diff cleanly).
  Play-test hands the level to the game through local storage
  (`src/game/content/playtest.ts`); the game opened with `?playtest` runs a
  `PlaytestSession` (`src/game/playtestSession.ts`) that loads it and calls
  `GameHost.reloadLevel()` on each newer write.
- `src/game/` — Vehicle roster (`vehicles.ts`), the city bake (`cityBake.ts`:
  level JSON to road graph, colliders, surfaces, props and minimap, no GPU;
  roads at any angle and raised decks come from `roadNetwork.ts` and
  `roadDecks.ts`, water and ground of any shape from `areas.ts`, with a
  railed bridge wherever a ground road crosses water; ground roads that end
  within 20 m of the map edge are exits from `edgeExits.ts`: the visuals run
  them on past a striped barrier gap in the wall, and traffic that drives
  into one unseen re-enters at another exit away from the player)
  the simulated city over it (`citySim.ts`: colliders, props, drawbridge and
  train as plain data) and the city's visuals drawn over that same object
  (`cityBuilder.ts`, `createCityWorld`),
  missions (`missions.ts`: `MissionManager` and `missionsFromLevel`, which
  resolves a level's missions and marker ids), camera controller (`chaseCamera.ts`),
  `EntityFactory` (`prefabs.ts`, spawns a resolved level population; the
  client passes an `AgentDresser` from `agentVisuals.ts` that adds meshes,
  shadows and engine voices), services
  (`services/SettingsService.ts` for world/presentation settings,
  `services/ProgressionService.ts` for garage unlocks), the HUD snapshot
  builder (`telemetry.ts`), the browser client (`gameWorld.ts`: wraps a
  `Simulation` with renderer, camera, particles, audio, input and network),
  `GameHost.ts` (owns the world and its loop outside React) and the typed game
  event bus (`events/`).
- `packages/sim` (`@metro/sim`) — the game with no presentation:
  `sim/Simulation.ts` (city, player car, AI and mission, stepped from player
  inputs), the city bake and sim, road graph, missions, vehicles, content
  loading, the sim's ECS components and systems, and the pure engine parts
  (math, physics, propGrid, scene, input types). Its `src/` keeps the same
  `sim/`, `game/`, `ecs/`, `engine/` folders as the client's `src/`, and the
  client, server, scripts and tests import it as `@metro/sim/<folder>/<file>`
  (no relative paths into it). It runs in Bun as is; `tests/simulation.test.ts`
  fails if it imports anything outside itself, `@metro/shared`,
  `@metro/content` and the content JSON, type-only imports included. Keep
  GPU, DOM and presentation code (even its types) in `src/`: render
  components are `src/ecs/presentationComponents.ts`, a theme's look
  `src/game/content/themeLooks.ts`, AI meshes `src/game/agentVisuals.ts`.
- `src/sim/` — client-side recording of runs (`runRecorder.ts`).
- `src/hooks/` — the only bridge from React to the game: `useGameCanvas`,
  `useGameEvent`, `useGameSelector`, `useGameWorld`, `usePauseWhile`, etc.
  They subscribe to `GameHost.events`; nothing in the game loop calls React.
- `src/ui/` — HUD panels (`hud/`) and the control drawer tabs (`drawer/`).
  Each panel reads only the telemetry fields it shows via `useTelemetry`, so
  `App.tsx` is just layout and menu state.
- `src/components/` — React UI overlays (`Minimap2D.tsx`, `TouchControls.tsx`,
  `ControlsMapperModal.tsx`).
- `src/pwa/` — install as an app (roadmap 6.1): `public/manifest.webmanifest`
  (relative URLs, so it works at the root and under a Pages preview path;
  fullscreen, landscape, an editor shortcut) and its icons in
  `public/icons/` (`icon.svg` and `icon-maskable.svg` are the sources of the
  PNGs; re-render them at the sizes the manifest names if the mark
  changes). `installPrompt.ts` keeps Chromium's `beforeinstallprompt`
  offer (imported in `main.tsx` so an early offer is not missed) and
  `useInstallState` shows the HUD's Install button while one is open.
  Safari has no offer: Share → Add to Home Screen uses the
  `apple-touch-icon` and meta tags in `index.html`.
  Offline (roadmap 6.2): `src/pwa/sw.ts` is a third build input, written
  as `sw.js` with no imports (`vite.config.ts` `entryFileNames`; never import
  `swRoutes.ts` from page code or it splits into a shared chunk, and the
  build fails). `scripts/pwaServiceWorker.ts` fills its
  `__PRECACHE_MANIFEST__` with every built and `public/` file (no `.md`,
  maps or server bundle) and a version hashed from their contents. Rules in
  `swRoutes.ts`: page loads get the cached game or editor page whatever the
  query, the game's files are cache-first, `/api/` and `/ws` always go to
  the network, Google Fonts are cached as used. Cache names carry the scope
  (`metro-rush:<path>:<version>`), so Pages previews on one origin keep
  their own. `registerServiceWorker.ts` registers it in production builds
  only (dev unregisters any left over), checks for a new build hourly and
  when the tab comes back, and `UpdateNotice` says "works offline" after the
  first install or offers Restart when a new build waits (the worker takes
  over on `SKIP_WAITING`, then the page reloads once).
- Level packs (roadmap 6.4): `content/packs/<id>/level.json` are levels
  the server hands out but the app does not bundle (`gen-content` skips
  `packs/`; the content test still validates them; `old-midtown`, the
  original hand-made city with its own mission ids, is the first).
  `apps/server/src/content/levelPacks.ts` reads `content/levels` and
  `content/packs`, checks each with `checkLevelPack` (`@metro/content`: the
  level schema, and every car, prefab, structure and theme it names must be
  in the app's catalog), adds packs to the server's `GAME_CONTENT` (rooms,
  races, time trials) and serves `GET /api/levels` (`LevelPackInfo`, hidden
  levels left out) and `GET /api/levels/:id` (ETag = `levelVersion`, a
  16-hex fingerprint of the parsed level, the same in browser and server);
  the dev server re-reads them per request. On the client
  `src/game/content/levelPacks.ts` (`levelPacks`) keeps downloads in IndexedDB
  `metro_rush_99_packs` and adds them to `GAME_CONTENT` in `main.tsx` before
  the first render; the World tab's `LevelPacksPanel` downloads, updates (a
  bundled city whose server layout differs, same or newer revision) and
  removes them (a removed update brings back the bundled layout). Joining a
  room on a city this device lacks downloads it first (`GameHost` takes an
  `ensureLevel`). City lists and `ProgressionService`'s win cap read the
  catalog when used, never once at import, so a download shows at once.
- `tests/` — `bun test` unit tests (`bun run test`); CI runs them.
- `packages/shared/` — Shared ECS runtime (`ECSWorld`, `Component`, `System`)
  and network/storage DTOs (`@metro/shared`).
- `packages/content/` — Content formats (`@metro/content`): entity kinds and
  other closed sets as `as const` enums (`kinds.ts`), zod schemas per format
  (vehicle, pedestrian, structure, level, theme, sound, station), `parseContent` with
  file + field-path errors and level cross-reference checks, and JSON Schema
  generation.
- `content/` — Game data as JSON (catalog, themes, sounds, levels) plus the
  generated `schema/` folder. Run `bun run content:build` after adding a file
  or changing a schema (it also regenerates
  `packages/sim/src/game/content/contentFiles.generated.ts`, the bundled index that
  `GAME_CONTENT` in `packages/sim/src/game/content/catalog.ts` loads); tests validate every
  file and fail on stale generated files. Vehicles live in
  `content/catalog/vehicles/*.json`; `packages/sim/src/game/vehicles.ts` flattens them into
  `VEHICLE_CATALOG` (all) and `VEHICLE_ROSTER` (the `player` role, for the
  garage), and `visual.bodyStyle` picks the mesh builder. Every player car
  has a `class` (compact, sport, heavy, special; the content check enforces
  it). A mission with `carClass` is a class race: `GameWorld` swaps the
  player into the first unlocked car of the class (`CAR_SWAPPED` event,
  `ClassRaceNotice`), only population rivals with that `class` race (rivals
  without one race the open races), and the server refuses other cars
  (`RaceRoom.setReady` takes the client's `vehicleId`; `replayRun` for time
  trials). `physics.offroadGrip` (0..1) keeps grip and pace on grass. Traffic, police,
  rival and pedestrian spawns come from `population` in
  `content/levels/midtown/level.json`; `packages/sim/src/game/content/population.ts`
  resolves it with the level's seeded RNG (`createRng` in `@metro/content`).
  The city layout is that level's `entities`, placing structure prefabs from
  `content/catalog/structures/`; its `missions` name `marker` entities for
  their start and checkpoints. `packages/sim/src/game/content/levels.ts` loads the level.
  Mission kinds beyond the races: `delivery` (checkpoints; damage times
  `fragility` cracks the cargo), `escape` (`copCount` cops start behind the
  line and chase at once, interceptor or not; slow with a cop within 8 m for
  3 s is a bust; win after `escapeSec` with no cop chasing), `stunt` (air time
  and drifts score with a chain multiplier, `packages/sim/src/game/stuntScore.ts`,
  up to `targetScore`) and `tail` (a `tail.prefab` car spawned per mission,
  driven by `TailTargetSystem` from its `tail.start` marker through the
  checkpoints; stay between `minDistanceM` and `maxDistanceM`). `MissionSystem`
  fills a `MissionWorldState` (damage, stunt points, cops, the tailed car)
  that `MissionManager.step` judges them by.
  Pedestrian prefabs (`content/catalog/pedestrians/`) give a build, height
  range, shirt, trousers and skin; `population.ts` picks each person's look,
  and the client builds one mesh per `pedestrianMeshKey` (height is a scale,
  `PedestrianBodyComponent`). `population.pedestrians.crowds` gathers people
  round a point: they stand facing it (`pauseSec`, `facing` on the brain) and
  shuffle a step now and then. `AgentVisualSyncSystem` adds the walk bob and
  the standing sway.
  Midtown is real downtown Los Angeles imported from OpenStreetMap (streets,
  freeway ramps, parks and building footprints; keep its `attribution`),
  with the missions, circuit barriers, props and walker paths laid on by
  hand; its mission ids are the original ones so saved wins carry over.
  The second city is the Chicago Loop (`content/levels/chicago/`), also from
  OpenStreetMap: `scripts/levels/chicagoDesign.ts` lays its missions (ids
  start `chicago-`), Grant Park ramps, prop pile, walker paths, crowds and
  population onto the `osm:import` output (steps in the script's header; the
  extract in `data/osm/` is git-ignored). Garage unlocks count wins from
  every listed city.
  The original hand-made city is `content/levels/midtown-classic/`, kept
  with `hidden: true` (out of level select, still in the editor): tests that
  need a fixed layout use it through `tests/midtown.ts`. Streets drawn as
  paths get a sidewalk `SIDEWALK_M` wide either side (`bake.sidewalkEdges`:
  surface, 3D and the editor plan); freeways do not.
  Themes (`content/themes/*.json`) recolour materials through the texture
  generators in `src/engine/textures.ts` (`packages/sim/src/game/content/themes.ts` maps
  them); `GameHost.selectCity` rebuilds the world for a chosen level and
  theme, and `services/CityPreference.ts` remembers it.
  `src/game/content/kindRegistry.ts` maps each entity kind to its components
  and systems.
  Sounds (`content/sounds/`) are Web Audio voices as data; a theme maps
  game cues to them, and anything that is not a cue is taken as a sound
  id, so a vehicle's `audio.engine` names its own engine voice. Radio
  stations (`content/stations/`, format `metro-rush/station`) are tempo,
  key, a chord progression and step patterns per instrument, all original;
  `src/game/content/stations.ts` is the dial (N cycles it), and the mixer
  and station are remembered by `services/AudioPreference.ts`.
  `src/game/worldSounds.ts` picks the nearest AI and remote engines and
  chasing sirens each step (AI cars carry `EngineSoundComponent`, added
  only by the client's `AgentDresser`, so the headless sim has none).
  `src/game/streetLights.ts` places street lamps along the kerbs from the
  bake (visual only).
- `packages/storage/` — Pluggable `StorageController` with IndexedDB, HTTP
  SQLite API, Memory, and Server SQLite adapters (`@metro/storage`).
- `apps/server/` & `server.ts` — Express + WebSocket (`/ws`) signaling hub and
  SQLite REST API, serving Vite middleware in dev and `dist/` in production.
  `linkConditioner.ts` can add latency, jitter and loss to every hub link
  (`RealtimeHubOptions.netConditions`); off unless `dev:mp` asks for it.
  Rooms play one level: the first player whose `room:join` names a
  `levelId` sets it (`getRoomSummaries` and `/api/rooms` show it), a join
  from another level gets `room:refused` with `reason: 'other_level'` and
  the room's `levelId`, and race picks and `input:frames` for other levels
  are dropped (a player alone in a room may take it to another level). The
  client follows: `RealtimeClient.onRoomOnOtherLevel` makes `GameHost`
  load that level in its own theme and join the room from it. Each city
  has an open room, `openRoomId(levelId)` (`midtown-open`,
  `chicago-open`), joined when the URL names no `room`; picking another
  city moves the player to its open room, and a rebuild on the same level
  (theme, editor reload, lost context) stays in the room
  (`GameWorld.roomOnStart`).
  Online races are server-owned (`apps/server/src/race/`): `RaceRoom` is the
  pure state machine per room (lobby → countdown → racing → results → lobby)
  that judges checkpoints from the car states the hub relays, refuses
  impossible jumps (a distance budget refilled at 110 m/s; checkpoints do
  not count for 3 s after a refused state), orders the finish by the
  server clock and hands the record to `onRaceFinished`, which saves it in
  the server-only `races` store (`GET /api/races`; HTTP writes refused).
  `raceTrack.ts` reads the mission from the bundled levels; only blitz,
  checkpoint and circuit missions race. Protocol types and `raceGridPose`
  live in `packages/shared/src/race.ts`. On the client,
  `src/game/onlineRace.ts` (`OnlineRaceSync`) starts the mission, holds the
  car on its grid slot (`Simulation.holdAt`) until GO and turns the AI
  rivals off; `src/ui/hud/RacePanel.tsx` is the lobby, countdown,
  standings and results.
  Cops and robbers is the same room in `mode: 'pursuit'` (`race:select`
  with `mode`; any mission of the level, only its start is used, the
  client picks the cruise mission): 2+ players, the robber taken in turn
  and put on pole, cops held on the grid for 5 s after GO. `RaceRoom`
  smooths each car's speed from its accepted positions; a cop within 8 m of
  a robber under 40 km/h fills the bust meter (3 s, drains at the same
  rate, sent in 5% steps), full is a bust, 3 minutes is an escape, and one
  side leaving ends it. Winners take place 1, losers 2; the saved record
  has `mode` and each result's `role`. Bots chase the robber
  (`dev:mp --pursuit`).
  Server-authoritative cars are opt-in (`RealtimeHubOptions.authority =
  'server'`, `dev:mp --authority server`; protocol in
  `packages/shared/src/netsim.ts`). Clients send `input:frames` (seq-numbered
  steps, each batch repeating the newest 8, plus unacknowledged teleports
  and the grid hold pose); `apps/server/src/authority/AuthorityRoom.ts` runs
  one `PlayerCar` per player on its own `CitySim` at 60 Hz, repeats a
  missing input for up to 6 steps then waits, runs two steps a tick to
  catch up a backlog, only places cars on mission spawns or grid slots, and
  sends `sim:state` (full car state, ack, world time) 20 times a second; the
  race referee then reads the server's positions and ignores `ws:state`.
  On the client `packages/sim/src/sim/predictedCar.ts` drives each step at once, keeps it
  with its inputs, and when the server's state for an acknowledged step is
  off by more than 2 cm snaps to it and replays the later steps with
  `PlayerCar.step` (`RaycastVehicle.saveDynamics`/`loadDynamics` hold
  everything a step reads). AI traffic does not push the player's car in
  this mode (`Simulation.agentCollisions`), and props stay per client.
  `sim:state` goes out per client through `SimStateEncoder`
  (`packages/shared/src/simCodec.ts`): each car is a row of whole numbers
  (mm, 1e-4 quaternion, ...) sent as changes from the newest state that
  client acknowledged (`simAck` on `input:frames`), full rows when it has
  none in the last 32; `SimStateDecoder` reverses it. A correction to the
  player's own car glides: `Simulation.smoothCorrection` keeps drawing it
  where it was and `VehiclePhysicsSystem` fades the offset
  (`PlayerVehicleComponent.renderOffset`/`renderTurn`, ~0.1 s). Remote cars
  in both modes are drawn a little in the past between received states
  (`src/engine/snapshotBuffer.ts`: Hermite on position and velocity, short
  extrapolation, a per-car `PlaybackClock` whose delay grows with jitter).
  Each car state names the sender's car (`vehicleId` on `ws:state`; in
  `sim:state` a row's `v`, sent only with a full row or a change), so
  remote cars and ghosts are drawn in their own car (`dressRemoteCar`:
  that car's body in white, tinted by the player's colour, its wheels
  where they sit) and heard with its engine.
- Time trials, leaderboards and ghosts (roadmap 3.7): a race mission driven
  alone (`src/game/timeTrial.ts`: no traffic bumps, police or AI rivals,
  props put back) is recorded by `src/sim/runRecorder.ts` as each step's
  quantized inputs (run-length encoded) plus the car's full state once a
  second (`RunRecordingDTO` in `packages/shared/src/ghost.ts`).
  `POST /api/time-trials` (`apps/server/src/leaderboard/timeTrialRoutes.ts`,
  mounted before the 256 kb JSON parser) re-drives it with
  `packages/sim/src/sim/ghostReplay.ts`: every second must end within
  `KEYFRAME_TOLERANCE` of its keyframe (then the car is put on it, so float
  drift between browser and server never piles up), the mission must be won
  on the last step, and the time is the server's own mission clock. A
  name's best per mission goes in the server-only stores `leaderboard` and
  `ghosts` (a pose every 6 steps on the mission clock);
  `GET /api/leaderboard/:levelId/:missionId` and `GET /api/ghosts/:id` read
  them. Your own best is also kept in the browser (`replays`, `pb.<level>.<mission>`),
  which is all a static build has. A run won while the server cannot be
  reached (`navigator.onLine` false, a network error or a 502-504) is kept by
  `src/game/services/RunOutbox.ts` in local storage (at most 20) and the
  result says so (`queued`); it is sent at start-up, on the browser's
  `online` event and after any run that got through, in order, stopping at
  the first that still cannot be reached. Any verdict, refusals included,
  takes a run out of the queue, and `RUNS_SYNCED` (`SyncNotice`) shows what
  the server made of them (roadmap 6.3). The ghost is a `RemoteVehicleComponent`
  with `ghost: true`, moved by `GhostPlaybackSystem`. Records are kept per
  layout: a level's `revision` past 1 files them under `<level>.r<revision>`
  (`timeTrialTrack`), so bump it when a rebuild makes old times meaningless.
- `scripts/devMultiplayer.ts` — `bun run dev:mp`: the server plus N browser
  clients in one room (`--clients`, each opened as
  `/?room=&name=&color=&rtc=0`, read by `src/network/sessionParams.ts`),
  optional headless bots that drive a `Simulation` round the roads
  (`--bots`, `scripts/mp/headlessBot.ts`), and a simulated network
  (`--net lan|good|wifi|mobile|bad`, `--latency`, `--jitter`, `--loss`).
  WebRTC between browsers is off unless `--rtc`, so every car state goes
  through the server and its conditions. Bots ready up for any race picked
  on their level, and `--race <missionId>` has them pick one themselves.
  `--help` lists the options.

#### Engineering & Runtime Standards

1. **100% Original IP**: Never introduce copyrighted car brands, logos, or
   trademarked city/game names into code, assets, or UI copy.
2. **Strict TypeScript**: `tsconfig.json` enforces `strict: true`,
   `noUnusedLocals: true`, and `noUnusedParameters: true`. Run `npm run lint`
   (`tsc --noEmit`) and `npm run build` to verify changes.
3. **Zero External 3D Engine Bloat**: Keep rendering in vanilla WebGL2 + GLSL ES
   3.00 and physics in the custom fixed-timestep (`1/60s`) engine.
4. **Dev & Production Server Rules**:
   - Dev server (`npm run dev` via `tsx server.ts`) must always bind port `3000`
     (ignoring sandbox `PORT=8080` / `K_SERVICE` overrides when
     `NODE_ENV !== 'production'`).
   - Production (`npm run build && npm start` via `node server.ts`) executes the
     bundled `./dist/server.mjs` and serves static assets from `./dist/`.

#### Play-tests from your own PC (Cloudflare Tunnel)

- `bun run tunnel` (`scripts/tunnel.ts`, options in `scripts/tunnel/args.ts`)
  builds the client, starts the server with `NODE_ENV=production`,
  `HOST=127.0.0.1` and `TRUST_PROXY=1`, then runs `cloudflared` (a quick
  trycloudflare.com tunnel, or `--name` for a named one) and prints the
  public https address. Setup and limits: `docs/play-test-tunnel.md`.

#### Running the server in Docker

- `Dockerfile` builds the game server image (roadmap 3.8): Bun, production
  dependencies, the server's sources and the built client in `dist/`, run
  as `bun apps/server/src/index.ts` with `NODE_ENV=production`. SQLite
  (races, leaderboards, ghosts) lives in `DATA_DIR`, `/data` in the image:
  mount a volume there. `docker build -t metro-rush-99 .` then
  `docker run -p 3000:3000 -v metro-data:/data metro-rush-99`. Behind a
  TLS-intercepting proxy, pass its CA with `--secret id=ca,src=<file>`.
- The image installs production dependencies only, and the server needs
  just `express`, `ws`, `zod` and `dotenv` at runtime. Everything for the
  client build (React, Vite and its plugins, Tailwind, icons) is a
  devDependency: put new client-only packages there too, or the image
  grows by hundreds of MB.
- Settings are environment variables, read and checked by
  `apps/server/src/config.ts` (a bad value stops the server at start):
  `PORT`, `HOST` (listen address, `0.0.0.0` by default), `DATA_DIR`,
  `NET_AUTHORITY` (`client`|`server`), `TRUST_PROXY` (take client
  addresses from `Fly-Client-IP`, `CF-Connecting-IP` or `X-Forwarded-For`;
  only behind a proxy that sets them), `MAX_CONNECTIONS`,
  `MAX_CONNECTIONS_PER_IP`, `MAX_ROOMS`, `MAX_ROOM_PEERS` (at most 8, a race
  grid). Defaults: `DEFAULT_HUB_LIMITS` in `RealtimeHub.ts`.
- Direct WebRTC links between players are **opt-in** (Network tab, saved
  by `NetPreference`; `?rtc=1`/`?rtc=0` overrides per tab, as `dev:mp`
  does) because a link shows each player's IP to the other. They only
  draw other cars sooner: the client always sends its car state to the
  server too, which checks it, runs the race from it and relays it, and
  when a link goes quiet (300 ms) the server's copy is drawn again.
  Peer packets are checked and renamed from the server's peer list. The
  larger peer id offers, retrying 10 s, 20 s, 40 s, then every minute.
  `GET /api/ice-servers` (`apps/server/src/iceServers.ts`) gives STUN,
  plus TURN from `ICE_SERVERS` (JSON array of RTCIceServer, e.g. Metered's
  static credentials) or `CLOUDFLARE_TURN_KEY_ID` +
  `CLOUDFLARE_TURN_KEY_TOKEN` (credentials minted for 24 h, renewed at
  12 h; Cloudflare TURN's first 1,000 GB a month are free).
- `GET /api/healthz` is liveness (the image's `HEALTHCHECK`);
  `GET /api/readyz` answers 503 once the database is down or the server is
  draining. On SIGTERM the server drains: new sockets are turned away,
  players get close code 1001 and reconnect, then the port and database
  close (10 s at most).
- Limits in `RealtimeHub`: a full server or address closes new sockets with
  1013, a full room or the room cap answers `room:refused` (the client
  shows it in the status line and backs off its reconnects up to 30 s), a
  socket over its message budget has messages dropped and is closed with
  1008 if it keeps on, and silent sockets are dropped by a ping every
  `heartbeatSec`.
- CI's `image` job builds the image on PRs and on `dev`/`main`, starts it,
  waits for `/api/readyz` and checks it stops gracefully. No host is picked
  yet (Georgi, Dec 5), so nothing deploys it.

#### Branching, CI & Previews

- `main` is the release branch; `dev` is the integration branch. Cut every
  feature branch from `dev`, open its PR into `dev`, and merge `dev` into
  `main` for releases. Never commit directly to `main` or `dev`.
- `.github/workflows/ci.yml` runs `bun install --frozen-lockfile`,
  `bun run lint`, `bun run test` and `bun run build` on every push and on PRs into `dev`/`main`.
  Commit `bun.lock` whenever dependencies or workspaces change.
- `.github/workflows/pages.yml` rebuilds GitHub Pages after each CI run and on
  branch deletion: every branch is built under `/b/<branch-slug>/` and the site
  root lists all branches with their last commit. It runs from the default
  branch's copy of the workflow. Previews are built with `VITE_BACKEND=none`
  (see `src/config/runtime.ts`): with no backend, the realtime client stays
  `offline` and never opens `/ws`, and the SQLite API storage driver is hidden.
  Reference public assets as `/file` in `index.html` so Vite applies the base.

## metro-rush-99 `.agents/skills/midtown-madness-1999-spec/SKILL.md` (verbatim; `AGENTS.md` requires reading it before gameplay changes)

---

name: midtown-madness-1999-spec
description: >-
Technical, gameplay, physics, AI, and 1999 retro graphics specification inspired
by Midtown Madness (1999). Use when designing, extending, or auditing Metro
Rush 99 vehicles, arcade-sim driving physics, city streaming/drawbridges,
traffic/police/rival/pedestrian AI, race modes, 1999 WebGL2 rendering, or HUD
and camera systems.
---

### Midtown Madness (1999) Reference Skill

This skill provides the ground-truth architectural, gameplay, AI, and 1999-era
graphics specification for **Metro Rush 99**, adapted from Angel Studios'
_Midtown Madness_ (1999).

> [!IMPORTANT]
> Read [the full specification](references/midtown-madness-1999-specification.md)
> whenever modifying vehicle physics, city landmarks/drawbridges, AI systems,
> game modes, rendering passes, or HUD/camera behavior.
>
> **Original IP Rule:** Apply the mechanics, mass ratios, rendering techniques,
> and UX patterns from the specification using **100% original IP** names for
> Metro Rush 99 vehicles, streets, and landmarks (never copy copyrighted car
> brands or trademarks into shipped code or UI).

#### Core Implementation Directives

1. **Prioritize Open-City Routing**
   - Never add invisible walls blocking alleys, parks, plazas, or shortcuts in
     Cruise, Blitz, or Checkpoint modes.
   - Only use physical corner/perimeter race barriers in **Circuit** mode to
     frame the closed track loop.

2. **Enforce the ESRB "E" Pedestrian Rule**
   - Pedestrians must proactively detect approaching vehicles within their
     safety radius and trigger an evasive dive/leap animation perpendicular and
     away from the vehicle.
   - Never implement pedestrian impact damage, ragdoll gore, or lethal hits.

3. **Respect Mass Ratios & Drivetrain Feel**
   - Collision impulses must scale realistically by inverse mass (`1 / m`):
     heavy vehicles (Bus ~7.8t, Semi Hauler ~9.2t) plow sedans aside while
     featherweight cars (Roadster ~950kg) bounce sharply and take heavier
     damage.
   - Maintain distinct `FWD`, `RWD`, and `AWD` handling, Automatic/Manual
     gearboxes, surface friction (`asphalt`, `sidewalk`, `grass`, `water`), and
     weather grip scaling (`clear`, `cloudy`, `rain`, `snow`).

4. **Maintain 1999 Visual Authenticity**
   - Favor low-poly faceted geometry, nearest-neighbor/retro texture sampling,
     per-vertex Gouraud directional + hemisphere lighting, dynamic nighttime
     headlight vertex cones, linear distance fog, projected planar blob shadows,
     fake spherical chrome/gloss reflection passes, and particle smoke/sparks
     over modern PBR pipelines.

5. **Police, Rivals, and World Dynamics**
   - Patrol cruisers pursue speeding or colliding players—except when the
     player drives the police interceptor variant (`interceptor_gt`), which
     cruisers ignore.
   - Preserve dynamic waterfront drawbridges (usable as stunt ramps when
     partially raised) and the elevated `'L'` transit viaduct with animated
     trains.

#### Reference Index

- **[Full Technical, Gameplay & Graphics Specification](references/midtown-madness-1999-specification.md)**:
  Complete reference covering DirectX 6.1 lineage, `.ar`/`.bms`/`.tex` asset
  concepts, spatial partitioning, 4 times of day & 4 weather states, vehicle
  damage, core game modes, vehicle roster profiles, AI systems, HUD, and 4
  camera views (including 3D Cockpit view).
