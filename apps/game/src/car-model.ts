/**
 * Which model a car spec is drawn with. A spec names its model in
 * `overrides.meridian.model` (with an optional `paint` colour); today that is the
 * generated hero car (`hero-gt`), in three levels of detail. Anything else gets the
 * placeholder car.
 */
import { HERO_LOD_DISTANCES, heroCarGlb, placeholderCarGlb, type HeroLod } from '@meridian/render';

export interface CarModelGlbs {
  /** One .glb per level of detail, nearest first (all with the same node tree). */
  lods: Uint8Array[];
  /** Distances (m) beyond which each further level is drawn. */
  distances: readonly number[];
}

interface SpecForModel {
  wheels?: { name: string; position: [number, number, number]; radius: number }[];
  overrides?: { meridian?: { model?: string; paint?: [number, number, number] } };
}

export function carModelGlbs(specJson: string): CarModelGlbs {
  const spec = JSON.parse(specJson) as SpecForModel;
  const look = spec.overrides?.meridian;
  if (look?.model === 'hero-gt' && spec.wheels?.length) {
    const hero = { wheels: spec.wheels, paint: look.paint };
    return { lods: ([0, 1, 2] as HeroLod[]).map((l) => heroCarGlb(hero, l)), distances: HERO_LOD_DISTANCES };
  }
  return { lods: [placeholderCarGlb()], distances: [] };
}
