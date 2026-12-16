/**
 * Cascaded shadow maps for the sun: the CPU side. Split distances, a bounding sphere per
 * view-frustum slice, light matrices snapped to whole shadow-map texels (so shadow edges
 * don't shimmer as the camera moves), and the cache that lets far cascades skip frames.
 * No GPU here; shadow-pass.ts draws the maps.
 */
import type { Camera } from './camera.ts';
import { cross, dot, mat4, multiply, normalize, type Mat4, type Vec3 } from './math.ts';

export interface ShadowSettings {
  cascades: number;
  /** Shadow map size per cascade, in texels. */
  resolution: number;
  /** Shadows end this far from the camera (metres). */
  distance: number;
  /** Blend between logarithmic (1) and uniform (0) splits. */
  lambda: number;
  /** Cascades from this index on are cached and re-rendered every `cacheInterval` frames. */
  cachedFrom: number;
  cacheInterval: number;
  /** Cached cascades are fitted this much larger so small camera moves stay covered. */
  cacheMargin: number;
  /** Extra depth towards the sun, for casters outside the view (metres). */
  casterReach: number;
  /** Fraction at the far end of each cascade blended with the next one. */
  blend: number;
}

export const DEFAULT_SHADOW_SETTINGS: ShadowSettings = {
  cascades: 4,
  resolution: 2048,
  distance: 150,
  lambda: 0.8,
  cachedFrom: 2,
  cacheInterval: 4,
  cacheMargin: 1.15,
  casterReach: 60,
  blend: 0.1,
};

/**
 * View distances bounding the cascades: `count + 1` values from `near` to `far`, a blend of
 * logarithmic and uniform splits ("practical split scheme", Zhang et al.).
 */
export function cascadeSplits(near: number, far: number, count: number, lambda: number): number[] {
  const out: number[] = [];
  for (let i = 0; i <= count; i++) {
    const t = i / count;
    const log = near * (far / near) ** t;
    const uniform = near + (far - near) * t;
    out.push(lambda * log + (1 - lambda) * uniform);
  }
  out[0] = near;
  out[count] = far;
  return out;
}

/** What the cascade fitting needs from a perspective camera. */
export interface CameraFrustum {
  position: Vec3;
  /** Unit view direction. */
  forward: Vec3;
  /** tan of the half field of view, horizontally and vertically. */
  tanX: number;
  tanY: number;
  near: number;
}

/** Reads a frustum back from a camera's view and (WebGPU, depth 0..1) projection matrices. */
export function cameraFrustum(camera: Camera): CameraFrustum {
  const v = camera.view;
  const p = camera.proj;
  return {
    position: [...camera.position],
    forward: normalize([-v[2], -v[6], -v[10]]),
    tanX: 1 / p[0],
    tanY: 1 / p[5],
    near: p[14] / p[10],
  };
}

export interface Sphere {
  center: Vec3;
  radius: number;
}

/**
 * The smallest sphere centred on the view axis that holds the slice of the frustum between
 * view distances `near` and `far`. Its size doesn't change as the camera turns, which is what
 * keeps the cascade's texel grid stable.
 */
export function sliceSphere(f: CameraFrustum, near: number, far: number): Sphere {
  const k2 = f.tanX * f.tanX + f.tanY * f.tanY;
  // Equidistant from a near corner and a far corner, but not past the far plane.
  const c = Math.min(far, ((near + far) / 2) * (1 + k2));
  const radius = Math.sqrt((far - c) ** 2 + far * far * k2);
  const center: Vec3 = [
    f.position[0] + f.forward[0] * c,
    f.position[1] + f.forward[1] * c,
    f.position[2] + f.forward[2] * c,
  ];
  return { center, radius };
}

/** A rotation looking along -sunDirection (light space: x, y across, -z towards the ground). */
export function lightRotation(sunDirection: Vec3, out: Mat4 = mat4()): Mat4 {
  const z = normalize(sunDirection);
  const up: Vec3 = Math.abs(z[1]) > 0.99 ? [0, 0, 1] : [0, 1, 0];
  const x = normalize(cross(up, z));
  const y = cross(z, x);
  out.set([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, 0, 0, 0, 1]);
  return out;
}

export interface Cascade {
  /** World to shadow clip space (x, y in -1..1, depth 0..1). */
  viewProj: Mat4;
  /** The sphere the cascade covers (after snapping and margins). */
  sphere: Sphere;
  /** World-space size of one shadow-map texel. */
  texelSize: number;
}

/**
 * An orthographic light projection around `sphere`, its centre snapped to whole texels in
 * light space. The radius is rounded up to 1/16 m so tiny changes don't rescale the grid.
 */
export function cascadeMatrix(
  sunDirection: Vec3,
  sphere: Sphere,
  resolution: number,
  casterReach: number,
  out: Mat4 = mat4(),
): Cascade {
  const radius = Math.ceil(sphere.radius * 16) / 16;
  const texelSize = (2 * radius) / resolution;
  const rot = lightRotation(sunDirection);
  const c = sphere.center;
  // Light-space centre, x and y snapped to the texel grid.
  const lx = Math.round((rot[0] * c[0] + rot[4] * c[1] + rot[8] * c[2]) / texelSize) * texelSize;
  const ly = Math.round((rot[1] * c[0] + rot[5] * c[1] + rot[9] * c[2]) / texelSize) * texelSize;
  const lz = rot[2] * c[0] + rot[6] * c[1] + rot[10] * c[2];
  // Orthographic box: x, y in [l - r, l + r]; light-space z from lz + r + reach (towards the
  // sun, depth 0) down to lz - r (depth 1).
  const zNear = lz + radius + casterReach;
  const zFar = lz - radius;
  const ortho = new Float32Array(16);
  ortho[0] = 1 / radius;
  ortho[5] = 1 / radius;
  ortho[10] = -1 / (zNear - zFar);
  ortho[12] = -lx / radius;
  ortho[13] = -ly / radius;
  ortho[14] = zNear / (zNear - zFar);
  ortho[15] = 1;
  multiply(out, ortho, rot);
  // Snapped centre back in world space (rotation is orthonormal: transpose).
  const center: Vec3 = [
    rot[0] * lx + rot[1] * ly + rot[2] * lz,
    rot[4] * lx + rot[5] * ly + rot[6] * lz,
    rot[8] * lx + rot[9] * ly + rot[10] * lz,
  ];
  return { viewProj: out, sphere: { center, radius }, texelSize };
}

/**
 * Decides which cascades to re-render. Near cascades render every frame. Cached cascades are
 * fitted with a margin and re-rendered when the interval runs out, the sun moves, or the
 * camera's slice is no longer inside the sphere the map was rendered for.
 */
export class CascadeCache {
  private readonly rendered: ({ sphere: Sphere; sun: Vec3; frame: number; cascade: Cascade } | undefined)[] = [];
  private frame = 0;

  readonly settings: ShadowSettings;

  constructor(settings: ShadowSettings = DEFAULT_SHADOW_SETTINGS) {
    this.settings = settings;
  }

  /** Starts a frame. Returns the cascades to use and which of them need rendering. */
  update(frustum: CameraFrustum, sunDirection: Vec3): { cascades: Cascade[]; render: boolean[]; splits: number[] } {
    const s = this.settings;
    const sun = normalize(sunDirection);
    const splits = cascadeSplits(frustum.near, s.distance, s.cascades, s.lambda);
    const cascades: Cascade[] = [];
    const render: boolean[] = [];
    for (let i = 0; i < s.cascades; i++) {
      const slice = sliceSphere(frustum, splits[i], splits[i + 1]);
      const cached = i >= s.cachedFrom;
      const prev = this.rendered[i];
      if (cached && prev && !this.stale(prev, slice, sun)) {
        cascades.push(prev.cascade);
        render.push(false);
        continue;
      }
      const fit = cached ? { center: slice.center, radius: slice.radius * s.cacheMargin } : slice;
      const cascade = cascadeMatrix(sun, fit, s.resolution, s.casterReach);
      this.rendered[i] = { sphere: cascade.sphere, sun, frame: this.frame, cascade };
      cascades.push(cascade);
      render.push(true);
    }
    this.frame++;
    return { cascades, render, splits };
  }

  private stale(prev: { sphere: Sphere; sun: Vec3; frame: number }, slice: Sphere, sun: Vec3): boolean {
    if (this.frame - prev.frame >= this.settings.cacheInterval) return true;
    if (dot(prev.sun, sun) < 0.99999) return true;
    const d = Math.hypot(
      slice.center[0] - prev.sphere.center[0],
      slice.center[1] - prev.sphere.center[1],
      slice.center[2] - prev.sphere.center[2],
    );
    return d + slice.radius > prev.sphere.radius;
  }

  /** Forces every cascade to re-render next frame (e.g. after the scene changed a lot). */
  invalidate(): void {
    this.rendered.length = 0;
  }
}

/** Frame-graph pass names for the shadow cascades, in order. */
export function shadowPassNames(count: number): string[] {
  return Array.from({ length: count }, (_, i) => `shadow-${i}`);
}

/** The slice of the frame graph API the shadow passes need (keeps this module GPU-free). */
interface GraphLike {
  addPass(pass: {
    name: string;
    reads?: string[];
    writes: string[];
    execute(ctx: { encoder: GPUCommandEncoder }): void;
  }): unknown;
}

/** Name of the imported shadow-map resource (a depth 2D array, one layer per cascade). */
export const SHADOW_MAP = 'shadow-map';

/**
 * Declares one depth-only pass per cascade, each writing its layer of `SHADOW_MAP`. Passes
 * that read the shadow map (the opaque pass) are ordered after all of them. `draw` decides
 * per frame whether a cascade renders (cached cascades skip frames).
 */
export function addShadowPasses(
  graph: GraphLike,
  count: number,
  draw: (encoder: GPUCommandEncoder, cascade: number) => void,
  reads: string[] = [],
): void {
  shadowPassNames(count).forEach((name, i) =>
    graph.addPass({ name, reads, writes: [SHADOW_MAP], execute: (ctx) => draw(ctx.encoder, i) }),
  );
}
