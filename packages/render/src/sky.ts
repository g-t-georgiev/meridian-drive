/**
 * The sky's radiance, shared by the visible sky and the environment cube the image-based
 * lighting is baked from, so reflections match what's behind them:
 *
 * - a zenith-to-horizon gradient over a ground colour below the horizon;
 * - the sun's aureole (forward scattering around it) and a brighter horizon towards it;
 * - softboxes: rectangles of light on the sky (a studio's panels). They're seen in
 *   reflections and light the scene through the environment, but the visible sky leaves
 *   them out, as a photo studio's backdrop does.
 *
 * The sun's disc isn't in the environment: the sun is lit analytically.
 * `skyRadiance` is the CPU twin of the WGSL the tests check.
 */
import { normalize, type Vec3 } from './math.ts';

/** A rectangle of light on the sky, as seen from the scene (a studio softbox, a lit window). */
export interface Softbox {
  /** Towards the panel's centre. */
  direction: Vec3;
  /** Half its width and height, as tangents of the half-angles (0.5: 53° across). */
  halfWidth: number;
  halfHeight: number;
  /** Radiance (linear RGB). */
  radiance: Vec3;
  /** Which way the panel's height runs, roughly (default: up, or +z for a panel overhead). */
  up?: Vec3;
}

/** The environment cube's softboxes (more are ignored). */
export const MAX_SOFTBOXES = 8;
/** Floats in the sky uniform: zenith, horizon, ground, sun direction, sun colour, count, boxes. */
export const SKY_FLOATS = 4 * 6 + MAX_SOFTBOXES * 16;

export interface SkyParams {
  zenith: Vec3;
  horizon: Vec3;
  ground: Vec3;
  sunDirection: Vec3;
  sunColor: Vec3;
  softboxes?: readonly Softbox[];
}

const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** A softbox's frame: its normal (towards it), right and up axes. */
export function softboxAxes(box: Softbox): { n: Vec3; right: Vec3; up: Vec3 } {
  const n = normalize(box.direction);
  const hint = box.up ?? (Math.abs(n[1]) > 0.9 ? [0, 0, 1] : [0, 1, 0]);
  const right = normalize(cross(hint, n));
  return { n, right, up: cross(n, right) };
}

/** The sky uniform (SKY_FLOATS floats), as `SKY_RADIANCE_WGSL`'s `Sky` struct lays it out. */
export function packSky(sky: SkyParams, out = new Float32Array(SKY_FLOATS)): Float32Array<ArrayBuffer> {
  out.fill(0);
  const boxes = (sky.softboxes ?? []).slice(0, MAX_SOFTBOXES);
  out.set([...sky.zenith, 0, ...sky.horizon, 0, ...sky.ground, 0], 0);
  out.set([...normalize(sky.sunDirection), 0, ...sky.sunColor, 0, boxes.length, 0, 0, 0], 12);
  boxes.forEach((box, i) => {
    const { n, right, up } = softboxAxes(box);
    out.set([...n, box.halfWidth, ...right, box.halfHeight, ...up, 0, ...box.radiance, 0], 24 + i * 16);
  });
  return out;
}

/**
 * WGSL: the `Sky` struct (`packSky` fills it), `skyGradient` (the gradient and the sun's
 * aureole) and `softboxRadiance` (one panel's light). Neither takes the whole `Sky` by value:
 * copying its softbox array for every pixel made the visible sky several times slower on a
 * software GPU (SwiftShader, CI's). A shader with the struct in a uniform loops over its
 * boxes itself.
 */
export const SKY_RADIANCE_WGSL = /* wgsl */ `
struct Softbox { n: vec4f, right: vec4f, up: vec4f, radiance: vec4f };
struct Sky {
  zenith: vec4f,
  horizon: vec4f,
  ground: vec4f,
  sunDir: vec4f,
  sunColor: vec4f,
  count: vec4f,
  boxes: array<Softbox, ${MAX_SOFTBOXES}>,
};
// The gradient and the sun's aureole along unit d (sunDir: unit, towards the sun).
fn skyGradient(d: vec3f, zenith: vec3f, horizon: vec3f, ground: vec3f, sunDir: vec3f, sunColor: vec3f) -> vec3f {
  var c = mix(horizon, zenith, pow(clamp(d.y, 0.0, 1.0), 0.5));
  if (d.y < 0.0) { c = mix(horizon, ground, clamp(-d.y * 4.0, 0.0, 1.0)); }
  let mu = max(dot(d, sunDir), 0.0);
  let above = smoothstep(-0.05, 0.02, d.y);
  let band = pow(max(1.0 - abs(d.y), 0.0), 6.0);
  return c + sunColor * above * (0.012 * pow(mu, 4.0) + 0.05 * pow(mu, 32.0) + 0.03 * band * mu * mu);
}
// One softbox's light along unit d.
fn softboxRadiance(d: vec3f, b: Softbox) -> vec3f {
  let facing = dot(d, b.n.xyz);
  if (facing <= 0.0) { return vec3f(0.0); }
  let u = abs(dot(d, b.right.xyz) / facing) / b.n.w;
  let v = abs(dot(d, b.up.xyz) / facing) / b.right.w;
  // Soft edges over the outer tenth, so reflections of it don't alias.
  return b.radiance.rgb * (1.0 - smoothstep(0.9, 1.05, u)) * (1.0 - smoothstep(0.9, 1.05, v));
}
`;

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
};

/** CPU twin of `skyGradient` plus, with `softboxes`, every `softboxRadiance` (unit `d`). */
export function skyRadiance(d: Vec3, sky: SkyParams, softboxes: boolean): Vec3 {
  const up = Math.min(Math.max(d[1], 0), 1);
  const g = Math.sqrt(up);
  let c: Vec3 = [0, 1, 2].map((k) => sky.horizon[k] + (sky.zenith[k] - sky.horizon[k]) * g) as Vec3;
  if (d[1] < 0) {
    const t = Math.min(Math.max(-d[1] * 4, 0), 1);
    c = [0, 1, 2].map((k) => sky.horizon[k] + (sky.ground[k] - sky.horizon[k]) * t) as Vec3;
  }
  const mu = Math.max(dot(d, normalize(sky.sunDirection)), 0);
  const above = smoothstep(-0.05, 0.02, d[1]);
  const horizon = (1 - Math.abs(d[1])) ** 6;
  const sun = above * (0.012 * mu ** 4 + 0.05 * mu ** 32 + 0.03 * horizon * mu * mu);
  c = c.map((x, k) => x + sky.sunColor[k] * sun) as Vec3;
  if (softboxes) {
    for (const box of (sky.softboxes ?? []).slice(0, MAX_SOFTBOXES)) {
      const { n, right, up: upAxis } = softboxAxes(box);
      const facing = dot(d, n);
      if (facing <= 0) continue;
      const u = Math.abs(dot(d, right) / facing) / box.halfWidth;
      const v = Math.abs(dot(d, upAxis) / facing) / box.halfHeight;
      const w = (1 - smoothstep(0.9, 1.05, u)) * (1 - smoothstep(0.9, 1.05, v));
      c = c.map((x, k) => x + box.radiance[k] * w) as Vec3;
    }
  }
  return c;
}
