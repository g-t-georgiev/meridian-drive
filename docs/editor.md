# The world editor (v0)

`apps/editor` is a map of the whole world that you can zoom into down to full detail and edit, non-destructively, on top of the OpenStreetMap import. Edits are saved as the hybrid-map overlay (`content/worlds/<area>/edits.json`, see [hybrid-maps.md](hybrid-maps.md)); the OSM data is never changed.

```
bun run --filter @meridian/world-import area hollywood   # build the world once
bun run --filter @meridian/editor dev                    # http://localhost:5191/?world=hollywood
bun run --filter @meridian/game dev                      # for "Drive here" (http://localhost:5190/)
```

## Large maps

The map never loads the whole world:

- Zoomed out, it draws the **overview pyramid** ([world-overview.md](world-overview.md)): the level whose cells are about 4 px on screen, and only the nodes in view. The whole of Hollywood is 4 files totalling 72 KB.
- Zoomed in below about 4 m per pixel, it switches to the **full tiles**, again only those in view.
- While finer pieces load, the nearest coarser level already loaded is drawn in their place, so zooming never shows holes.
- Loaded pieces sit in a bounded cache (400 pieces); a bigger world adds levels on top without slowing the zoomed-out view.

The map is a top-down 2D canvas: a flat map is what these tools need, and it runs everywhere. A 3D view, using the game's renderer and tile streaming, is a later step.

## Tools

| Tool                | How                                                                                                                                                                                                                                                                                |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pan / zoom          | Drag the map; wheel to zoom at the cursor. **Whole map** frames everything.                                                                                                                                                                                                        |
| Select road (S)     | Click a road: the side panel shows its class, lanes and bridge/layer, and the profile view below shows its height.                                                                                                                                                                 |
| Reshape a road      | Drag its white **handles**. Double-click the road to add one; right-click a handle to remove it. The ends stay on their junctions. The road is redrawn as the same spline the build uses (centripetal Catmull-Rom, sampled every ≤2 m).                                            |
| Height profile      | In the profile view: click to add a height control point, drag one to move it, right-click to delete. The profile is a smooth monotone curve through the points, anchored to the road's ends. Stretches steeper than the road class allows are drawn red, with the steepest grade. |
| Clearance           | The side panel lists every crossing with less than 5 m of headroom after the build's clearance solver, live as you edit; click one to zoom to it and select the deck. The profile view marks the height the deck needs there.                                                      |
| Land cover (L)      | Click the corners of an area, double-click or Enter to finish. Pick the cover (grass, meadow, cropfield, cornfield, desert, forest, mixed, urban, park, water…); **clear buildings** removes the buildings inside.                                                                 |
| Add building (B)    | Click the corners of a footprint; the height comes from the side panel.                                                                                                                                                                                                            |
| Delete building (X) | Click a building (in full detail).                                                                                                                                                                                                                                                 |
| Undo / redo         | Ctrl+Z, Ctrl+Y (or Ctrl+Shift+Z). Each edit can also be removed from the **Edits** list; **Reset to OSM** drops a road's edit.                                                                                                                                                     |
| Save                | Ctrl+S writes `content/worlds/<area>/edits.json` (through the dev server).                                                                                                                                                                                                         |
| Rebuild             | Saves, runs the world build with the edits and shows the overlay report (applied, orphaned, invalid, grade warnings). Reload to see the rebuilt world.                                                                                                                             |
| Drive here          | Opens the game on the road nearest the selected road's middle (or the map centre), facing along it (`?at=x,z`).                                                                                                                                                                    |

Handles are shape controls, not graph nodes: moving or adding one never splits the road or adds a junction. Splitting a road or adding a junction will be a separate, explicit operation.

## Where things are

- `src/world-store.ts`: what to load for a view and zoom, the cache and the coarse stand-ins.
- `src/map-renderer.ts`: the 2D drawing (ground shaded by the terrain, land cover, buildings, roads by class, edits, handles, clashes).
- `src/session.ts`: the editor model apart from the DOM: selection, handles, profile, validation.
- `src/edits.ts`: the edit list with undo/redo, and what the map shows for it before a rebuild.
- `src/profile.ts`: the height profile view.
- `vite.config.ts`: the dev server's local API (`/api/edits/<area>`, `/api/build/<area>`). It exists only in the dev server; a static build of the editor saves by download instead.

The clearance rules (`RoadNetwork`) moved from the game into `packages/world-import` (`clearance.ts`) so the game and the editor share them, from the browser-safe entry `@meridian/world-import/browser`.
