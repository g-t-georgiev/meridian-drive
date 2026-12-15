/**
 * Lights a car carries, from its named nodes (the asset naming contract): `light_head_*`
 * become forward spot lights, `light_tail_*` small red point lights. Positions are each
 * node's mesh centre (or origin) in world space; forward is the node's +Z.
 */
import type { Light } from './clusters.ts';
import type { GltfAsset } from './gltf.ts';
import { normalize, transformPoint, type Mat4, type Vec3 } from './math.ts';

export interface VehicleLightOptions {
  headlights: boolean;
  taillights: boolean;
  /** Headlight intensity (radiance at 1 m). */
  headIntensity: number;
  headRange: number;
  tailIntensity: number;
}

export const DEFAULT_VEHICLE_LIGHTS: VehicleLightOptions = {
  headlights: true,
  taillights: true,
  headIntensity: 40,
  headRange: 45,
  tailIntensity: 0.6,
};

/** Local-space centre of a mesh's vertices. */
function meshCenter(asset: GltfAsset, mesh: number): Vec3 {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const p of asset.meshes[mesh].primitives)
    for (let i = 0; i < p.positions.length; i++) {
      min[i % 3] = Math.min(min[i % 3], p.positions[i]);
      max[i % 3] = Math.max(max[i % 3], p.positions[i]);
    }
  return [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
}

export function vehicleLights(
  asset: GltfAsset,
  matrices: readonly Mat4[],
  options: Partial<VehicleLightOptions> = {},
): Light[] {
  const o = { ...DEFAULT_VEHICLE_LIGHTS, ...options };
  const out: Light[] = [];
  asset.nodes.forEach((node, i) => {
    const world = matrices[i];
    if (!world) return;
    const head = node.name.startsWith('light_head_');
    const tail = node.name.startsWith('light_tail_');
    if ((!head || !o.headlights) && (!tail || !o.taillights)) return;
    const local = node.mesh !== undefined ? meshCenter(asset, node.mesh) : ([0, 0, 0] as Vec3);
    // Forward (+Z) in world space, from the matrix's third column.
    const forward = normalize([world[8], world[9], world[10]]);
    const sign = head ? 1 : -1;
    // Just outside the lamp's surface, so the lamp box doesn't shadow its own light.
    const at = transformPoint(world, [local[0], local[1], local[2] + sign * 0.05]);
    if (head)
      out.push({
        kind: 'spot',
        position: at,
        direction: normalize([forward[0], forward[1] - 0.08, forward[2]]),
        color: [1, 0.95, 0.85],
        intensity: o.headIntensity,
        range: o.headRange,
        innerAngle: (12 * Math.PI) / 180,
        outerAngle: (28 * Math.PI) / 180,
      });
    else out.push({ kind: 'point', position: at, color: [1, 0.05, 0.02], intensity: o.tailIntensity, range: 5 });
  });
  return out;
}
