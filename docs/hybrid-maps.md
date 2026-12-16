# Hybrid maps: edits on top of OpenStreetMap

A world starts as an OpenStreetMap import and is then changed by an **overlay**: a list of edits kept in its own file, `content/worlds/<area>/edits.json`. The world build reads OSM, applies the edits in order, and only then tiles the result. Nothing is written back into the OSM data, so:

- a fresh OSM download (fixes, new roads) keeps every edit;
- an edit whose target vanished from OSM is **reported**, never dropped: the build prints it and the world manifest lists it under `overlay.orphaned`, for the editor to show and fix.

Code: `packages/world-import/src/overlay.ts`; tests: `packages/world-import/test/overlay.test.ts`.

## The file

```json
{
  "schemaVersion": 1,
  "edits": [
    {
      "op": "landcover",
      "id": "fields",
      "kind": "cornfield",
      "outline": [
        [400, -200],
        [650, -200],
        [650, 0],
        [400, 0]
      ]
    },
    {
      "op": "editRoad",
      "id": "crest",
      "target": "w7994250:0",
      "curve": {
        "plan": [
          [310, 80],
          [360, 60],
          [420, 70]
        ],
        "profile": [[60, 182.5]]
      }
    }
  ]
}
```

Coordinates are world metres: x east, z south, y up, from the area's origin. Every edit has its own `id`. Edits name what they change by its stable id: roads `w<way>:<k>`, junctions `n<node>`, buildings and areas `w<way>` or `r<relation>`. Whatever an edit adds gets the id `x:<edit id>`, so later edits can refer to it.

| op                               | What it does                                                                                                                                                                                                                                                            |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `landcover`                      | Paints `kind` (grass, meadow, cropfield, cornfield, desert, forest, mixed, urban, park, water, parking, plaza) over `outline`. By default it replaces the buildings and areas inside it; `clear` can also take footpaths and roads of given classes, or keep buildings. |
| `removeBuilding` / `addBuilding` | Takes out an OSM building, or adds one (`kind`, `height`, `outline`).                                                                                                                                                                                                   |
| `removeArea`                     | Takes out an OSM area (park, parking, …).                                                                                                                                                                                                                               |
| `removeRoad`                     | Takes out a road; junctions no road uses any more go with it.                                                                                                                                                                                                           |
| `editRoad`                       | Changes a road's `attributes` (class, lanes, lane width, speed limit, surface, bridge, tunnel, layer, name) and/or its shape (`curve`).                                                                                                                                 |
| `addJunction` / `moveJunction`   | Adds a junction, or moves one (every road meeting there moves its end with it).                                                                                                                                                                                         |
| `addRoad`                        | A new road between two junctions (OSM or added) with a `curve` and `attributes`: crossroads, bridges, overpasses that aren't in the real world.                                                                                                                         |
| `terrain`                        | Flattens `outline` to `height`, or raises / lowers it by `height`, fading out over `falloff` metres.                                                                                                                                                                    |

## Road curves

Edited and added roads are stored as control points, not as dense polylines: the same s/t road model OpenDRIVE uses, a plan curve plus functions of the distance `s` along it.

- `plan`: shape handles from the start junction to the end junction. The ends snap to the junctions; the handles between are not graph nodes (splitting a road or adding a junction is its own edit). The centreline is a centripetal Catmull-Rom curve through every handle: smooth, no loops or cusps. The build samples it every 2 m or less.
- `profile`: `[s, height]` points. Heights between them follow a monotone cubic, which never overshoots a crest or dips below a valley it was given. The ends meet their junctions' ground unless the profile sets them. Without a profile the road follows the ground, or a bridge's straight grade.
- `banking`: `[s, radians]` points, linear between them; positive raises the left edge. Written to the graph as `bank` per point.

The build warns (manifest `overlay.warnings`) when an edited profile is steeper than its class allows: 6 % motorway and trunk, 8 % primary and secondary, 12 % tertiary and residential, 15 % service, 20 % track. A smooth profile is steepest between its points, so it can exceed the grade its points suggest. The game's clearance rule still applies to every bridge deck, edited or not.

Unedited OSM roads keep exactly the geometry they had: an empty overlay builds the same world as none.

## Editing in the editor

The world editor (`apps/editor`, [docs/editor.md](editor.md)) reads and writes this file: it shows the edits over the map before a rebuild, runs the build, and lists the overlay report.
