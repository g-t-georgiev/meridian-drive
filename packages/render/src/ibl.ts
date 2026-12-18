/**
 * Image-based lighting, CPU side: cube-face directions, SH9 (L2) projection and irradiance,
 * the split-sum BRDF integral, roughness-to-mip mapping, prefilter source-mip selection,
 * box-projected (parallax-corrected) probe lookups and probe blend weights. Each has a WGSL
 * twin in ibl-gpu.ts / shaders.ts; these are the references the tests check.
 */
import type { Mat4, Vec3 } from './math.ts';
import { SHADOW_MAP } from './shadows.ts';

/** Size of every prefiltered environment cube (sky and probes), and its mip count. */
export const ENV_SIZE = 128;
export const PREFILTER_MIPS = 6;
/** Reflection probes the renderer holds (cube-array layers 1..MAX_PROBES; layer 0 is the sky). */
export const MAX_PROBES = 4;

/**
 * Direction through texel position (u, v) in -1..1 (v pointing down the image) of cube face
 * `face` (+X, -X, +Y, -Y, +Z, -Z), the WebGPU/D3D cube convention. Not normalised.
 */
export function cubeDir(face: number, u: number, v: number): Vec3 {
  switch (face) {
    case 0:
      return [1, -v, -u];
    case 1:
      return [-1, -v, u];
    case 2:
      return [u, 1, v];
    case 3:
      return [u, -1, -v];
    case 4:
      return [u, -v, 1];
    default:
      return [-u, -v, -1];
  }
}

/**
 * A view matrix for rendering cube face `face` from `eye`: camera x follows +u, y follows -v.
 * Cube faces are mirrored relative to a right-handed camera, so this matrix has determinant
 * -1 and triangles wind the other way (capture pipelines use frontFace 'cw').
 */
export function cubeFaceView(face: number, eye: Vec3, out: Mat4 = new Float64Array(16)): Mat4 {
  const f = cubeDir(face, 0, 0);
  const r = cubeDir(face, 1, 0).map((x, i) => x - f[i]) as Vec3;
  const down = cubeDir(face, 0, 1).map((x, i) => x - f[i]) as Vec3;
  const u: Vec3 = [-down[0], -down[1], -down[2]];
  const b: Vec3 = [-f[0], -f[1], -f[2]];
  const d = (a: Vec3) => -(a[0] * eye[0] + a[1] * eye[1] + a[2] * eye[2]);
  out.set([r[0], u[0], b[0], 0, r[1], u[1], b[1], 0, r[2], u[2], b[2], 0, d(r), d(u), d(b), 1]);
  return out;
}

/** Real spherical harmonics basis up to l = 2 for a unit direction. */
export function shBasis(d: Vec3): number[] {
  const [x, y, z] = d;
  return [
    0.282095,
    0.488603 * y,
    0.488603 * z,
    0.488603 * x,
    1.092548 * x * y,
    1.092548 * y * z,
    0.315392 * (3 * z * z - 1),
    1.092548 * x * z,
    0.546274 * (x * x - y * y),
  ];
}

/** Cosine-lobe convolution per band (Ramamoorthi & Hanrahan): irradiance = sum(A_l c_lm Y_lm). */
export const SH_COSINE_BANDS = [
  Math.PI,
  (2 * Math.PI) / 3,
  (2 * Math.PI) / 3,
  (2 * Math.PI) / 3,
  Math.PI / 4,
  Math.PI / 4,
  Math.PI / 4,
  Math.PI / 4,
  Math.PI / 4,
];

/**
 * Projects a radiance function over the sphere into 9 RGB SH coefficients by integrating
 * over the texels of a `size`-squared cube (each weighted by its solid angle), the same way
 * the compute shader integrates a cube texture.
 */
export function projectSH(radiance: (d: Vec3) => Vec3, size = 32): Vec3[] {
  const c: Vec3[] = Array.from({ length: 9 }, () => [0, 0, 0]);
  let total = 0;
  for (let face = 0; face < 6; face++)
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const u = (2 * (x + 0.5)) / size - 1;
        const v = (2 * (y + 0.5)) / size - 1;
        const raw = cubeDir(face, u, v);
        const len = Math.hypot(...raw);
        const d: Vec3 = [raw[0] / len, raw[1] / len, raw[2] / len];
        // Solid angle of the texel: (2/size)^2 / (1 + u^2 + v^2)^(3/2).
        const w = 1 / len ** 3;
        total += w;
        const l = radiance(d);
        shBasis(d).forEach((b, k) => {
          c[k][0] += l[0] * b * w;
          c[k][1] += l[1] * b * w;
          c[k][2] += l[2] * b * w;
        });
      }
  // Normalise so the weights sum to the sphere's 4 pi.
  const s = (4 * Math.PI) / total;
  return c.map(([r, g, b]) => [r * s, g * s, b * s]);
}

/** Irradiance at a surface with normal `n` from SH9 radiance coefficients. */
export function shIrradiance(c: readonly Vec3[], n: Vec3): Vec3 {
  const b = shBasis(n);
  const out: Vec3 = [0, 0, 0];
  for (let k = 0; k < 9; k++) for (let ch = 0; ch < 3; ch++) out[ch] += SH_COSINE_BANDS[k] * c[k][ch] * b[k];
  return out;
}

/** Hammersley point i of n. */
export function hammersley(i: number, n: number): [number, number] {
  let bits = i;
  bits = ((bits << 16) | (bits >>> 16)) >>> 0;
  bits = (((bits & 0x55555555) << 1) | ((bits & 0xaaaaaaaa) >>> 1)) >>> 0;
  bits = (((bits & 0x33333333) << 2) | ((bits & 0xcccccccc) >>> 2)) >>> 0;
  bits = (((bits & 0x0f0f0f0f) << 4) | ((bits & 0xf0f0f0f0) >>> 4)) >>> 0;
  bits = (((bits & 0x00ff00ff) << 8) | ((bits & 0xff00ff00) >>> 8)) >>> 0;
  return [i / n, bits / 4294967296];
}

/**
 * The split-sum environment BRDF (Karis 2013): scale A and bias B on F0 for a view angle
 * and roughness, by GGX importance sampling with Smith-Schlick visibility (k = a/2, a =
 * roughness^2). The GPU bakes the same integral into the BRDF LUT.
 */
export function integrateBrdf(nv: number, roughness: number, samples = 1024): [number, number] {
  const v: Vec3 = [Math.sqrt(1 - nv * nv), 0, nv];
  const a = roughness * roughness;
  let A = 0,
    B = 0;
  for (let i = 0; i < samples; i++) {
    const [x1, x2] = hammersley(i, samples);
    const phi = 2 * Math.PI * x1;
    const cosT = Math.sqrt((1 - x2) / (1 + (a * a - 1) * x2));
    const sinT = Math.sqrt(1 - cosT * cosT);
    const h: Vec3 = [sinT * Math.cos(phi), sinT * Math.sin(phi), cosT];
    const vh = v[0] * h[0] + v[1] * h[1] + v[2] * h[2];
    const l: Vec3 = [2 * vh * h[0] - v[0], 2 * vh * h[1] - v[1], 2 * vh * h[2] - v[2]];
    const nl = Math.max(l[2], 0),
      nh = Math.max(h[2], 0);
    if (nl <= 0) continue;
    const k = a / 2;
    const g = (nv / (nv * (1 - k) + k)) * (nl / (nl * (1 - k) + k));
    const gVis = (g * Math.max(vh, 0)) / (nh * nv);
    const fc = (1 - Math.max(vh, 0)) ** 5;
    A += (1 - fc) * gVis;
    B += fc * gVis;
  }
  return [A / samples, B / samples];
}

/** Karis' analytic fit of `integrateBrdf` (mobile approximation), for comparison. */
export function envBrdfApprox(nv: number, roughness: number): [number, number] {
  const r = [roughness * -1 + 1, roughness * -0.0275 + 0.0425, roughness * -0.572 + 1.04, roughness * 0.022 - 0.04];
  const a004 = Math.min(r[0] * r[0], 2 ** (-9.28 * nv)) * r[0] + r[1];
  return [a004 * -1.04 + r[2], a004 * 1.04 + r[3]];
}

/** Prefiltered mip for a roughness (linear: mip 0 is mirror, the last is fully rough). */
export function roughnessToMip(roughness: number, mips = PREFILTER_MIPS): number {
  return Math.min(Math.max(roughness, 0), 1) * (mips - 1);
}

export function mipToRoughness(mip: number, mips = PREFILTER_MIPS): number {
  return mip / (mips - 1);
}

/**
 * Source mip to read a prefilter sample from (Karis / GPU Gems 3 ch. 20): the mip whose
 * texel solid angle matches the sample's, so sparse samples of a sharp source don't alias
 * into fireflies. `pdf` is the sample's GGX pdf over directions.
 */
export function prefilterSourceMip(pdf: number, samples: number, faceSize: number): number {
  const saSample = 1 / (samples * pdf + 1e-4);
  const saTexel = (4 * Math.PI) / (6 * faceSize * faceSize);
  return Math.max(0.5 * Math.log2(saSample / saTexel) + 1, 0);
}

/**
 * A local reflection probe, captured at `position`. Its box is both the parallax proxy (the
 * room or street the reflections are projected onto) and its influence: full weight inside,
 * fading to zero `fade` metres outside.
 */
export interface ReflectionProbe {
  position: Vec3;
  boxMin: Vec3;
  boxMax: Vec3;
  /** Distance outside the box over which the probe fades out (metres). */
  fade: number;
}

/**
 * Parallax correction: where the ray from `p` along `dir` leaves the probe's box, as a
 * direction from the probe's capture point. Exact for `p` inside the box; outside (in the
 * fade margin) it uses the far side the ray crosses.
 */
export function boxProject(p: Vec3, dir: Vec3, probe: ReflectionProbe): Vec3 {
  let t = Infinity;
  for (let k = 0; k < 3; k++) {
    if (dir[k] === 0) continue;
    const far = dir[k] > 0 ? probe.boxMax[k] : probe.boxMin[k];
    t = Math.min(t, (far - p[k]) / dir[k]);
  }
  return [0, 1, 2].map((k) => p[k] + dir[k] * t - probe.position[k]) as Vec3;
}

/** 1 inside the box, falling linearly to 0 at `fade` metres from it. */
export function probeWeight(p: Vec3, probe: ReflectionProbe): number {
  let d2 = 0;
  for (let k = 0; k < 3; k++) {
    const d = Math.max(probe.boxMin[k] - p[k], p[k] - probe.boxMax[k], 0);
    d2 += d * d;
  }
  return Math.min(Math.max(1 - Math.sqrt(d2) / Math.max(probe.fade, 1e-4), 0), 1);
}

/**
 * Blend of the two most influential probes at `p`: their weights (scaled down if they sum
 * past 1) and what's left for the sky.
 */
export function blendProbes(
  p: Vec3,
  probes: readonly ReflectionProbe[],
): { probes: { index: number; weight: number }[]; sky: number } {
  const ranked = probes
    .map((probe, index) => ({ index, weight: probeWeight(p, probe) }))
    .filter((w) => w.weight > 0)
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 2);
  const sum = ranked.reduce((s, w) => s + w.weight, 0);
  if (sum > 1) for (const w of ranked) w.weight /= sum;
  return { probes: ranked, sky: Math.max(0, 1 - Math.min(sum, 1)) };
}

/** Frame-graph name of the imported environment cube array (sky + probes). */
export const ENV_MAPS = 'env-maps';

interface GraphLike {
  addPass(pass: {
    name: string;
    reads: string[];
    writes: string[];
    execute(ctx: { encoder: GPUCommandEncoder }): void;
  }): unknown;
}

/**
 * Declares the environment pass (sky and probe capture/prefilter when dirty). It reads the
 * shadow map, since probe captures are lit by the sun.
 */
export function addEnvironmentPass(graph: GraphLike, run: (encoder: GPUCommandEncoder) => void): void {
  graph.addPass({ name: 'environment', reads: [SHADOW_MAP], writes: [ENV_MAPS], execute: (ctx) => run(ctx.encoder) });
}

/**
 * Whether a sphere (centre `d` relative to the capture point, radius `r`) can be seen in cube
 * face `face`: conservative, against the face's four 45° side planes.
 */
export function inCubeFace(face: number, d: Vec3, r: number): boolean {
  const a = cubeDir(face, 0, 0);
  const u = cubeDir(face, 1, 0).map((x, i) => x - a[i]) as Vec3;
  const v = cubeDir(face, 0, 1).map((x, i) => x - a[i]) as Vec3;
  const dot = (x: Vec3, y: Vec3) => x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
  const t = dot(d, a);
  const slack = r * Math.SQRT2;
  return Math.abs(dot(d, u)) - t <= slack && Math.abs(dot(d, v)) - t <= slack;
}
