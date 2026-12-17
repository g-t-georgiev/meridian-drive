# The overview pyramid: large maps at any zoom

A viewer that shows the whole world at once (the 3D editor, later the game's far scenery) can't load every full-detail tile. The world build therefore also writes an **overview pyramid**: the world at decreasing detail, in a quadtree over the tile grid. A viewer loads only the level that matches its zoom and only the nodes in view, however large the map.

Code: `packages/world-import/src/overview.ts`; tests: `packages/world-import/test/overview.test.ts`.

## Levels

- **Level 0** is the full tiles: 256 m, 4 m heightfield, every road, building and area.
- **Level L ≥ 1:** node `(nx, nz)` covers 2^L × 2^L tiles (`nodeSize(L)` = 256 · 2^L m). Levels go up until their nodes are, at most, the 2 × 2 around the world origin. The quadtree is aligned there, and an area usually straddles it.

Each node holds, over its square:

| Field       | What                                                                                                                                                                                 |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `heights`   | 33 × 33 ground heights (32 cells: 16 m at level 1, 32 m at 2, …), sampled from the full tiles; `null` where there is no tile.                                                        |
| `cover`     | 32 × 32 land-cover classes (`coverClasses` in the index), base64 bytes: areas (overlay land cover wins over OSM), `built` where buildings stand, `ground` otherwise.                 |
| `roads`     | Centrelines simplified to a quarter cell, with their edge ids so a map can select them. Service roads and tracks drop out at level 2, residential streets at 3, tertiary roads at 4. |
| `buildings` | Footprints of at least half a cell squared, simplified, with heights. Smaller ones only show as `built` cover.                                                                       |

Files sit beside the tiles: `overview/index.json` (the levels and their node keys) and `overview/<L>/<nx>_<nz>.json`.

## Choosing what to load

- `levelForScale(metresPerPixel, maxLevel)` picks the coarsest level whose cells are still at most 4 px across. 0 means the full tiles. A perspective view mixes levels instead: `selectLod` in `packages/world-render` refines node by node by screen-space error, and `overviewGlb` turns a node into a far mesh.
- `nodesInView(view, level, available)` lists the nodes overlapping the view rectangle.

A viewer keeps the coarser level drawn while finer nodes load, so zooming never shows holes.

## Hollywood + Mulholland

4 levels, 69 nodes, 1.4 MB, against 6.5 MB of full tiles. The whole map (level 4) is four files totalling 72 KB.
