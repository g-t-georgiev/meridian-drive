/**
 * Large-world precision. f32 has 24 bits of mantissa, so 40 km from the origin a position
 * snaps to about 4 mm, and anything drawn there jitters as the camera moves. The renderer
 * keeps world positions in doubles (JS numbers and Float64Array matrices) and, every frame,
 * takes the camera position as the render origin: everything it uploads (model matrices,
 * the camera and cascade view-projections, light and probe positions, cull spheres) has
 * that origin subtracted in double precision first, so the GPU only sees small,
 * camera-relative f32 values.
 */
import type { Camera } from './camera.ts';
import { mat4, sub, type Mat4, type Vec3 } from './math.ts';

/**
 * A model matrix (object to world) made relative to `origin`: T(-origin) * m, which moves
 * the translation and leaves the rotation and scale alone.
 */
export function relativeModel(out: Mat4, m: Mat4, origin: Vec3): Mat4 {
  if (out !== m) out.set(m);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 3; r++) out[c * 4 + r] = m[c * 4 + r] - origin[r] * m[c * 4 + 3];
  return out;
}

/**
 * A matrix that takes world positions (a view or view-projection) made to take positions
 * relative to `origin`: m * T(origin). The large terms cancel here, in doubles.
 */
export function relativeView(out: Mat4, m: Mat4, origin: Vec3): Mat4 {
  if (out !== m) out.set(m);
  for (let r = 0; r < 4; r++) out[12 + r] = m[r] * origin[0] + m[4 + r] * origin[1] + m[8 + r] * origin[2] + m[12 + r];
  return out;
}

/** The camera as the GPU sees it: at the origin when `origin` is its own position. */
export function relativeCamera(camera: Camera, origin: Vec3): Camera {
  return {
    position: sub(camera.position, origin),
    view: relativeView(mat4(), camera.view, origin),
    proj: camera.proj,
  };
}

/** Rounds every element to f32, as an upload to the GPU does. */
export const toF32 = (m: Mat4): Mat4 => Float64Array.from(new Float32Array(m));
