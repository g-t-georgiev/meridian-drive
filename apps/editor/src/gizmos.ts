/**
 * The editor's 3D markers, as one small glTF rebuilt when they change: the selected and
 * hovered road (a glowing ribbon over it), its spline handles (a marker on the road with a
 * stem down to the ground), clearance clashes (the deck in red and a ghost frame at the
 * height it needs), and land-cover and footprint outlines draped on the ground. Sizes follow
 * the camera distance so markers stay readable at any zoom.
 */
import { writeGlb, type Material } from '@meridian/render';
import { CLEARANCE } from '@meridian/world-import/browser';
import { MeshBuilder, type V3 } from '@meridian/world-render';

type P2 = [number, number];

export interface GizmoState {
  /** Metres per pixel at the gizmos (marker sizes follow it). */
  mpp: number;
  ground: (x: number, z: number) => number;
  selected?: { points: V3[]; halfWidth: number; handles: V3[]; activeHandle?: number };
  hover?: { points: V3[]; halfWidth: number };
  /** The other roads of the selected run. */
  run?: { points: V3[]; halfWidth: number }[];
  clashes: { at: V3; headroom: number; deck?: V3[]; halfWidth: number }[];
  /** Polygons on the ground: land cover (painted and being drawn), footprints. */
  outlines: { points: P2[]; closed: boolean; colour: 'cover' | 'building' | 'draft' }[];
  /** A building to mark (hovered for deletion). */
  building?: { outline: P2[]; base: number; height: number };
  /** Junctions the edits add (splits, junctions on roads): shown until a rebuild makes them real. */
  junctions?: V3[];
  /** The race course being edited: its start and gates, in driving order, on the ground. */
  race?: {
    stops: {
      at: V3;
      heading: number;
      width: number;
      kind: 'start' | 'gate' | 'finish';
      /** A gate's kind (how it looks in the game): an arch, an invisible sector, a pole, cones. */
      gate?: 'checkpoint' | 'sector' | 'bonus' | 'slalom' | 'pair';
      /** A slalom gate's passing side, +1 left, -1 right. */
      side?: number;
      selected: boolean;
    }[];
    /** The roads the course follows, as one path on the ground. */
    route?: P2[];
  };
}

const glow = (name: string, rgb: V3): Material => ({
  name,
  baseColor: [rgb[0] * 0.2, rgb[1] * 0.2, rgb[2] * 0.2, 1],
  metallic: 0,
  roughness: 0.8,
  emissive: rgb,
  clearcoat: 0,
  clearcoatRoughness: 0,
});

const MATERIALS = [
  glow('select', [0.25, 0.55, 1.6]),
  glow('hover', [0.5, 0.75, 1.2]),
  glow('handle', [1.6, 1.6, 1.6]),
  glow('handle_end', [0.15, 0.2, 0.3]),
  glow('clash', [2.2, 0.15, 0.12]),
  glow('ghost', [1.8, 0.7, 0.1]),
  glow('cover', [0.3, 1.4, 0.4]),
  glow('building', [1.4, 1.0, 0.4]),
  glow('draft', [1.6, 1.6, 0.3]),
  glow('active', [1.8, 1.2, 0.2]),
  glow('gate', [0.2, 1.3, 1.5]),
];
/** How far above the road a handle's marker floats, in marker sizes (its stem fills the gap). */
export const MARKER_LIFT = 4;

const M = {
  select: 0,
  hover: 1,
  handle: 2,
  end: 3,
  clash: 4,
  ghost: 5,
  cover: 6,
  building: 7,
  draft: 8,
  active: 9,
  gate: 10,
};

/** Height of a race gate's posts and bar, metres. */
const GATE_HEIGHT = 4;

/** An axis-aligned box. */
function box(m: MeshBuilder, c: V3, hx: number, hy: number, hz: number): void {
  const [x0, x1, y0, y1, z0, z1] = [c[0] - hx, c[0] + hx, c[1] - hy, c[1] + hy, c[2] - hz, c[2] + hz];
  m.quad([x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]); // top
  m.quad([x0, y0, z1], [x0, y0, z0], [x1, y0, z0], [x1, y0, z1]); // bottom
  m.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]); // +z
  m.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]); // -z
  m.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]); // +x
  m.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]); // -x
}

/** Two thin lines along a road's edges (so the road itself stays visible) and a thin centre line. */
function edges(m: MeshBuilder, pts: V3[], half: number, line: number, lift: number): void {
  for (const side of [-1, 1]) ribbon(m, pts, line / 2, lift, side * (half - line / 2));
  ribbon(m, pts, line / 4, lift);
}

/** A flat ribbon along a 3D polyline, `lift` above it, `offset` metres to its left. */
function ribbon(m: MeshBuilder, pts: V3[], half: number, lift: number, offset = 0): void {
  if (pts.length < 2) return;
  const left: V3[] = [];
  const right: V3[] = [];
  for (let k = 0; k < pts.length; k++) {
    const a = pts[Math.max(0, k - 1)];
    const b = pts[Math.min(pts.length - 1, k + 1)];
    const [dx, dz] = [b[0] - a[0], b[2] - a[2]];
    const len = Math.hypot(dx, dz) || 1;
    const [lx, lz] = [dz / len, -dx / len];
    const [px, pz] = [pts[k][0] + lx * offset, pts[k][2] + lz * offset];
    const py = pts[k][1] + lift;
    left.push([px + lx * half, py, pz + lz * half]);
    right.push([px - lx * half, py, pz - lz * half]);
  }
  m.strip(left, right, 1, 10);
}

/** A ground-hugging line through `pts` (x, z), resampled so it follows the terrain. */
function draped(
  m: MeshBuilder,
  pts: P2[],
  closed: boolean,
  half: number,
  ground: GizmoState['ground'],
  lift: number,
): void {
  const ring = closed && pts.length > 2 ? [...pts, pts[0]] : pts;
  const out: V3[] = [];
  for (let i = 0; i < ring.length; i++) {
    if (i > 0) {
      const [a, b] = [ring[i - 1], ring[i]];
      const steps = Math.min(200, Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 4)));
      for (let k = 1; k < steps; k++) {
        const [x, z] = [a[0] + ((b[0] - a[0]) * k) / steps, a[1] + ((b[1] - a[1]) * k) / steps];
        out.push([x, ground(x, z), z]);
      }
    }
    out.push([ring[i][0], ground(ring[i][0], ring[i][1]), ring[i][1]]);
  }
  ribbon(m, out, half, lift);
}

/** The gizmos as a glTF (undefined when there is nothing to show). */
export function gizmoGlb(s: GizmoState): Uint8Array | undefined {
  const meshes = MATERIALS.map(() => new MeshBuilder());
  const px = Math.max(0.05, s.mpp);
  if (s.hover) edges(meshes[M.hover], s.hover.points, s.hover.halfWidth + 2 * px, Math.max(0.2, 2 * px), 0.15 + 2 * px);
  for (const r of s.run ?? [])
    edges(meshes[M.select], r.points, r.halfWidth + 3 * px, Math.max(0.3, 3 * px), 0.2 + 3 * px);
  if (s.selected) {
    const sel = s.selected;
    edges(meshes[M.select], sel.points, sel.halfWidth + 3 * px, Math.max(0.3, 3 * px), 0.2 + 3 * px);
    const size = Math.max(0.4, 7 * px);
    sel.handles.forEach((h, i) => {
      const end = i === 0 || i === sel.handles.length - 1;
      const top: V3 = [h[0], h[1] + size * MARKER_LIFT, h[2]];
      const g = Math.min(h[1], s.ground(h[0], h[2]));
      const mesh = meshes[i === sel.activeHandle ? M.active : end ? M.end : M.handle];
      box(mesh, top, size, size, size);
      // The stem: from the ground (under a deck, too) to the marker.
      const stem = Math.max(0.08, size * 0.3);
      const y0 = g;
      const y1 = top[1] - size;
      if (y1 > y0) box(mesh, [h[0], (y0 + y1) / 2, h[2]], stem, (y1 - y0) / 2, stem);
    });
  }
  for (const c of s.clashes) {
    if (c.deck) ribbon(meshes[M.clash], c.deck, c.halfWidth + 2 * px, 0.3);
    const need = CLEARANCE - c.headroom;
    const y = c.at[1] + need;
    const hw = c.halfWidth + 2;
    const t = Math.max(0.15, 2 * px);
    // The ghost: a frame where the deck needs to be, and a post from the deck up to it.
    for (const [dx, dz, ex, ez] of [
      [0, -hw, hw, t],
      [0, hw, hw, t],
      [-hw, 0, t, hw],
      [hw, 0, t, hw],
    ])
      box(meshes[M.ghost], [c.at[0] + dx, y, c.at[2] + dz], ex, t, ez);
    box(meshes[M.ghost], [c.at[0], c.at[1] + need / 2, c.at[2]], t, Math.max(t, need / 2), t);
  }
  for (const o of s.outlines) {
    const mat = o.colour === 'cover' ? M.cover : o.colour === 'building' ? M.building : M.draft;
    draped(meshes[mat], o.points, o.closed, Math.max(0.25, 2 * px), s.ground, 0.3 + px);
    if (o.colour === 'draft')
      for (const p of o.points)
        box(meshes[M.draft], [p[0], s.ground(p[0], p[1]) + 4 * px, p[1]], 4 * px, 4 * px, 4 * px);
  }
  for (const j of s.junctions ?? []) {
    const size = Math.max(0.5, 6 * px);
    box(meshes[M.active], [j[0], j[1] + size * 2, j[2]], size, size, size);
    box(meshes[M.active], [j[0], j[1] + size / 2, j[2]], size * 0.25, size / 2, size * 0.25);
  }
  if (s.race) {
    const t = Math.max(0.15, 2 * px);
    const stops = s.race.stops;
    // The route, wide and on the ground.
    if (s.race.route && s.race.route.length > 1)
      draped(meshes[M.select], s.race.route, false, t * 3, s.ground, 0.3 + px);
    // The way between stops, on the ground.
    for (let k = 1; k < stops.length; k++) {
      const [a, b] = [stops[k - 1].at, stops[k].at];
      draped(
        meshes[M.gate],
        [
          [a[0], a[2]],
          [b[0], b[2]],
        ],
        false,
        t,
        s.ground,
        0.4 + px,
      );
    }
    for (const st of stops) {
      const mat = st.selected ? M.active : st.kind === 'start' ? M.cover : st.kind === 'finish' ? M.handle : M.gate;
      const [fx, fz] = [Math.sin(st.heading), Math.cos(st.heading)];
      const [lx, lz] = [fz, -fx];
      const half = st.width / 2;
      const [x, y, z] = st.at;
      if (st.kind === 'start') {
        // A car-sized block on the start line.
        box(meshes[mat], [x, y + 0.7, z], 1, 0.7, 1);
      } else if (st.gate === 'slalom') {
        // A pole, and its passing side marked on the ground.
        box(meshes[mat], [x, y + GATE_HEIGHT / 2, z], t * 3, GATE_HEIGHT / 2, t * 3);
        const sd = st.side ?? 1;
        ribbon(
          meshes[mat],
          [
            [x, y, z],
            [x + lx * st.width * sd, y, z + lz * st.width * sd],
          ],
          t,
          0.5,
        );
      } else if (st.gate === 'pair') {
        for (const side of [-1, 1])
          box(meshes[mat], [x + lx * half * side, y + 0.6, z + lz * half * side], t * 3, 0.6, t * 3);
      } else if (st.gate === 'sector') {
        // Invisible in the game: a line on the ground.
        ribbon(
          meshes[mat],
          [
            [x - lx * half, y, z - lz * half],
            [x + lx * half, y, z + lz * half],
          ],
          t,
          0.5,
        );
      } else {
        for (const side of [-1, 1])
          box(
            meshes[mat],
            [x + lx * half * side, y + GATE_HEIGHT / 2, z + lz * half * side],
            t * 2,
            GATE_HEIGHT / 2,
            t * 2,
          );
        ribbon(
          meshes[mat],
          [
            [x - lx * half, y + GATE_HEIGHT, z - lz * half],
            [x + lx * half, y + GATE_HEIGHT, z + lz * half],
          ],
          t * 2,
          0,
        );
      }
      // An arrow on the ground: the way through.
      const len = Math.max(4, Math.min(12, half));
      ribbon(
        meshes[mat],
        [
          [x, y, z],
          [x + fx * len, y, z + fz * len],
        ],
        t * 1.5,
        0.5,
      );
      for (const side of [-1, 1])
        ribbon(
          meshes[mat],
          [
            [x + fx * len, y, z + fz * len],
            [x + fx * (len - 2.5) + lx * 2 * side, y, z + fz * (len - 2.5) + lz * 2 * side],
          ],
          t * 1.5,
          0.5,
        );
    }
  }
  if (s.building) {
    const { outline, base, height } = s.building;
    const lift = base + height + 0.3;
    ribbon(
      meshes[M.clash],
      [...outline, outline[0]].map((p): V3 => [p[0], lift, p[1]]),
      Math.max(0.3, 2 * px),
      0,
    );
  }
  const prims = meshes.flatMap((m, k) => (m.empty ? [] : [m.primitive(k)]));
  if (!prims.length) return undefined;
  return writeGlb({ name: 'gizmos', mesh: { name: 'gizmos', primitives: prims } }, MATERIALS);
}
