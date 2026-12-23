/**
 * Small helpers for building world geometry on the client: a growable triangle mesh that
 * becomes a glTF primitive (and optionally a physics collider), and exact height queries
 * on a tile's heightfield.
 */
import type { WriterPrimitive } from '@meridian/render';
import { HEIGHT_RES, TILE_SIZE } from '@meridian/world-import/browser';

export type V3 = [number, number, number];

export class MeshBuilder {
  readonly positions: number[] = [];
  readonly normals: number[] = [];
  readonly uvs: number[] = [];
  readonly indices: number[] = [];

  get vertexCount(): number {
    return this.positions.length / 3;
  }

  get empty(): boolean {
    return this.indices.length === 0;
  }

  vertex(p: V3, n: V3, u: number, v: number): number {
    this.positions.push(p[0], p[1], p[2]);
    this.normals.push(n[0], n[1], n[2]);
    this.uvs.push(u, v);
    return this.vertexCount - 1;
  }

  /** A flat-shaded quad a-b-c-d (counter-clockwise seen from its front). */
  quad(a: V3, b: V3, c: V3, d: V3, uv: [number, number, number, number] = [0, 0, 1, 1]): void {
    const n = faceNormal(a, b, c);
    const [u0, v0, u1, v1] = uv;
    const i = this.vertex(a, n, u0, v0);
    this.vertex(b, n, u1, v0);
    this.vertex(c, n, u1, v1);
    this.vertex(d, n, u0, v1);
    this.indices.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }

  triangle(a: number, b: number, c: number): void {
    this.indices.push(a, b, c);
  }

  /**
   * An upward-facing strip between two rails (left and right edges, same length), with
   * U across (0 at the left) and V along (metres / `vScale`, from `along` metres on).
   */
  strip(left: V3[], right: V3[], uAcross: number, vScale: number, along = 0): void {
    const base = this.vertexCount;
    for (let k = 0; k < left.length; k++) {
      if (k > 0) along += Math.hypot(left[k][0] - left[k - 1][0], left[k][2] - left[k - 1][2]);
      const n = stripNormal(left, right, k);
      this.vertex(left[k], n, 0, along / vScale);
      this.vertex(right[k], n, uAcross, along / vScale);
    }
    for (let k = 0; k + 1 < left.length; k++) {
      const [l0, r0, l1, r1] = [base + 2 * k, base + 2 * k + 1, base + 2 * k + 2, base + 2 * k + 3];
      // Counter-clockwise seen from above, with the left rail on the path's left.
      this.indices.push(l0, r0, l1, r0, r1, l1);
    }
  }

  /**
   * Adds the part of another mesh that lies within tile (tx, tz), cut along the tile's border.
   * `height` gives the height of each point the cut makes, from the one on the triangle there: a
   * height that depends on (x, z) alone makes the next tile's part meet this one exactly.
   */
  addWithin(
    mesh: MeshBuilder,
    tx: number,
    tz: number,
    height: (x: number, y: number, z: number) => number = (_x, y) => y,
  ): void {
    /** Position, normal and UV of a vertex. */
    type Vertex = number[];
    const [x0, z0] = [tx * TILE_SIZE, tz * TILE_SIZE];
    /** How far a vertex is within each side of the tile. */
    const sides: ((v: Vertex) => number)[] = [
      (v) => v[0] - x0,
      (v) => x0 + TILE_SIZE - v[0],
      (v) => v[2] - z0,
      (v) => z0 + TILE_SIZE - v[2],
    ];
    const read = (i: number): Vertex => [
      ...mesh.positions.slice(3 * i, 3 * i + 3),
      ...mesh.normals.slice(3 * i, 3 * i + 3),
      ...mesh.uvs.slice(2 * i, 2 * i + 2),
    ];
    const add = (v: Vertex) => this.vertex([v[0], v[1], v[2]], [v[3], v[4], v[5]], v[6], v[7]);
    /** The vertices taken over whole, by their index in `mesh`. */
    const taken = new Map<number, number>();
    const take = (i: number, v: Vertex): number => {
      let at = taken.get(i);
      if (at === undefined) taken.set(i, (at = add(v)));
      return at;
    };
    for (let k = 0; k < mesh.indices.length; k += 3) {
      const corners = [0, 1, 2].map((c) => mesh.indices[k + c]);
      const whole = corners.map(read);
      if (sides.some((inside) => whole.every((v) => inside(v) <= 0))) continue;
      if (whole.every((v) => sides.every((inside) => inside(v) >= 0))) {
        const [a, b, c] = corners.map((i, n) => take(i, whole[n]));
        this.triangle(a, b, c);
        continue;
      }
      let polygon = whole;
      for (const inside of sides)
        polygon = polygon.flatMap((v, i) => {
          const next = polygon[(i + 1) % polygon.length];
          const [d, e] = [inside(v), inside(next)];
          const kept = d >= 0 ? [v] : [];
          if (d < 0 === e < 0 || d === 0 || e === 0) return kept;
          // Always in the same order along the side, so that both tiles get the same point.
          const [p, q, t] =
            v[0] < next[0] || (v[0] === next[0] && v[2] < next[2]) ? [v, next, d / (d - e)] : [next, v, e / (e - d)];
          const cut = p.map((x, n) => x + (q[n] - x) * t);
          cut[1] = height(cut[0], cut[1], cut[2]);
          return [...kept, cut];
        });
      if (polygon.length < 3) continue;
      const at = polygon.map(add);
      for (let i = 1; i + 1 < at.length; i++) this.triangle(at[0], at[i], at[i + 1]);
    }
  }

  primitive(material: number, offset: V3 = [0, 0, 0]): WriterPrimitive {
    const positions = new Float32Array(this.positions.length);
    for (let i = 0; i < positions.length; i += 3) {
      positions[i] = this.positions[i] - offset[0];
      positions[i + 1] = this.positions[i + 1] - offset[1];
      positions[i + 2] = this.positions[i + 2] - offset[2];
    }
    return {
      positions,
      normals: new Float32Array(this.normals),
      uvs: new Float32Array(this.uvs),
      indices: new Uint32Array(this.indices),
      material,
    };
  }

  /** World-space vertices and indices for a physics collider. */
  collider(): { vertices: Float32Array; indices: Uint32Array } {
    return { vertices: new Float32Array(this.positions), indices: new Uint32Array(this.indices) };
  }
}

export function faceNormal(a: V3, b: V3, c: V3): V3 {
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const n: V3 = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const len = Math.hypot(...n) || 1;
  return [n[0] / len, n[1] / len, n[2] / len];
}

function stripNormal(left: V3[], right: V3[], k: number): V3 {
  const a = Math.max(0, k - 1);
  const b = Math.min(left.length - 1, k + 1);
  const along: V3 = [left[b][0] - left[a][0], left[b][1] - left[a][1], left[b][2] - left[a][2]];
  const across: V3 = [right[k][0] - left[k][0], right[k][1] - left[k][1], right[k][2] - left[k][2]];
  // across x along points up when the right rail is on the path's right.
  const n: V3 = [
    across[1] * along[2] - across[2] * along[1],
    across[2] * along[0] - across[0] * along[2],
    across[0] * along[1] - across[1] * along[0],
  ];
  const len = Math.hypot(...n);
  return len > 0 && n[1] > 0 ? [n[0] / len, n[1] / len, n[2] / len] : [0, 1, 0];
}

/**
 * Height of a tile's full-resolution heightfield at world (x, z), on the same triangles the
 * physics uses (cells split from x+1 to z+1). Points outside the tile are clamped to it.
 */
export function tileHeightAt(heights: ArrayLike<number>, tx: number, tz: number, x: number, z: number): number {
  const step = TILE_SIZE / (HEIGHT_RES - 1);
  const fx = Math.min(HEIGHT_RES - 1 - 1e-6, Math.max(0, (x - tx * TILE_SIZE) / step));
  const fz = Math.min(HEIGHT_RES - 1 - 1e-6, Math.max(0, (z - tz * TILE_SIZE) / step));
  const [i, j] = [Math.floor(fx), Math.floor(fz)];
  const [u, v] = [fx - i, fz - j];
  const h = (di: number, dj: number) => heights[(j + dj) * HEIGHT_RES + i + di];
  // Triangle (a, c, b) when u + v <= 1, else (b, c, d); a = (0,0), b = (1,0), c = (0,1), d = (1,1).
  if (u + v <= 1) return h(0, 0) + (h(1, 0) - h(0, 0)) * u + (h(0, 1) - h(0, 0)) * v;
  return h(1, 1) + (h(0, 1) - h(1, 1)) * (1 - u) + (h(1, 0) - h(1, 1)) * (1 - v);
}
