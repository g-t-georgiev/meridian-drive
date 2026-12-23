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

Coordinates are world metres: x east, z south, y up, from the area's origin. Every edit has its own `id`. Edits name what they change by its stable id: roads `w<way>:<k>`, junctions `n<node>`, buildings and areas `w<way>` or `r<relation>`. Whatever an edit adds gets the id `x:<edit id>`, so later edits can refer to it. A split makes the junction `x:<edit id>` and the roads `x:<edit id>:a` (from the old road's start) and `x:<edit id>:b` (to its end); a junction put on roads splits the k-th road into `x:<edit id>:<k>:a` and `:b`. The report's `created` lists what each edit added, and a later edit that names a split or removed road is orphaned with the edit that took it (`split by s1 into x:s1:a and x:s1:b`).

| op                               | What it does                                                                                                                                                                                                                                                            |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `landcover`                      | Paints `kind` (grass, meadow, cropfield, cornfield, desert, forest, mixed, urban, park, water, parking, plaza) over `outline`. By default it replaces the buildings and areas inside it; `clear` can also take footpaths and roads of given classes, or keep buildings. |
| `removeBuilding` / `addBuilding` | Takes out an OSM building, or adds one (`kind`, `height`, `outline`).                                                                                                                                                                                                   |
| `removeArea`                     | Takes out an OSM area (park, parking, …).                                                                                                                                                                                                                               |
| `removeRoad`                     | Takes out a road; junctions no road uses any more go with it.                                                                                                                                                                                                           |
| `editRoad`                       | Changes a road's `attributes` (class, lanes, lane width, speed limit, surface, bridge, tunnel, layer, name) and/or its shape (`curve`).                                                                                                                                 |
| `addJunction` / `moveJunction`   | Adds a junction, or moves one (every road meeting there moves its end with it). With `on: [road ids]`, the roads are split at the new junction and meet there (a crossing made a junction); each must pass within 25 m of `pos`.                                        |
| `splitRoad`                      | Splits road `target` in two at its point nearest `at`, with a junction there. The halves keep the road's attributes, profile and banking. Orphaned if the road no longer passes within 25 m of `at`.                                                                    |
| `editRun`                        | One height `profile` across a run of connected roads (`roads`, in order along the run; s runs along the whole run). Each road gets its slice as its own profile, and `mode` as its earthworks. See [Road runs](#road-runs).                                             |
| `addRoad`                        | A new road between two junctions (OSM or added) with a `curve` and `attributes`: crossroads, bridges, overpasses that aren't in the real world.                                                                                                                         |
| `terrain`                        | Flattens `outline` to `height`, or raises / lowers it by `height`, fading out over `falloff` metres.                                                                                                                                                                    |

## Road curves

Edited and added roads are stored as control points, not as dense polylines: the same s/t road model OpenDRIVE uses, a plan curve plus functions of the distance `s` along it.

- `plan`: shape handles from the start junction to the end junction. The ends snap to the junctions; the handles between are not graph nodes (splitting a road or adding a junction is its own edit). The centreline is a centripetal Catmull-Rom curve through every handle: smooth, no loops or cusps. The build samples it every 2 m or less.
- `profile`: `[s, height]` points. Heights between them follow a monotone cubic, which never overshoots a crest or dips below a valley it was given. The ends meet their junctions' ground unless the profile sets them. Without a profile the road follows the ground, or a bridge's straight grade.
- `banking`: `[s, radians]` points, linear between them; positive raises the left edge. Written to the graph as `bank` per point. Where the road is at its own heights (it has a `profile`), the surface tilts across by `tan(bank)` per metre from the centre, its collider with it, and the ground shaped to it follows that cross slope out to the shoulder. A draped road (no profile) stays on the ground.

The build warns (manifest `overlay.warnings`) when an edited profile is steeper than its class allows: 6 % motorway and trunk, 8 % primary and secondary, 12 % tertiary and residential, 15 % service, 20 % track. A smooth profile is steepest between its points, so it can exceed the grade its points suggest. The game's clearance rule still applies to every bridge deck, edited or not.

Unedited OSM roads keep exactly the geometry they had: an empty overlay builds the same world as none.

## Ground surfaces

What the tyres feel off the road comes from the land cover, per 8 m cell of each tile (`terrainSurfaces` in packages/world-render):

| Land cover                               | Surface      | Grip | Rolling resistance |
| ---------------------------------------- | ------------ | ---- | ------------------ |
| none, grass, meadow, park, sports, mixed | grass        | 0.50 | 0.050              |
| none, slope steeper than 0.8 (39°)       | dirt         | 0.60 | 0.035              |
| cropfield, cornfield                     | dirt         | 0.60 | 0.035              |
| desert                                   | sand         | 0.45 | 0.120              |
| forest                                   | forest floor | 0.55 | 0.060              |
| parking, plaza, urban                    | concrete     | 0.95 | 0.012              |

Grip is relative to dry asphalt. The game hands each tile's grid to the physics with its heightfield (`set_terrain_surfaces`); a wheel on the heightfield takes the surface of the cell under its contact, through level-of-detail swaps. Roads, decks and walls keep their own colliders and surfaces. Water is grass for now (nothing drives into it yet).

## Where roads meet

The client fits the roads together when it loads the map, on top of the build's heights (`packages/world-import/src/clearance.ts`, `packages/world-render/src/roads.ts` and `fit-tile.ts`), so no rebuild is needed:

- **Decks carry on.** A bridge that meets another raised road stays at its height up to the junction. Only an end that meets a road on the ground comes down to it.
- **Ramps.** A bridge that leaves a higher deck starts at the deck's height. A road on the ground that joins a raised or cut road is brought to its height while it runs beside it, then returns to its own at its class's grade.
- **Overlaps.** Where two roads run on each other within 1.6 m of height, they share the higher surface, and no barrier stands on another road's lanes. No pillar stands in a road under a deck.
- **Underpasses.** A tunnel of up to 150 m under other roads is opened as a street in a cut. The elevation data has no bridges in it, so a freeway's bank fills the street and a ramp dips down to it. Ramps are raised over the street. A road with an edited profile stays where it is, and the street is dug down to 4.3 m of headroom under it, with the streets it joins, at up to 20 %. The roads above stand on decks there. Any other tunnel stays closed, and traffic treats its ends as dead ends.
- **No gaps.** Every tile builds the part of each road's surface that lies in it, from the whole road, and cuts it at the tile's border, so the next tile goes on at the same points and heights. Where a road goes on as another one in a bend, both end in the same line across.
- **Ground under asphalt.** Where the ground would stick up through a road's surface, it is lowered.
- **Verges.** Where the ground beside a road ends up lower than its edge (8 cm to 1.5 m), a strip of ground slopes from the edge out to it, at most 5 m wide, level where a bank rises beside the road. It is drawn with the ground and solid (dirt), so a car that left the road can drive back onto it.
- **Ground and buildings.** Ground above a road in a cut is lowered. A building that stands in a street is drawn in by up to 40 %, or left out when that isn't enough. Service roads and tracks may run through buildings. A mapped building listed under 2 m gets one storey (3 m), because such heights are survey mistakes; one added in the editor keeps its height.

## Road runs

OSM cuts a freeway into many short ways: a bridge over a street is often a 40 m way of its own between two approaches. The clearance rule keeps a deck's ends where they are, so a short deck can't rise enough at the road's grade, and the crossing stays short of headroom. The fix is one profile across the deck and its approaches: an `editRun`.

- **The run** of a road (`packages/world-import/src/runs.ts`, `findRun`) follows it through its junctions while the way on is clear: the same road class, the direction of travel on one-way roads, and the straightest continuation, turning less than about 35 degrees. It stops after 4 km.
- **The profile** is `[s, height]` points along the whole run. Each road gets its slice as its own profile, sampled every 10 m (and at every run point on it), so the roads meet without a kink. A road listed against its direction (`to` end first) takes its slice backwards.
- **Clearance fixes.** The editor's **Fix** proposes the profile (`clearanceProfile`): the run's solved heights, raised to each crossing's need, easing back at 95 % of the class's grade with 30 m vertical curves, its ends kept, and never higher than leaves the decks over the run their own headroom. Bumps in the ground data fill in to the grade. The approaches are then embankments (or decks, where more than 4 m up), by the earthworks rules.

`content/worlds/hollywood/edits.json` fixes Hollywood's 12 freeway clashes this way with five runs; built with it, the world has no clash and no grade warning.

## Editing in the editor

The world editor (`apps/editor`, [docs/editor.md](editor.md)) reads and writes this file: it shows the edits over the map before a rebuild, runs the build, and lists the overlay report.
