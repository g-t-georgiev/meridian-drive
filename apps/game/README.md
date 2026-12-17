# @meridian/game

The game client: one ECS world (`@meridian/ecs`), the Rust physics in WASM (`@meridian/physics`) at a fixed 120 Hz, terrain streamed around the car into both physics and the renderer, a chase camera and the WebGPU renderer (`@meridian/render`).

```sh
bun run --filter @meridian/world-import area hollywood   # once: import the slice's world into data/world
bun run --filter @meridian/physics build:wasm            # once, and after Rust changes
bun run --filter @meridian/game dev                      # http://localhost:5190
```

- `?world=<area>` loads `/world/<area>/`. The dev and preview servers serve it from the git-ignored `data/world/<area>`. The default is `hollywood`.
- `?world=test` uses a generated world (rolling hills with a straight road), so nothing needs importing. The CI smoke test uses it.
- `?offscreen` renders into an offscreen texture (headless browsers can't present WebGPU canvases).

Controls: W A S D or the arrow keys, Space for the handbrake. Hold brake when stopped to reverse. E / Q shift up / down on a manual gearbox. A standard gamepad works too: triggers for throttle and brake, the left stick to steer, A for the handbrake, RB / LB to shift.

## How it fits together

| Piece               | Where                                   | Runs                                                                                                                                                   |
| ------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `PlayerInputSystem` | `src/systems.ts`                        | Fixed tick, Input phase: samples `DriverControls` (keyboard ramps, gamepad pass-through) into the player car's `DriverInput`.                          |
| `PhysicsSystem`     | `src/systems.ts`                        | Fixed tick, Simulation phase: steps the WASM physics, then copies each car's pose (keeping the previous one) and `car_state`.                          |
| `TerrainSystem`     | `src/systems.ts`, `src/terrain.ts`      | Every 15 ticks: plans tiles around the cars (full within 1 tile, coarse out to 3), fetches them and loads each into physics and the renderer together. |
| `CarRenderSystem`   | `src/systems.ts`                        | Each frame: draws the car between the last two ticks (interpolated) and turns, steers and compresses its wheels.                                       |
| `ChaseCameraSystem` | `src/systems.ts`, `src/chase-camera.ts` | Each frame: follows the car with a heading lag and speed pull-back, kept above the ground.                                                             |
| World sources       | `src/world-source.ts`                   | `HttpWorld` (importer files) or `SyntheticWorld` (generated). The spawn is the middle of the main road nearest the origin.                             |

The terrain is drawn with the same triangles as the physics heightfield, so the wheels sit on what you see. Off-road ground is grass to the physics.

## The world on a tile

When a tile first loads, `src/world/tile-content.ts` builds what stands on it, once, for both the renderer and the physics:

- **Roads** (`roads.ts`): carriageways from the road graph's lanes and widths, lane markings (double yellow between directions, dashed white between lanes, white edge lines on bigger roads), each a few centimetres above the terrain. They are asphalt colliders, so the car drives on the road it sees.
- **Elevated roads** (`road-network.ts`): a bridge deck keeps at least 5 m of headroom over every road it crosses on a lower layer, plus 0.9 m of deck. The solver raises the deck there and eases it back to its fixed ends at no more than the road class's grade (6 % motorway, 8 % primary/secondary, 12 % otherwise). A crossing it can't clear that way is listed in `roads.clashes` for the editor. Decks get edges, barriers and pillars, all concrete colliders. Tunnels aren't drawn yet.
- **Buildings** (`buildings.ts`): footprints extruded from just below the ground to their height with a flat roof, one of six plain materials picked from the building's kind and id. Walls are colliders.
- **Ground colour** (`terrain-texture.ts`): one texel per 4 m cell, dry grass on the flat, scrub on slopes, dirt where it's steep, and the land-use areas (parks, lawns, parking, water) painted over it.

`bun run --filter @meridian/game smoke` builds the game and drives it in headless Chromium for 4 seconds of simulation. It uses SwiftShader as on CI; `SMOKE_GPU=1` uses the machine's GPU instead.

## Play-test preview

`.github/workflows/pages.yml` builds the game from every push to `dev` and publishes it to GitHub Pages at `https://<owner>.github.io/<repo>/`. Open it on any device with WebGPU; without WebGPU the page says which browsers to use.

The Hollywood world is git-ignored (12 MB, OpenStreetMap and elevation data), so the workflow downloads it from the release named by `WORLD_RELEASE` in `pages.yml`, now `world-hollywood-v3` (v3 has the hill roads levelled across) (asset `hollywood.tar.gz`, about 3 MB) and unpacks it into the build. This keeps the repository lean: a world update is a new asset, not 12 MB in git history. Without the asset the preview falls back to the generated test world (`?world=test`).

To publish an updated world (from the repository root, after `bun run --filter @meridian/world-import area hollywood`, which applies `content/worlds/hollywood/edits.json`), make a new numbered release and leave the older ones as they are:

```sh
tar -czf hollywood.tar.gz -C data/world hollywood
gh release create world-hollywood-v4 hollywood.tar.gz --latest=false --title "World data: Hollywood + Mulholland (v4)" --notes "Map data © OpenStreetMap contributors (ODbL). Elevation: Terrain Tiles (Mapzen / Tilezen) from USGS 3DEP, SRTM, GMTED2010, ETOPO1 and others."
```

Then point `WORLD_RELEASE` in `.github/workflows/pages.yml` at it and rerun the workflow (Actions → Play-test preview → Run workflow). Pages must use GitHub Actions as its source (Settings → Pages → Build and deployment → Source: GitHub Actions).

Build the same thing locally with `GAME_BASE=/meridian-drive/ VITE_DEFAULT_WORLD=hollywood vp run --filter @meridian/game build` (in Git Bash also set `MSYS_NO_PATHCONV=1`, or the base path is rewritten as a Windows path).
