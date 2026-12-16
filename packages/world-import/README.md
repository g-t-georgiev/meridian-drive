# @meridian/world-import

Turns an OpenStreetMap extract (Overpass JSON, `out geom`) plus public elevation data into
the game's world format: 256 m tiles with a 65 x 65 heightfield, road pieces with heights,
buildings, areas and footpaths, and one road graph (junctions + edges with lanes, speed
limits, surface, bridges) for AI traffic and routing.

```
bun run import --in la-downtown.json --out out/la --name "Downtown LA" \
  --origin 34.0466,-118.2551 --half-size 768 --preview
```

- Coordinates: metres, x = east, z = south (north is -z), y = up, origin at `--origin`.
- Elevation: AWS Terrain Tiles (Terrarium PNG, zoom 15 by default), cached in `.cache/elevation`. `--flat` skips it.
- Bridges and tunnels get a straight grade between their ends instead of following the terrain.
- Output is JSON for now; a binary tile format comes with streaming (engine hardening phase).
- Stable ids: junctions are `n<osm node id>`, road edges `w<osm way id>:<k>` (k = the split's index along the way's own node order, so one-way flips don't renumber), buildings and areas `w<id>` / `r<relation id>.<part>`, footpaths `w<id>`. Tiles reference edges by these ids, the output is sorted by them, and the same data gives byte-identical files whatever the input order. Generated content with no source id uses `contentId(prefix, content)` (a hash of its canonical JSON).
- Versioning: every file (manifest, `graph.json`, tiles, the `ue/` manifest) carries `schemaVersion` (now 4; version 1 called it `format` and used array positions as ids). Read files through `readVersioned(kind, json)`: it rejects files from a newer importer and migrates older ones (v1 manifests and graphs migrate; v1 tiles can't, re-import them).
- Data licence: OSM is ODbL. The manifest's `source.datasets` lists every dataset used, with its licence, share-alike flag and credit line (from `provenance.ts`; flat imports credit OSM alone), and `source.attribution` is the line the game must show. See [DATA_SOURCES.md](../../DATA_SOURCES.md). Schema 3 added these; older manifests migrate.

v0 limits: no lane-level graph or turn restrictions yet, no traffic signal nodes (the
extract must include nodes for that), large areas are assigned to the tile of their centre.

## Unreal Engine export (`--ue`)

Writes `ue/` next to the tiles, for the metro-rush-ue project:

Coordinates follow the project-wide convention in [`crates/coords`](../../crates/coords), the single source of truth for Meridian ↔ Unreal (the vehicle FFI uses the same map). A point maps as `100 * (z, -x, y)`, so Unreal +X is south, +Y west and +Z up, in cm, and a car facing +Z here faces +X there. `src/ue-coords.ts` mirrors it and is tested against `crates/coords/vectors.json`. Exports from schema 3 and earlier used X east / Y south: re-export them.

- `manifest.json`: cm, axes, origin lat/lon,
  heightmap size, extent, min/max height, and the landscape scale and location that
  reproduce it exactly. Unreal places pixel (column c, row r) of value v at
  `X = location.x + c * scale.x`, `Y = location.y + r * scale.y`,
  `Z = location.z + (v - 32768) * scale.z / 128`. `landscapeLocation` is the min corner (`extent.minX`, `extent.minY`), the north-east corner of the area. A test round-trips a sloped terrain through these formulas.
- `heightmap.png`: 16-bit grayscale at a landscape size (505, 1009, 2017 or 4033 px, about 1 m per sample). Columns run along Unreal X (south), rows along Unreal Y (west): row 0 is the east edge, column 0 the north edge.
- `roads.json`: one polyline per road edge, per-point Z, width, lanes, class, surface, bridge/tunnel/layer. `graph.json` stays the routing source.
- `buildings.json`: footprints in cm with base Z and height (the axis map mirrors, so outlines are clockwise seen from above in Unreal).
