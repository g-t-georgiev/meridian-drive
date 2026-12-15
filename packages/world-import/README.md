# @meridian/world-import

Turns an OpenStreetMap extract (Overpass JSON, `out geom`) plus public elevation data into
the game's world format: 256 m tiles with a 65 x 65 heightfield, road pieces with heights,
buildings, areas and footpaths, and one road graph (junctions + edges with lanes, speed
limits, surface, bridges) for AI traffic and routing.

```
node src/cli.ts --in la-downtown.json --out out/la --name "Downtown LA" \
  --origin 34.0466,-118.2551 --half-size 768 --preview
```

- Coordinates: metres, x = east, z = south (north is -z), y = up, origin at `--origin`.
- Elevation: AWS Terrain Tiles (Terrarium PNG, zoom 15 by default), cached in `.cache/elevation`. `--flat` skips it.
- Bridges and tunnels get a straight grade between their ends instead of following the terrain.
- Output is JSON for now; a binary tile format comes with streaming (engine hardening phase).
- Data licence: OSM is ODbL. The manifest carries the attribution string the game must show.

v0 limits: no lane-level graph or turn restrictions yet, no traffic signal nodes (the
extract must include nodes for that), large areas are assigned to the tile of their centre.

## Unreal Engine export (`--ue`)

Writes `ue/` next to the tiles, for the metro-rush-ue project:

- `manifest.json`: cm, axes X east / Y south / Z up (no flips in Unreal), origin lat/lon,
  heightmap size, extent, min/max height, and the landscape scale and location that
  reproduce it exactly.
- `heightmap.png`: 16-bit grayscale at a landscape size (505, 1009, 2017 or 4033 px, about 1 m per sample), row 0 = north edge.
- `roads.json`: one polyline per road edge, per-point Z, width, lanes, class, surface, bridge/tunnel/layer. `graph.json` stays the routing source.
- `buildings.json`: footprints in cm with base Z and height.
