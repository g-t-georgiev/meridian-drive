/**
 * The hero car, a fictional front-engined grand tourer (no real make or model), generated
 * as glTF in three levels of detail. Every level has the same node tree, so one set of
 * node matrices poses any of them and the game can switch level per frame:
 *
 *   chassis                         root, at the car's origin (centre of mass)
 *   ├── body                        lofted shell, glasshouse, trim, mirrors
 *   ├── light_head_L/R, light_tail_L/R
 *   └── wheel_FL/FR/RL/RR           at the hub centres (the pivots the game turns)
 *
 * Frame: Y up, +Z forward, +X left (the vehicle crate's). The hub positions and radii come
 * from the car spec (crates/vehicle/cars/hero-gt.json), so the model always sits on the
 * physics wheels.
 *
 * LOD0 is for the player's car up close; LOD1 from about 25 m; LOD2 (a few hundred
 * triangles) from about 80 m. `heroCarLod` picks one from the distance.
 */
import { writeGlb, type WriterNode, type WriterPrimitive } from './glb-writer.ts';
import type { Material } from './gltf.ts';
import { treadNormalMapPng } from './procedural-textures.ts';
import { box, wheel } from './shapes.ts';

/** What the model needs from the car spec. */
export interface HeroCarSpec {
  wheels: { name: string; position: [number, number, number]; radius: number }[];
  /** Body colour, linear RGB. */
  paint?: [number, number, number];
}

export type HeroLod = 0 | 1 | 2;

/** Detail per level: stations along the body, points around a section, wheel segments, spokes. */
const DETAIL = [
  { stations: 56, around: 36, wheel: 40, spokes: 10, extras: true },
  { stations: 28, around: 18, wheel: 20, spokes: 5, extras: true },
  { stations: 12, around: 8, wheel: 10, spokes: 0, extras: false },
] as const;

/** Distances (m) beyond which LOD1 and LOD2 are drawn. */
export const HERO_LOD_DISTANCES = [25, 80] as const;

export function heroCarLod(distance: number): HeroLod {
  return distance < HERO_LOD_DISTANCES[0] ? 0 : distance < HERO_LOD_DISTANCES[1] ? 1 : 2;
}

const M = { paint: 0, glass: 1, tyre: 2, rim: 3, head: 4, tail: 5, trim: 6, rimDark: 7, chrome: 8 };

const mat = (name: string, rgb: number[], o: Partial<Material> = {}): Material => ({
  name,
  baseColor: [rgb[0], rgb[1], rgb[2], 1],
  metallic: 0,
  roughness: 0.5,
  emissive: [0, 0, 0],
  clearcoat: 0,
  clearcoatRoughness: 0,
  ...o,
});

function materials(paint: [number, number, number]): Material[] {
  return [
    mat('paint', paint, { metallic: 0.55, roughness: 0.32, clearcoat: 1, clearcoatRoughness: 0.03 }),
    mat('glass', [0.015, 0.02, 0.025], { roughness: 0.04 }),
    mat('tyre', [0.03, 0.03, 0.03], { roughness: 0.85, normalTexture: { index: 0 }, normalScale: 1 }),
    mat('rim', [0.72, 0.73, 0.76], { metallic: 1, roughness: 0.22 }),
    mat('light_head', [1, 1, 1], { roughness: 0.1, emissive: [4, 4, 3.6] }),
    mat('light_tail', [0.5, 0, 0], { roughness: 0.2, emissive: [2.5, 0.05, 0.02] }),
    mat('trim', [0.035, 0.035, 0.04], { roughness: 0.55 }),
    mat('rim_dark', [0.06, 0.06, 0.065], { metallic: 0.8, roughness: 0.45 }),
    mat('chrome', [0.9, 0.9, 0.92], { metallic: 1, roughness: 0.08 }),
  ];
}

type V3 = [number, number, number];

/** Piecewise-linear lookup in [z, value] pairs (z ascending). */
function curve(points: readonly (readonly [number, number])[], z: number): number {
  if (z <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    const [z1, v1] = points[i];
    if (z <= z1) {
      const [z0, v0] = points[i - 1];
      const t = (z - z0) / (z1 - z0);
      // Smoothstep between keys, so the surface has no creases.
      const s = t * t * (3 - 2 * t);
      return v0 + (v1 - v0) * s;
    }
  }
  return points[points.length - 1][1];
}

// The shell's profile (metres; z from tail to nose).
const LENGTH: [number, number] = [-2.3, 2.32];
const BOTTOM = [
  [-2.3, -0.24],
  [-2.0, -0.36],
  [-1.6, -0.41],
  [1.7, -0.41],
  [2.1, -0.34],
  [2.32, -0.22],
] as const;
const BELT = [
  [-2.3, 0.2],
  [-2.05, 0.3],
  [-1.3, 0.32],
  [0.75, 0.27],
  [1.7, 0.17],
  [2.2, 0.08],
  [2.32, 0.02],
] as const;
const HALF_WIDTH = [
  [-2.3, 0.72],
  [-2.1, 0.86],
  [-1.5, 0.93],
  [1.6, 0.93],
  [2.1, 0.86],
  [2.32, 0.7],
] as const;
// The glasshouse: from the windscreen base forward to the fastback's end.
const ROOF = [
  [-1.75, 0.3],
  [-1.1, 0.56],
  [-0.45, 0.72],
  [0.05, 0.74],
  [0.4, 0.66],
  [0.95, 0.27],
] as const;
const GLASS: [number, number] = [-1.75, 0.95];

/** Rounds the shell's ends: a section's scale near the nose and tail. */
function endScale(z: number): number {
  const [a, b] = LENGTH;
  const r = 0.16;
  const d = Math.min(z - a, b - z);
  return d >= r ? 1 : Math.sqrt(Math.max(0, 1 - ((r - d) / r) ** 2));
}

/** Lifts the shell's lower sides into round wheel arches. */
function arch(x: number, y: number, z: number, wheels: HeroCarSpec['wheels']): number {
  for (const w of wheels) {
    const r = w.radius + 0.07;
    const dz = z - w.position[2];
    if (Math.abs(dz) >= r || Math.abs(x) < Math.abs(w.position[0]) - 0.2) continue;
    const top = w.position[1] + Math.sqrt(r * r - dz * dz);
    if (y < top) y = top;
  }
  return y;
}

/** A closed grid of points (stations × around) as a smooth-shaded mesh, split by material. */
function loft(
  grid: V3[][],
  pick: (centre: V3, normal: V3) => number,
  materialsUsed: number[],
  close: boolean,
): WriterPrimitive[] {
  const ni = grid.length;
  const nj = grid[0].length;
  const pos = new Float32Array(ni * nj * 3);
  const nrm = new Float32Array(ni * nj * 3);
  const uv = new Float32Array(ni * nj * 2);
  grid.forEach((row, i) =>
    row.forEach((p, j) => {
      pos.set(p, (i * nj + j) * 3);
      uv.set([i / (ni - 1), j / nj], (i * nj + j) * 2);
    }),
  );
  const tris: { a: number; b: number; c: number; m: number }[] = [];
  const at = (i: number, j: number) => i * nj + (j % nj);
  const sub = (a: number, b: number): V3 => [
    pos[a * 3] - pos[b * 3],
    pos[a * 3 + 1] - pos[b * 3 + 1],
    pos[a * 3 + 2] - pos[b * 3 + 2],
  ];
  const cross = (u: V3, v: V3): V3 => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const jEnd = close ? nj : nj - 1;
  for (let i = 0; i < ni - 1; i++)
    for (let j = 0; j < jEnd; j++) {
      const [a, b, c, d] = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)];
      const n = cross(sub(b, d), sub(c, a));
      const len = Math.hypot(...n) || 1;
      const centre: V3 = [0, 1, 2].map((k) => (pos[a * 3 + k] + pos[c * 3 + k]) / 2) as V3;
      const m = pick(centre, [n[0] / len, n[1] / len, n[2] / len]);
      for (const [x, y, z] of [
        [a, b, c],
        [a, c, d],
      ]) {
        const fn = cross(sub(y, x), sub(z, x));
        for (const v of [x, y, z]) for (let k = 0; k < 3; k++) nrm[v * 3 + k] += fn[k];
        tris.push({ a: x, b: y, c: z, m });
      }
    }
  for (let v = 0; v < ni * nj; v++) {
    const l = Math.hypot(nrm[v * 3], nrm[v * 3 + 1], nrm[v * 3 + 2]) || 1;
    for (let k = 0; k < 3; k++) nrm[v * 3 + k] /= l;
  }
  return materialsUsed.flatMap((m) => {
    const idx = tris.filter((t) => t.m === m).flatMap((t) => [t.a, t.b, t.c]);
    if (!idx.length) return [];
    return [{ positions: pos, normals: nrm, uvs: uv, indices: new Uint32Array(idx), material: m }];
  });
}

/** The outer shell: superelliptic sections, rounded ends, wheel arches cut into the sides. */
function shell(spec: HeroCarSpec, stations: number, around: number): WriterPrimitive[] {
  const grid: V3[][] = [];
  for (let i = 0; i < stations; i++) {
    // Denser near the ends, where the shape turns fastest.
    const u = i / (stations - 1);
    const t = 0.5 - 0.5 * Math.cos(Math.PI * u);
    const z = LENGTH[0] + (LENGTH[1] - LENGTH[0]) * t;
    const s = endScale(z);
    const yb = curve(BOTTOM, z);
    const yt = curve(BELT, z);
    const yc = (yb + yt) / 2;
    const h = ((yt - yb) / 2) * Math.max(s, 0.02);
    const w = curve(HALF_WIDTH, z) * Math.max(s, 0.02);
    const row: V3[] = [];
    for (let j = 0; j < around; j++) {
      // Around from the top centre, over the left side, under and up the right.
      const a = (j / around) * Math.PI * 2;
      const [c, sn] = [Math.sin(a), Math.cos(a)];
      const x = w * Math.sign(c) * Math.abs(c) ** 0.45;
      let y = yc + h * Math.sign(sn) * Math.abs(sn) ** 0.6;
      if (s > 0.5) y = arch(x, y, z, spec.wheels);
      row.push([x, y, z]);
    }
    grid.push(row);
  }
  return loft(grid, (p, n) => (n[1] < -0.6 || p[1] < -0.3 ? M.trim : M.paint), [M.paint, M.trim], true);
}

/** The glasshouse: a tapered dome from the belt line up to the roof; the roof panel is paint. */
function glasshouse(stations: number, around: number): WriterPrimitive[] {
  const grid: V3[][] = [];
  const half = Math.max(3, Math.floor(around / 2));
  for (let i = 0; i < stations; i++) {
    const t = i / (stations - 1);
    const z = GLASS[0] + (GLASS[1] - GLASS[0]) * t;
    const base = curve(BELT, z) - 0.04;
    const top = Math.max(base + 0.005, curve(ROOF, z));
    const wb = curve(HALF_WIDTH, z) - 0.1;
    const wt = wb * 0.72;
    const row: V3[] = [];
    for (let j = 0; j <= half; j++) {
      // From the right belt over the roof to the left belt (outward-facing winding).
      const a = (j / half) * Math.PI;
      const c = -Math.cos(a);
      const sn = Math.sin(a);
      const k = Math.abs(sn) ** 0.5;
      row.push([Math.sign(c) * Math.abs(c) ** 0.6 * (wb + (wt - wb) * k), base + (top - base) * sn ** 0.5, z]);
    }
    grid.push(row);
  }
  const roofZ = [ROOF[2][0] - 0.1, ROOF[3][0] + 0.12];
  return loft(
    grid,
    (p, n) => (n[1] > 0.93 && p[2] > roofZ[0] && p[2] < roofZ[1] ? M.paint : M.glass),
    [M.glass, M.paint],
    false,
  );
}

/** Spokes, hub and lip on a wheel's outer face. */
function spokes(radius: number, width: number, outward: 1 | -1, count: number, material: number): WriterPrimitive {
  const p: number[] = [];
  const n: number[] = [];
  const idx: number[] = [];
  const x = outward * (width / 2 - 0.004);
  const quad = (pts: [number, number][]) => {
    const base = p.length / 3;
    for (const [y, z] of pts) {
      p.push(x, y, z);
      n.push(outward, 0, 0);
    }
    // Wind counter-clockwise seen from outside (+X for a left wheel).
    idx.push(
      ...(outward > 0
        ? [base, base + 1, base + 2, base, base + 2, base + 3]
        : [base, base + 2, base + 1, base, base + 3, base + 2]),
    );
  };
  const rOut = radius * 0.66;
  for (let s = 0; s < count; s++) {
    const a = (s / count) * Math.PI * 2;
    const [cy, cz] = [Math.cos(a), Math.sin(a)];
    const [py, pz] = [-cz, cy];
    const w0 = 0.028;
    const w1 = 0.016;
    const r0 = 0.06;
    quad([
      [cy * r0 - py * w0, cz * r0 - pz * w0],
      [cy * rOut - py * w1, cz * rOut - pz * w1],
      [cy * rOut + py * w1, cz * rOut + pz * w1],
      [cy * r0 + py * w0, cz * r0 + pz * w0],
    ]);
  }
  // Lip and hub as rings of quads.
  const ring = (r0: number, r1: number, seg: number) => {
    for (let k = 0; k < seg; k++) {
      const [a0, a1] = [(k / seg) * Math.PI * 2, ((k + 1) / seg) * Math.PI * 2];
      quad([
        [Math.cos(a0) * r0, Math.sin(a0) * r0],
        [Math.cos(a0) * r1, Math.sin(a0) * r1],
        [Math.cos(a1) * r1, Math.sin(a1) * r1],
        [Math.cos(a1) * r0, Math.sin(a1) * r0],
      ]);
    }
  };
  ring(rOut - 0.012, radius * 0.69, 32);
  ring(0, 0.065, 12);
  return {
    positions: new Float32Array(p),
    normals: new Float32Array(n),
    uvs: new Float32Array((p.length / 3) * 2),
    indices: new Uint16Array(idx),
    material,
  };
}

/** The hero car at one level of detail, as a .glb. */
export function heroCarGlb(spec: HeroCarSpec, lod: HeroLod = 0): Uint8Array {
  const d = DETAIL[lod];
  const parts: WriterPrimitive[] = [
    ...shell(spec, d.stations, d.around),
    ...glasshouse(Math.ceil(d.stations / 2), d.around),
  ];
  if (d.extras) {
    parts.push(
      box(0, -0.12, 2.25, 0.38, 0.06, 0.03, M.trim), // grille
      box(0, -0.27, -2.15, 0.55, 0.04, 0.1, M.trim), // diffuser
      box(0, 0.3, -2.1, 0.62, 0.012, 0.08, M.trim), // ducktail lip
      box(0.28, -0.24, -2.24, 0.05, 0.03, 0.03, M.chrome), // exhausts
      box(-0.28, -0.24, -2.24, 0.05, 0.03, 0.03, M.chrome),
    );
    for (const s of [1, -1]) {
      parts.push(
        box(s * 0.93, 0.36, 0.72, 0.07, 0.04, 0.06, M.paint), // mirror
        box(s * 0.88, 0.36, 0.72, 0.02, 0.012, 0.02, M.trim), // mirror stalk
        box(s * 0.9, -0.37, 0, 0.03, 0.03, 0.85, M.trim), // sill
      );
    }
  }
  const body: WriterNode = { name: 'body', mesh: { name: 'body', primitives: parts } };
  const light = (
    name: string,
    x: number,
    y: number,
    z: number,
    hx: number,
    hy: number,
    material: number,
  ): WriterNode => ({
    name,
    mesh: { name, primitives: [box(x, y, z, hx, hy, 0.025, material)] },
  });
  const lights = [
    light('light_head_L', 0.43, -0.02, 2.25, 0.14, 0.035, M.head),
    light('light_head_R', -0.43, -0.02, 2.25, 0.14, 0.035, M.head),
    light('light_tail_L', 0.42, 0.13, -2.25, 0.15, 0.03, M.tail),
    light('light_tail_R', -0.42, 0.13, -2.25, 0.15, 0.03, M.tail),
  ];
  const wheels: WriterNode[] = spec.wheels.map((w) => {
    const outward = w.position[0] > 0 ? 1 : -1;
    const width = 0.255;
    const prims = wheel(w.radius, width, M.tyre, d.spokes ? M.rimDark : M.rim, outward, d.wheel);
    if (d.spokes) prims.push(spokes(w.radius, width, outward, d.spokes, M.rim));
    return { name: w.name, translation: w.position, mesh: { name: w.name, primitives: prims } };
  });
  return writeGlb(
    { name: 'chassis', children: [body, ...lights, ...wheels] },
    materials(spec.paint ?? [0.04, 0.16, 0.42]),
    [{ image: treadNormalMapPng(), mimeType: 'image/png' }],
    { copyright: GENERATED_CREDIT },
  );
}

/** The credit generated cars carry: this repository's own work. */
export const GENERATED_CREDIT = 'Meridian Drive (generated in code), MIT';
