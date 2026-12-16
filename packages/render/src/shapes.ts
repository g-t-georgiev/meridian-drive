/**
 * Simple generated meshes with UVs: boxes, wheels, ground. Flat-shaded where edges should
 * look sharp.
 */
import type { WriterPrimitive } from './glb-writer.ts';

export function box(
  cx: number,
  cy: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number,
  material: number,
): WriterPrimitive {
  const p: number[] = [];
  const n: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const faces: [number[], number[], number[]][] = [
    [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ],
    [
      [-1, 0, 0],
      [0, 1, 0],
      [0, 0, -1],
    ],
    [
      [0, 1, 0],
      [0, 0, 1],
      [1, 0, 0],
    ],
    [
      [0, -1, 0],
      [0, 0, -1],
      [1, 0, 0],
    ],
    [
      [0, 0, 1],
      [1, 0, 0],
      [0, 1, 0],
    ],
    [
      [0, 0, -1],
      [-1, 0, 0],
      [0, 1, 0],
    ],
  ];
  const h = [hx, hy, hz];
  for (const [normal, u, v] of faces) {
    const base = p.length / 3;
    for (const [su, sv] of [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ]) {
      const pt = [0, 1, 2].map((k) => (normal[k] + u[k] * su + v[k] * sv) * h[k]);
      p.push(cx + pt[0], cy + pt[1], cz + pt[2]);
      n.push(...normal);
      uv.push((su + 1) / 2, (1 - sv) / 2);
    }
    // Wind counter-clockwise seen from outside.
    const cr = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const ccw = cr[0] * normal[0] + cr[1] * normal[1] + cr[2] * normal[2] > 0;
    idx.push(
      ...(ccw
        ? [base, base + 1, base + 2, base, base + 2, base + 3]
        : [base, base + 2, base + 1, base, base + 3, base + 2]),
    );
  }
  return {
    positions: new Float32Array(p),
    normals: new Float32Array(n),
    uvs: new Float32Array(uv),
    indices: new Uint16Array(idx),
    material,
  };
}

/**
 * A wheel centred on its hub, axle along X: tread and sidewalls in `tyre`, the outer face
 * (rim) in `rim`. `outward` is +1 for a left wheel (+X is left) and -1 for a right wheel.
 */
export function wheel(
  radius: number,
  width: number,
  tyre: number,
  rim: number,
  outward: 1 | -1,
  segments = 32,
): WriterPrimitive[] {
  const tp: number[] = [],
    tn: number[] = [],
    tu: number[] = [],
    ti: number[] = [];
  const hw = width / 2;
  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    const y = Math.cos(a),
      z = Math.sin(a);
    tp.push(-hw, y * radius, z * radius, hw, y * radius, z * radius);
    tn.push(0, y, z, 0, y, z);
    // U runs around the tread (8 repeats of the tread texture), V across it.
    tu.push((i / segments) * 8, 0, (i / segments) * 8, 1);
  }
  for (let i = 0; i < segments; i++) {
    const a = i * 2,
      b = a + 1,
      c = a + 2,
      d = a + 3;
    ti.push(a, c, b, b, c, d);
  }
  const rp: number[] = [],
    rn: number[] = [],
    ru: number[] = [],
    ri: number[] = [];
  // Rim face: planar UVs over the disc, (0..1) at the tyre's radius. Tyre sidewalls sit on
  // the tread texture's flat shoulder (v = 0) so the tread pattern stays on the tread.
  const discUv = (y: number, z: number) => [0.5 + z / (2 * radius), 0.5 - y / (2 * radius)];
  const sidewallUv = () => [0, 0];
  const cap = (
    side: 1 | -1,
    r: number,
    positions: number[],
    normals: number[],
    uvs: number[],
    indices: number[],
    uvAt: (y: number, z: number) => number[],
  ) => {
    const base = positions.length / 3;
    positions.push(side * hw, 0, 0);
    normals.push(side, 0, 0);
    uvs.push(...uvAt(0, 0));
    for (let i = 0; i <= segments; i++) {
      const a = (i / segments) * Math.PI * 2;
      positions.push(side * hw, Math.cos(a) * r, Math.sin(a) * r);
      normals.push(side, 0, 0);
      uvs.push(...uvAt(Math.cos(a) * r, Math.sin(a) * r));
    }
    for (let i = 0; i < segments; i++)
      indices.push(...(side > 0 ? [base, base + 1 + i, base + 2 + i] : [base, base + 2 + i, base + 1 + i]));
  };
  cap(-outward as 1 | -1, radius, tp, tn, tu, ti, sidewallUv);
  cap(outward, radius * 0.68, rp, rn, ru, ri, discUv);
  // Ring of tyre sidewall around the rim on the outer face.
  const base = tp.length / 3;
  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    const y = Math.cos(a),
      z = Math.sin(a);
    tp.push(outward * hw, y * radius * 0.68, z * radius * 0.68, outward * hw, y * radius, z * radius);
    tn.push(outward, 0, 0, outward, 0, 0);
    tu.push(...sidewallUv(), ...sidewallUv());
  }
  for (let i = 0; i < segments; i++) {
    const a = base + i * 2,
      b = a + 1,
      c = a + 2,
      d = a + 3;
    ti.push(...(outward > 0 ? [a, b, c, b, d, c] : [a, c, b, b, c, d]));
  }
  // Rim sits a little inside the tyre face.
  for (let i = 0; i < rp.length; i += 3) rp[i] -= outward * 0.01;
  const prim = (p: number[], n: number[], u: number[], i: number[], material: number): WriterPrimitive => ({
    positions: new Float32Array(p),
    normals: new Float32Array(n),
    uvs: new Float32Array(u),
    indices: new Uint16Array(i),
    material,
  });
  return [prim(tp, tn, tu, ti, tyre), prim(rp, rn, ru, ri, rim)];
}

/** A square in XZ. UVs repeat every `tile` metres (U along +X, V along +Z). */
export function plane(half: number, y: number, material: number, tile = 2 * half): WriterPrimitive {
  const t = half / tile;
  return {
    positions: new Float32Array([-half, y, -half, half, y, -half, half, y, half, -half, y, half]),
    normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
    uvs: new Float32Array([-t, -t, t, -t, t, t, -t, t]),
    indices: new Uint16Array([0, 2, 1, 0, 3, 2]),
    material,
  };
}
