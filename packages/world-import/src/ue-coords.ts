/**
 * Meridian frame (Y up, +Z forward, +X left, metres; in the world +X is east and +Z south) to
 * Unreal (Z up, X forward, Y right, left-handed, centimetres): `ue = 100 * (z, -x, y)`.
 *
 * The Rust crate `crates/coords` is the single source of truth for this convention (the
 * vehicle FFI converts with it); this mirrors the parts the importer needs and is checked
 * against the same test vectors (crates/coords/vectors.json). In an exported world, Unreal +X
 * is south and +Y west.
 */

export type V3 = [number, number, number];

/** The axis map alone: ours to Unreal. */
export const mapAxes = ([x, y, z]: V3): V3 => [z, -x, y];
export const unmapAxes = ([x, y, z]: V3): V3 => [-y, z, x];

export const positionToUe = (p: V3): V3 => mapAxes(p).map((c) => c * 100) as V3;
export const positionFromUe = (u: V3): V3 => unmapAxes(u).map((c) => c / 100) as V3;
export const directionToUe = mapAxes;
/** Angular velocity and other pseudovectors pick up a sign: the map flips handedness. */
export const angularVelocityToUe = (w: V3): V3 => mapAxes(w).map((c) => -c) as V3;
/** Principal moments of inertia, kg·m² to kg·cm²: a permutation, no sign change. */
export const inertiaToUe = (i: V3): V3 => mapAxes(i).map((c) => Math.abs(c) * 1e4) as V3;
/** Quaternion (x, y, z, w). */
export const quatToUe = ([x, y, z, w]: [number, number, number, number]): [number, number, number, number] => {
  const v = mapAxes([x, y, z]);
  return [-v[0], -v[1], -v[2], w];
};
