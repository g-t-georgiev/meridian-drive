# The world editor

`apps/editor` shows the world in 3D, exactly as the game draws it — the game's renderer (`packages/render`) and the game's own tile meshes (`packages/world-render`) — from the whole map down to street level, and edits it non-destructively on top of the OpenStreetMap import. Zoomed out, the world looks small and flat; up close it is in full detail, with its real heights, so the height and placement of roads, buildings and land cover are tuned where you can see them. Edits are saved as the hybrid-map overlay (`content/worlds/<area>/edits.json`, see [hybrid-maps.md](hybrid-maps.md)); the OSM data is never changed.

```
bun run --filter @meridian/world-import area hollywood   # build the world once
bun run --filter @meridian/editor dev                    # http://localhost:5191/?world=hollywood
bun run --filter @meridian/game dev                      # for "Drive here" (http://localhost:5190/)
```

The editor needs WebGPU (current Chrome or Edge), like the game.

## Camera

| Input                             | Does                                                                   |
| --------------------------------- | ---------------------------------------------------------------------- |
| Left-drag (on empty ground)       | Pan                                                                    |
| Right-drag, middle-drag, Alt+drag | Orbit and tilt, from straight down to just above the horizon           |
| Wheel                             | Zoom towards the point under the cursor (eased), from 40 km out to 4 m |
| Arrow keys                        | Pan                                                                    |
| Home / **Whole map**              | Frame the whole world from straight above                              |

The camera (`src/camera.ts`) orbits a target on the ground; its near and far planes follow the distance, so the same view works at street level and over the whole map. The renderer draws relative to the camera, so precision holds anywhere on a large map.

## Large maps: levels of detail

The editor never loads the whole world. Each frame, `selectLod` (`packages/world-render/src/lod.ts`) walks the overview pyramid ([world-overview.md](world-overview.md)) from its top down to the full tiles:

- A piece is refined while its cells would look bigger than a few pixels on screen (screen-space error, 12 px in the editor), so near the camera you get full 256 m tiles and further away coarser and coarser overview nodes, down to a handful of files for the whole map.
- Pieces outside the view are skipped (frustum culling).
- Coarse first: a piece is fetched before its children, and until all of a piece's children are ready the piece itself is drawn in their place, so zooming never shows holes.
- Far pieces are real meshes (`overview-mesh.ts`): the ground from the node's height grid, coloured by its land cover, with its main roads and big buildings.
- Full tiles are built by the same code as in the game (`buildTileContent`, `terrainGlb`): terrain, roads, bridge decks, footpaths, buildings, land cover.
- Data and GPU models sit in bounded caches (600 pieces of data, 500 models), the least recently drawn evicted first; at most 12 fetches and 3 model builds run at once.

`packages/world-render` is shared with the game: the game's terrain uses it for its tiles, and can use `selectLod` and the far meshes for distant scenery.

## Tools

| Tool                | How                                                                                                                                                                                                                                                                                                         |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Select road (S)     | Click a road (picking is in 3D, so a bridge deck picks over what runs under it). Its edges light up; the side panel shows its class, lanes and bridge/layer, and the profile view below shows its height.                                                                                                   |
| Reshape a road      | Its handles stand on the road as white markers on stems. Drag a **marker** to move the handle over the ground; drag its **stem** (or Shift+drag) to raise or lower the road there. Double-click the road to add a handle; right-click a handle to remove it. The ends stay on their junctions.              |
| Height profile      | The profile view stays as a precise helper: click to add a height control point, drag one to move it, right-click to delete. The profile is a smooth monotone curve through the points, anchored to the road's ends. Stretches steeper than the road class allows are red, with the steepest grade.         |
| Whole run (R)       | **Edit the whole run** by the selected road: the road's run (its continuation through junctions: same class, straightest way on) lights up, and the profile view shows and edits one profile across all of it, saved as an `editRun`. **Edit this road alone** goes back.                                   |
| Clearance           | Crossings with less than 5 m of headroom (after the build's clearance solver, live as you edit) show in 3D: the deck in red and an orange frame at the height it needs. The side panel lists them; click one to fly to it and select the deck. **Fix** lifts the deck's run to clear it (see below).        |
| Split road (C)      | Click a road where it should be split: a junction goes there and the road becomes two (`splitRoad`). A marker shows the split until **Rebuild**, after which each half can be selected and edited.                                                                                                          |
| Junction (J)        | Click where roads cross: every road within 4 m is split there and they meet at one new junction (`addJunction` with `on`). Shown as a marker until **Rebuild**.                                                                                                                                             |
| Land cover (L)      | Click the corners of an area on the ground, double-click or Enter to finish; the outline is draped on the terrain and the area is painted in the tiles at once. Pick the cover (grass, meadow, cropfield, cornfield, desert, forest, mixed, urban, park, water…); **clear buildings** removes those inside. |
| Add building (B)    | Click the corners of a footprint on the ground; the building stands on the terrain, with the height from the side panel.                                                                                                                                                                                    |
| Delete building (X) | Click a building (in full detail): it is outlined in red under the cursor.                                                                                                                                                                                                                                  |
| Undo / redo         | Ctrl+Z, Ctrl+Y (or Ctrl+Shift+Z). Each edit can also be removed from the **Edits** list; **Reset to OSM** drops a road's edit.                                                                                                                                                                              |
| Save                | Ctrl+S writes `content/worlds/<area>/edits.json` (through the dev server).                                                                                                                                                                                                                                  |
| Rebuild             | Saves, runs the world build with the edits and shows the overlay report (applied, orphaned, invalid, grade warnings). Reload to see the rebuilt world.                                                                                                                                                      |
| Drive here          | Opens the game on the road nearest the selected road's middle (or the view's centre), facing along it (`?at=x,z`).                                                                                                                                                                                          |

Edits show in the tiles before any rebuild: the tiles an edit touches are rebuilt with it applied (`edited-tile.ts`: edited roads take their new solved centrelines, cut to each tile the way the importer cuts them; removed or cleared buildings and areas drop out; new buildings and land cover go in), the old model staying on screen until the new one is ready.

Handles are shape controls, not graph nodes: moving or adding one never splits the road or adds a junction. Splitting a road or adding a junction is its own tool (above), and the overlay report lists the ids they create. Course routes over a road that was cut follow its pieces by themselves: see [race.md](race.md#routes-over-split-roads).

**Fixing a clash.** A freeway bridge in OSM is often a short way of its own, and the clearance rule keeps its ends on the approaches, so it can't rise enough. **Fix** selects the deck's whole run and gives it one profile ([hybrid-maps.md](hybrid-maps.md#road-runs)): raised to clear the crossing at the class's grade, with the approaches on embankments, and kept under any bridge that crosses over the run. Adjust it in the profile view like any other, or undo it.

**Earthworks.** A road given its own heights stops following the ground. The ground is shaped to meet it, in the world build (`packages/world-import/src/earthworks.ts`), so the game drives on exactly what the editor shows:

- **Fill and cut.** Under the road and a 1 m shoulder, the ground sits just below the surface. Beyond that, a side slope of about 1:1.5 (never shorter than 3 m) blends back into the original ground. Above the ground this is an embankment; below it, a cut.
- **Deck.** Where the road is more than 4 m above the original ground, it becomes a deck on pillars and the ground under it is left alone. The fill rises to the deck's ends and rounds off there like an abutment. Decks shorter than 8 m stay embankment, and decks with less than 12 m between them join into one.
- **Per-road choice.** The selected road's panel offers **Ground**: _auto_ (the default, as above), _embankment only_ or _bridge (deck all along)_. It is saved as the road's `curve.mode` in the edits file. The panel also shows where the deck runs.

**Roads on the ground are level across.** Every other road (not a bridge, tunnel or raised layer) keeps the ground's heights along it, but not across it: the world build gives it a profile of the ground's height under its centreline, averaged over 6 m either way (less near its ends, so the roads at a junction all meet at the ground's height there), and levels the ground across it out to 4.5 m past its edges, with the same side slopes beyond. Before, a road on a hillside took the slope of the ground across its width (on Hollywood's hill roads 20–35°) and cars slid off it. Built with `levelRoads: false`, the importer keeps the old draped roads.

The viewport previews the earthworks at once, shaped over the ground as it is loaded. A road that was already shaped and is edited again shows its new shape over its old one until **Rebuild**, which shapes it from the original ground. The graph keeps that original ground for graded roads (`ground`), so deck spans are worked out the same way before and after a rebuild. Roads tagged as bridges or tunnels in OSM keep their own rules.

## Race courses

The **Race** section edits this world's courses (`content/races/<area>/<id>.json`, the format in [race.md](race.md)). Pick one from the list, or **New** to make one. Below it are the name, sprint or circuit, laps, and **clock**: seconds on the clock for a countdown race (empty for a race against the clock), and **traffic**: default (normal for a sprint, off for a circuit), off, light or normal.

| Tool      | How                                                                                                                                                                                                                                                                                        |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Gates (G) | Click a road to add a gate after the selected one (or at the end). It lines up with the road, facing on from the gate before it, and spans the road with 3 m to spare. Drag a gate to move it (it lines up again). Delete removes it; [ and ] turn it 5°, F reverses it, + and - widen it. |
| Start (T) | Click where the car waits for the countdown: it faces along the road towards the first gate (and turns to face a new first gate). Drag it to move it.                                                                                                                                      |
| Route (O) | Click the roads the course follows, in driving order. A road that doesn't join the end of the route is reached by the shortest way. **Back** takes the last pick off, **Clear route** all of it. The route is kept in the course: off it, a racing car is put back at its last gate.       |

**Auto gates** lays the start and gates out along the route, replacing the gates there were (Ctrl+Z brings them back):

- a checkpoint just past every junction where the route turns off another road;
- a checkpoint inside every stretch that could be cut, where the route doubles back close to itself;
- then a gate wherever there would be more than **gate every** metres (400 by default) without one: a sector on straights, a checkpoint on bends;
- the finish at the route's end. A route that ends where it starts makes a circuit, its first gate on the start line.

With a gate selected, its kind is picked under the buttons: checkpoint (an arch), sector (an invisible split), time bonus (seconds added in a countdown race), slalom pole (with the side to pass on) or cone pair. A slalom pole or a cone pair starts 6 m wide; + and - change it.

In 3D the route is a wide blue band on the roads. The start is a green block, the gates are blue arches (the finish white, the selected one orange) with an arrow the way through, joined by a line on the ground. A sector is a line across the road, a slalom gate a pole with its passing side marked on the ground, and a cone pair two short posts. The list under the buttons selects a stop and flies to it. Ctrl+Z and Ctrl+Y undo and redo course edits while a race tool is on. **Save course** (and Ctrl+S) checks the course as the game does and writes its file; **Race here** opens the game on it, saved or not (`?course=`).

## Where things are

- `src/camera.ts`: the orbit camera, rays and projection, frustum test.
- `src/world-store.ts`: what exists (manifest, overview index), fetching pieces once, the data cache.
- `src/scene.ts`: the level-of-detail walk each frame, building GPU models from pieces (spread over frames), the model cache, rebuilding tiles when edits change.
- `src/edited-tile.ts`: a tile with the edits applied.
- `src/picking.ts`: ray against the ground (marched over the loaded heights), roads (a grid of segments), buildings.
- `src/gizmos.ts`: the 3D markers (selection, handles and stems, clashes, outlines) as one small model.
- `src/session.ts`: the editor model apart from the DOM: selection (a road or its run), handles (2D and 3D), profile, clash fixes, the edited and solved road network.
- `src/edits.ts`: the edit list with undo/redo, and what the edits change before a rebuild.
- `src/races.ts`: the race courses: the open course, gates placed along roads, gate kinds, the route and auto gates, undo/redo.
- `src/profile.ts`: the height profile view.
- `vite.config.ts`: the dev server's local API (`/api/edits/<area>`, `/api/build/<area>`, `/api/races/<area>[/<id>]`). It exists only in the dev server; a static build of the editor saves by download instead.
- `scripts/smoke.ts`: CI's smoke test — the editor in headless Chromium on a generated world: the whole map, zooming to street level, selecting a road and raising it by its stem.

## Backlog

- ~~Multi-segment height profiles~~ (done: road runs, **Edit the whole run** and **Fix**).
- ~~Road earthworks~~ (done; see Earthworks above). Was: a road raised or lowered off the ground stops floating. In the world build (so the game and the editor show the same thing), the terrain is filled into an embankment under it or cut away around it, with side slopes that blend into the ground over a few metres. Where the road is more than about 4 m above the original ground, it becomes a deck on supports instead, with a smooth hand-over between the two. That is the default (`auto`); a per-road overlay setting `mode: auto | embankment | bridge` forces one or the other. Decided by Georgi on 16 December 2026 ("Auto: embankment, bridge when high"). This removes the known limitation above.
- Fly mode (WASD at street level).
- ~~Splitting roads and adding junctions~~ (done: **Split road** and **Junction**).
