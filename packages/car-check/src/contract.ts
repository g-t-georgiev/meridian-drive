/**
 * The car asset contract (docs/car-asset-kit.md) as numbers and names: what a car model
 * must have for the game (and the Unreal client) to pose, paint and light it.
 */

/** The root node: at the car's origin (its centre of mass in the spec). */
export const ROOT = 'chassis';
/** The body's node (any other meshes may sit beside it under the root). */
export const BODY = 'body';
/** Optional lamp nodes; their +Z is the way they shine. */
export const LIGHTS = ['light_head_L', 'light_head_R', 'light_tail_L', 'light_tail_R'] as const;
/** Names kept for parts not animated yet: `caliper_` + a wheel's suffix (FL…), and the steering wheel. */
export const CALIPER = /^caliper_([A-Z]{2})$/;
export const STEERING_WHEEL = 'steering_wheel';

/**
 * Material roles, by material name: a role, or a role and a variant (`rim_dark`). `paint`
 * (exactly) is the one the game recolours.
 */
export const MATERIAL_ROLES = ['paint', 'glass', 'tyre', 'rim', 'light_head', 'light_tail', 'trim', 'chrome'] as const;
export type MaterialRole = (typeof MATERIAL_ROLES)[number];

/** The role a material name has (undefined: none). */
export function materialRole(name: string): MaterialRole | undefined {
  return MATERIAL_ROLES.find((r) => name === r || name.startsWith(`${r}_`));
}

/** The name the glTF loader gives primitives that have no material. */
export const LOADER_DEFAULT = 'default';

/** How far a hub may be from the spec's wheel position, metres. */
export const HUB_TOLERANCE = 0.01;
/** How far a tyre's radius may be from the spec's, metres. */
export const RADIUS_TOLERANCE = 0.02;
/** How far a wheel pivot's rotation and scale may be from identity. */
export const IDENTITY_TOLERANCE = 1e-4;
/** How far the root may be from the origin, metres. */
export const ROOT_TOLERANCE = 0.001;

export type Lod = 0 | 1 | 2;

/** Budgets per level of detail. */
export interface LodBudget {
  /** Triangles in the whole model. */
  triangles: number;
  /** Primitives (one draw call each per instance batch). */
  primitives: number;
  /** Largest texture side, pixels. */
  texture: number;
}

export const LOD_BUDGETS: Record<Lod, LodBudget> = {
  0: { triangles: 60_000, primitives: 40, texture: 2048 },
  1: { triangles: 15_000, primitives: 32, texture: 1024 },
  2: { triangles: 2_000, primitives: 20, texture: 512 },
};

/** All three levels of one car together, bytes: a share of the 50 MB first download. */
export const CAR_BYTES = 12 * 1024 * 1024;

/** A car's plausible size, metres (outside it: wrong units or a stray mesh). */
export const LENGTH_RANGE: [number, number] = [2.5, 7];
export const HEIGHT_RANGE: [number, number] = [0.8, 3];

/** The distances, metres, beyond which LOD1 and LOD2 are drawn (as for the generated car). */
export const LOD_DISTANCES = [25, 80] as const;
