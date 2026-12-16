/**
 * Which pieces of the world to draw from a viewpoint: a quadtree walk over the overview
 * pyramid down to the full tiles, refining a node while its cells would look bigger than
 * `pixelError` pixels on screen (screen-space error), and never leaving a hole: until all of
 * a node's finer pieces have loaded, the node itself (or the nearest loaded coarser one) is
 * drawn in their place. The editor uses it for the whole view; the game can use it for its
 * far scenery.
 */
import { cellSize, nodeSize, TILE_SIZE } from '@meridian/world-import/browser';

export interface LodPiece {
  /** 0 = a full tile, ≥ 1 = an overview node. */
  level: number;
  x: number;
  z: number;
  key: string;
}

export interface LodView {
  /** Eye position, world metres. */
  eye: [number, number, number];
  /** Vertical field of view, radians, and the viewport's height in pixels. */
  fovY: number;
  viewportHeight: number;
  /** Refine while a cell is bigger than this on screen. Default 8 px. */
  pixelError?: number;
  /** Ground height to measure the eye's distance from, where nothing better is known. */
  groundY?: number;
  /** Whether a piece can be on screen (frustum culling); pieces off screen are skipped. */
  visible?: (p: LodPiece) => boolean;
}

export interface LodSource {
  /** Highest overview level (0: only full tiles). */
  maxLevel: number;
  /** Whether the piece exists in the world. */
  has(level: number, key: string): boolean;
  /** Whether it is loaded and can be drawn now. */
  loaded(level: number, key: string): boolean;
}

export interface LodSelection {
  /** Pieces to draw, coarse first. */
  draw: LodPiece[];
  /** Pieces wanted and not loaded yet, nearest-first is up to the caller. */
  want: LodPiece[];
}

const piece = (level: number, x: number, z: number): LodPiece => ({ level, x, z, key: `${x}_${z}` });

/** Side of a piece, metres. */
export const pieceSize = (level: number): number => (level === 0 ? TILE_SIZE : nodeSize(level));

/** Distance from the eye to a piece's square (at `groundY`), metres. */
export function pieceDistance(p: LodPiece, eye: [number, number, number], groundY = 0): number {
  const s = pieceSize(p.level);
  const [x0, z0] = [p.x * s, p.z * s];
  const dx = Math.max(x0 - eye[0], 0, eye[0] - (x0 + s));
  const dz = Math.max(z0 - eye[2], 0, eye[2] - (z0 + s));
  return Math.hypot(dx, eye[1] - groundY, dz);
}

/** How many pixels a cell of `level` spans at `distance`. */
export function projectedCell(level: number, distance: number, view: Pick<LodView, 'fovY' | 'viewportHeight'>): number {
  return (cellSize(level) * view.viewportHeight) / (2 * Math.max(1e-3, distance) * Math.tan(view.fovY / 2));
}

/** The four pieces one level finer covering `p`. */
export function children(p: LodPiece): LodPiece[] {
  const l = p.level - 1;
  return [
    piece(l, 2 * p.x, 2 * p.z),
    piece(l, 2 * p.x + 1, 2 * p.z),
    piece(l, 2 * p.x, 2 * p.z + 1),
    piece(l, 2 * p.x + 1, 2 * p.z + 1),
  ];
}

/**
 * Selects what to draw. `roots` are the top level's pieces (all of `maxLevel`'s nodes, or
 * every tile when there's no pyramid).
 */
export function selectLod(roots: LodPiece[], source: LodSource, view: LodView): LodSelection {
  const draw: LodPiece[] = [];
  const want: LodPiece[] = [];
  const threshold = view.pixelError ?? 8;

  /** Pieces that cover `p`, or undefined when nothing loaded can (the caller covers it). */
  const visit = (p: LodPiece): LodPiece[] | undefined => {
    if (view.visible && !view.visible(p)) return [];
    const loaded = source.loaded(p.level, p.key);
    // Coarse first: a piece is fetched before its children, so something always stands in.
    if (!loaded) {
      want.push(p);
      return undefined;
    }
    const fine = p.level === 0 || projectedCell(p.level, pieceDistance(p, view.eye, view.groundY), view) <= threshold;
    if (fine) return [p];
    const parts: LodPiece[] = [];
    let covered = true;
    for (const c of children(p)) {
      if (!source.has(c.level, c.key)) continue;
      const got = visit(c);
      if (got) parts.push(...got);
      else covered = false;
    }
    if (covered) return parts;
    // A child is still loading: draw this piece in their place.
    return [p];
  };

  for (const r of roots) {
    if (!source.has(r.level, r.key)) continue;
    const got = visit(r);
    if (got) draw.push(...got);
  }
  draw.sort((a, b) => b.level - a.level);
  return { draw, want };
}
