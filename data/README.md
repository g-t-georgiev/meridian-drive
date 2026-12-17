# World data

The game's worlds are built from public data by [`area-cli.ts`](../packages/world-import/src/area-cli.ts). The raw extracts and the import output are **not committed**: they're derived data, and rebuilding takes a few seconds.

```sh
bun run --filter @meridian/world-import area hollywood            # fetch the OSM extract if missing, then import with terrain
bun run --filter @meridian/world-import area hollywood --refetch  # fetch a fresh extract first
```

| Area                                | What it covers                                                                                                                                                                                      | Origin           | Import size                                                                       |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | --------------------------------------------------------------------------------- |
| [`hollywood`](areas/hollywood.json) | The vertical slice: the Hollywood grid (Hollywood Blvd, Franklin, Highland), the Cahuenga Pass with US-101, the Hollywood Bowl and the start of Mulholland Drive. Terrain runs from 100 m to 405 m. | 34.110, −118.340 | 2.56 km square (10 × 10 tiles) for the terrain fill; roads from the whole extract |

Each area file gives the import origin, its half-size in metres and the Overpass box (south, west, north, east) with a margin around the import area.

- `data/osm/<area>.json`: the Overpass extract (`out geom`), about 13 MB for Hollywood.
- `data/world/<area>/`: `manifest.json`, `graph.json`, `tiles/*.json` and `preview.svg`, about 12 MB.
- Elevation tiles are cached in `.cache/elevation`.

Overpass is a shared public service and is sometimes at capacity: the script retries with backoff. For heavy use, run a local Overpass instance.

Licences: OSM data is ODbL, and the imported world is a derivative database. See [DATA_SOURCES.md](../DATA_SOURCES.md) for the credits the game must show and what share-alike asks of us.

Edits on top of an area's OSM data (land cover, road shapes and heights, new roads and bridges, terrain) live in `content/worlds/<area>/edits.json`; see [docs/hybrid-maps.md](../docs/hybrid-maps.md).
