/**
 * A tile as it will be after the edits, so the viewport shows the edited world with the
 * game's own meshes before a rebuild: removed and cleared buildings and areas drop out,
 * added buildings and painted land cover go in, and edited roads take their new, solved
 * centrelines (cut to this tile the way the importer cuts them).
 */
import { splitByTiles, TILE_SIZE, type RoadNetwork, type TileData } from '@meridian/world-import/browser';
import { tileHeightAt } from '@meridian/world-render';
import type { EditPreview } from './edits.ts';

type P2 = [number, number];
type P3 = [number, number, number];

const bbox = (pts: readonly (readonly number[])[]) => {
  const xs = pts.map((p) => p[0]);
  const zs = pts.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)] as const;
};

export function editTile(
  tile: TileData,
  preview: EditPreview,
  edited: ReadonlySet<string>,
  network: RoadNetwork,
): TileData {
  const [x0, z0] = [tile.tx * TILE_SIZE, tile.tz * TILE_SIZE];
  const [x1, z1] = [x0 + TILE_SIZE, z0 + TILE_SIZE];
  const overlaps = (pts: readonly (readonly number[])[]) => {
    const [a, b, c, d] = bbox(pts);
    return a <= x1 && c >= x0 && b <= z1 && d >= z0;
  };

  const roads = tile.roads.filter((r) => !preview.removedRoads.has(r.edge) && !edited.has(r.edge));
  for (const id of edited) {
    const e = network.edge(id);
    if (!e || !overlaps(e.points.map((p) => [p[0], p[2]]))) continue;
    const pieces = splitByTiles(
      e.points.map((p) => ({ x: p[0], y: p[1], z: p[2] })),
      (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t }),
    );
    for (const piece of pieces)
      if (piece.tx === tile.tx && piece.tz === tile.tz)
        roads.push({ edge: id, points: piece.points.map((p): P3 => [p.x, p.y, p.z]) });
  }

  const buildings = tile.buildings.filter((b) => !preview.hidesBuilding(b.id, b.outline));
  for (const b of preview.buildings) {
    const [cx, cz] = b.outline.reduce(
      ([sx, sz], p) => [sx + p[0] / b.outline.length, sz + p[1] / b.outline.length],
      [0, 0],
    );
    if (Math.floor(cx / TILE_SIZE) !== tile.tx || Math.floor(cz / TILE_SIZE) !== tile.tz) continue;
    const base = tileHeightAt(tile.heights, tile.tx, tile.tz, cx, cz);
    buildings.push({ id: b.id, kind: 'yes', base, height: b.height, outline: b.outline.map((p): P2 => [p[0], p[1]]) });
  }

  const areas = tile.areas.filter((a) => !preview.hidesArea(a.id, a.outline));
  for (const lc of preview.landcover)
    if (overlaps(lc.outline))
      areas.push({ id: lc.id, kind: lc.kind, outline: lc.outline.map((p): P2 => [p[0], p[1]]) });

  return { ...tile, roads, buildings, areas };
}

/** The world rectangle an edit touches (for deciding which tiles to rebuild). */
export function editBounds(points: readonly (readonly number[])[], margin = 30): [number, number, number, number] {
  const [a, b, c, d] = bbox(points);
  return [a - margin, b - margin, c + margin, d + margin];
}
