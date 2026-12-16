/**
 * Draws the map in a 2D canvas, top-down with north up: ground (land cover shaded by the
 * terrain), areas, buildings and roads from whatever pieces the world store hands over (overview
 * nodes zoomed out, full tiles zoomed in), then the edits on top and the tools' handles.
 *
 * Ground images are built once per piece (a node's 32 x 32 cover raster, a tile's 65 x 65
 * heightfield) and scaled by the canvas, so panning costs only the draw calls.
 */
import {
  COVER_CLASSES,
  COVER_RES,
  decodeCover,
  GRID_RES,
  HEIGHT_RES,
  TILE_SIZE,
  roadWidth,
} from '@meridian/world-import/browser';
import type { EditPreview } from './edits.ts';
import type { MapView } from './view.ts';
import { WorldStore, type MapPiece } from './world-store.ts';

type P2 = [number, number];
type Rgb = [number, number, number];

export const COVER_COLOURS: Record<string, Rgb> = {
  ground: [196, 184, 150],
  built: [176, 168, 160],
  water: [110, 150, 180],
  park: [136, 170, 110],
  grass: [150, 180, 115],
  forest: [95, 130, 85],
  sports: [140, 185, 120],
  parking: [170, 170, 172],
  plaza: [205, 200, 192],
  meadow: [165, 185, 120],
  cropfield: [210, 195, 130],
  cornfield: [175, 180, 90],
  desert: [225, 200, 150],
  mixed: [150, 160, 110],
  urban: [180, 176, 170],
};

const ROAD_STYLE: Record<string, { colour: string; minPx: number }> = {
  motorway: { colour: '#e07b39', minPx: 3 },
  trunk: { colour: '#e0a039', minPx: 3 },
  primary: { colour: '#f2c94c', minPx: 2.5 },
  secondary: { colour: '#f7e08a', minPx: 2 },
  tertiary: { colour: '#ffffff', minPx: 1.6 },
  residential: { colour: '#ffffff', minPx: 1.2 },
  service: { colour: '#f4f1ea', minPx: 0.8 },
  track: { colour: '#b59a6d', minPx: 0.8 },
};

/** Light from the north-west, for hill shading. */
function shade(dhdx: number, dhdz: number): number {
  const [nx, ny, nz] = [-dhdx, 1, -dhdz];
  const len = Math.hypot(nx, ny, nz);
  const [lx, ly, lz] = [-0.5, 0.75, -0.43];
  return Math.min(1.25, Math.max(0.45, (0.55 + 0.6 * (nx * lx + ny * ly + nz * lz)) / len + 0.15));
}

/** The ground image of a piece: land cover (or plain ground) shaded by its heights. */
export function groundImage(piece: MapPiece): ImageData {
  if (piece.kind === 'tile') {
    const t = piece.tile;
    const n = HEIGHT_RES - 1;
    const img = new ImageData(n, n);
    const step = TILE_SIZE / n;
    const h = (i: number, j: number) => t.heights[j * HEIGHT_RES + i];
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) {
        const k = shade((h(i + 1, j) - h(i, j)) / step, (h(i, j + 1) - h(i, j)) / step);
        const c = COVER_COLOURS.ground;
        img.data.set([c[0] * k, c[1] * k, c[2] * k, 255], (j * n + i) * 4);
      }
    return img;
  }
  const node = piece.node;
  const cover = decodeCover(node);
  const img = new ImageData(COVER_RES, COVER_RES);
  const cell = node.size / (GRID_RES - 1);
  const h = (i: number, j: number) => node.heights[Math.min(GRID_RES - 1, j) * GRID_RES + Math.min(GRID_RES - 1, i)];
  for (let j = 0; j < COVER_RES; j++)
    for (let i = 0; i < COVER_RES; i++) {
      // Cover cells line up with height cells (32 of each per node).
      const [a, b, c] = [h(i, j), h(i + 1, j), h(i, j + 1)];
      const k = a === null || b === null || c === null ? 1 : shade((b - a) / cell, (c - a) / cell);
      const colour = COVER_COLOURS[COVER_CLASSES[cover[j * COVER_RES + i]]] ?? COVER_COLOURS.ground;
      const alpha = a === null ? 0 : 255;
      img.data.set([colour[0] * k, colour[1] * k, colour[2] * k, alpha], (j * COVER_RES + i) * 4);
    }
  return img;
}

export interface Overlays {
  preview: EditPreview;
  /** The road being edited: its id, sampled curve and handles. */
  selected?: { road: string; points: readonly P2[]; handles?: readonly P2[] };
  hoverRoad?: string;
  /** A polygon being drawn. */
  drawing?: { points: readonly P2[]; colour: string };
  /** Clearance clash positions (x, z). */
  clashes: readonly P2[];
}

export class MapRenderer {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly images = new WeakMap<object, HTMLCanvasElement>();
  /** Road lines by id, from the last frame (for hit-testing what's drawn). */
  readonly drawnRoads = new Map<string, P2[][]>();

  constructor(canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
  }

  private image(piece: MapPiece): HTMLCanvasElement {
    const key = piece.kind === 'tile' ? piece.tile : piece.node;
    let c = this.images.get(key);
    if (!c) {
      const img = groundImage(piece);
      c = document.createElement('canvas');
      [c.width, c.height] = [img.width, img.height];
      c.getContext('2d')!.putImageData(img, 0, 0);
      this.images.set(key, c);
    }
    return c;
  }

  draw(view: MapView, pieces: MapPiece[], store: WorldStore, o: Overlays): void {
    const { ctx } = this;
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#20242a';
    ctx.fillRect(0, 0, view.width, view.height);
    const line = (pts: readonly (readonly number[])[]) => {
      ctx.beginPath();
      pts.forEach((p, i) => {
        const [sx, sy] = view.toScreen(p[0], p[1]);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      });
    };
    const polygon = (pts: readonly (readonly number[])[]) => {
      line(pts);
      ctx.closePath();
    };

    // Ground, coarse first so finer pieces cover their stand-ins.
    ctx.imageSmoothingEnabled = true;
    for (const p of pieces) {
      const r = WorldStore.rectOf(p);
      const [x0, y0] = view.toScreen(r.minX, r.minZ);
      const [x1, y1] = view.toScreen(r.maxX, r.maxZ);
      ctx.drawImage(this.image(p), x0, y0, x1 - x0 + 0.5, y1 - y0 + 0.5);
    }

    // Areas (full tiles only: nodes carry them in their cover raster).
    const seen = new Set<string>();
    for (const p of pieces) {
      if (p.kind !== 'tile') continue;
      for (const a of p.tile.areas) {
        if (seen.has(a.id) || o.preview.hidesArea(a.id, a.outline)) continue;
        seen.add(a.id);
        const c = COVER_COLOURS[a.kind] ?? COVER_COLOURS.grass;
        ctx.fillStyle = `rgba(${c[0]},${c[1]},${c[2]},0.85)`;
        polygon(a.outline);
        ctx.fill();
      }
    }
    // Painted land cover.
    for (const lc of o.preview.landcover) {
      const c = COVER_COLOURS[lc.kind] ?? COVER_COLOURS.grass;
      ctx.fillStyle = `rgba(${c[0]},${c[1]},${c[2]},0.9)`;
      ctx.strokeStyle = 'rgba(255,255,255,0.6)';
      ctx.lineWidth = 1;
      polygon(lc.outline);
      ctx.fill();
      ctx.stroke();
    }

    // Buildings.
    ctx.fillStyle = '#9a8f86';
    ctx.strokeStyle = '#6d645c';
    ctx.lineWidth = 0.75;
    const drawn = new Set<string>();
    for (const p of pieces) {
      const list = p.kind === 'tile' ? p.tile.buildings : p.node.buildings;
      for (const b of list) {
        if (drawn.has(b.id) || o.preview.hidesBuilding(b.id, b.outline)) continue;
        drawn.add(b.id);
        polygon(b.outline);
        ctx.fill();
        if (view.mpp < 2) ctx.stroke();
      }
    }
    ctx.fillStyle = '#b8a48f';
    for (const b of o.preview.buildings) {
      polygon(b.outline);
      ctx.fill();
      ctx.stroke();
    }

    // Roads: casing, then fill, by class.
    this.drawnRoads.clear();
    const graphEdges = new Map(store.graph.edges.map((e) => [e.id, e]));
    for (const p of pieces) {
      const list =
        p.kind === 'tile'
          ? p.tile.roads.map((r) => ({ edge: r.edge, points: r.points.map((q): P2 => [q[0], q[2]]) }))
          : p.node.roads;
      for (const r of list) {
        if (o.preview.removedRoads.has(r.edge) || o.preview.curves.has(r.edge)) continue;
        const pieces = this.drawnRoads.get(r.edge) ?? [];
        pieces.push(r.points);
        this.drawnRoads.set(r.edge, pieces);
      }
    }
    for (const [id, c] of o.preview.curves) this.drawnRoads.set(id, [c.points]);
    const widthPx = (id: string) => {
      const e = graphEdges.get(id);
      const style = ROAD_STYLE[e?.roadClass ?? 'residential'] ?? ROAD_STYLE.residential;
      return { style, px: Math.max(style.minPx, (e ? roadWidth(e) : 7) / view.mpp) };
    };
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    // Lower roads first, so bridges and flyovers draw over what they cross; each level gets
    // its casing and fill before the next.
    const levelOf = (id: string) => {
      const e = graphEdges.get(id);
      return e ? Math.max(e.layer, e.bridge ? 1 : 0) - (e.tunnel ? 1 : 0) : 0;
    };
    const byLevel = new Map<number, [string, P2[][]][]>();
    for (const entry of this.drawnRoads) {
      const l = levelOf(entry[0]);
      if (!byLevel.has(l)) byLevel.set(l, []);
      byLevel.get(l)!.push(entry);
    }
    for (const [, roads] of [...byLevel].sort((a, b) => a[0] - b[0]))
      for (const pass of [0, 1])
        for (const [id, lines] of roads) {
          const { style, px } = widthPx(id);
          const edited = o.preview.curves.has(id);
          ctx.strokeStyle = pass === 0 ? (edited ? '#3d8bfd' : 'rgba(40,40,40,0.55)') : style.colour;
          ctx.lineWidth = pass === 0 ? px + 2 : px;
          for (const l of lines) {
            line(l);
            ctx.stroke();
          }
        }

    // Hover and selection.
    const highlight = (id: string, colour: string) => {
      const lines = this.drawnRoads.get(id);
      if (!lines) return;
      ctx.strokeStyle = colour;
      ctx.lineWidth = widthPx(id).px + 4;
      ctx.globalAlpha = 0.6;
      for (const l of lines) {
        line(l);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    };
    if (o.hoverRoad && o.hoverRoad !== o.selected?.road) highlight(o.hoverRoad, '#7fb3ff');
    if (o.selected) {
      ctx.strokeStyle = '#3d8bfd';
      ctx.lineWidth = 3;
      line(o.selected.points);
      ctx.stroke();
      for (const [i, h] of (o.selected.handles ?? []).entries()) {
        const [sx, sy] = view.toScreen(h[0], h[1]);
        const end = i === 0 || i === o.selected.handles!.length - 1;
        ctx.beginPath();
        ctx.arc(sx, sy, end ? 4 : 6, 0, Math.PI * 2);
        ctx.fillStyle = end ? '#1d1f23' : '#ffffff';
        ctx.fill();
        ctx.strokeStyle = '#3d8bfd';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }

    // Clearance clashes.
    for (const c of o.clashes) {
      const [sx, sy] = view.toScreen(c[0], c[1]);
      ctx.beginPath();
      ctx.arc(sx, sy, 7, 0, Math.PI * 2);
      ctx.strokeStyle = '#ff4d4f';
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }

    // A polygon being drawn.
    if (o.drawing && o.drawing.points.length) {
      ctx.strokeStyle = o.drawing.colour;
      ctx.fillStyle = o.drawing.colour + '55';
      ctx.lineWidth = 2;
      polygon(o.drawing.points);
      if (o.drawing.points.length > 2) ctx.fill();
      ctx.stroke();
      for (const p of o.drawing.points) {
        const [sx, sy] = view.toScreen(p[0], p[1]);
        ctx.fillStyle = '#fff';
        ctx.fillRect(sx - 3, sy - 3, 6, 6);
      }
    }
  }

  /** The drawn road nearest the world point, within `maxPx` pixels. */
  roadAt(view: MapView, p: P2, maxPx = 8): string | undefined {
    let best: string | undefined;
    let bestD = maxPx * view.mpp;
    for (const [id, lines] of this.drawnRoads)
      for (const l of lines)
        for (let i = 0; i + 1 < l.length; i++) {
          const [a, b] = [l[i], l[i + 1]];
          const [dx, dz] = [b[0] - a[0], b[1] - a[1]];
          const len2 = dx * dx + dz * dz;
          const t = len2 > 0 ? Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / len2)) : 0;
          const d = Math.hypot(a[0] + dx * t - p[0], a[1] + dz * t - p[1]);
          if (d < bestD) [bestD, best] = [d, id];
        }
    return best;
  }
}
