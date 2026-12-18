/**
 * Which model a car spec is drawn with. A spec names it in `overrides.meridian.model`, with an
 * optional `paint` colour (linear RGB):
 * - `hero-gt`: the generated hero car, in three levels of detail;
 * - a modelled car (docs/car-asset-kit.md): the path or URL of its .glb set, `<id>` for the
 *   files `<id>_lod0.glb` … `<id>_lod3.glb` (a name ending in one of them works too). A
 *   relative path is under content/cars/. Phones (the low quality tier) start at LOD1 and never
 *   load LOD0. Missing lower levels are skipped; when the top level can't be loaded, the car
 *   falls back to the generated model (the hero car's when the spec has wheels, else the
 *   placeholder), with a warning.
 * - anything else: the placeholder car.
 * The paint colour is applied to the `paint` material of whatever is loaded.
 */
import { HERO_LOD_DISTANCES, heroCarGlb, placeholderCarGlb, type GltfAsset, type HeroLod } from '@meridian/render';
import { checkCar, errors, LOD_DISTANCES, LODS, type CarSpecWheels, type Lod } from '@meridian/car-check';
import { loadGltf, paintFinish } from '@meridian/render';

export interface CarModelGlbs {
  /** One .glb per level of detail, nearest first (all with the same node tree). */
  lods: Uint8Array[];
  /** Distances (m) beyond which each further level is drawn. */
  distances: readonly number[];
  /** Where it came from: generated (hero or placeholder) or a modelled car's files. */
  source: 'hero' | 'placeholder' | 'file';
  /** A modelled car's credit (its LOD0's glTF asset.copyright), shown with the map's. */
  credit?: string;
}

interface SpecForModel {
  wheels?: CarSpecWheels['wheels'];
  overrides?: { meridian?: { model?: string; paint?: [number, number, number] } };
}

/** Fetches a file's bytes; rejects when it can't. */
export type FetchBytes = (url: string) => Promise<Uint8Array>;

const fetchBytes: FetchBytes = async (url) => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
};

/** The model a spec names, if it names a .glb set: its base (`<id>`, without `_lodN.glb`). */
export function modelSet(model: string | undefined): string | undefined {
  if (!model || model === 'hero-gt') return undefined;
  const base = model.replace(/(_lod\d)?\.glb$/i, '');
  // A set is a path or URL: it has a slash, or it named a .glb.
  return base !== model || model.includes('/') ? base : undefined;
}

/** The generated model for a spec. */
function generated(spec: SpecForModel): CarModelGlbs {
  const look = spec.overrides?.meridian;
  if (spec.wheels?.length && (look?.model === 'hero-gt' || modelSet(look?.model))) {
    const hero = { wheels: spec.wheels, paint: look?.paint };
    return {
      lods: ([0, 1, 2] as HeroLod[]).map((l) => heroCarGlb(hero, l)),
      distances: HERO_LOD_DISTANCES,
      source: 'hero',
    };
  }
  return { lods: [placeholderCarGlb()], distances: [], source: 'placeholder' };
}

/**
 * Loads car models by spec, once each: the player's car, its ghost and the traffic share them.
 * `resolve` turns a relative path (under content/cars/) into the URL it is served at.
 */
export class CarModels {
  private readonly cache = new Map<string, Promise<CarModelGlbs>>();
  private readonly resolve: (path: string) => string;
  private readonly fetch: FetchBytes;

  /** The nearest level a modelled car is drawn at: 0 on desktops, 1 on phones (the low tier). */
  private readonly topLod: Lod;

  constructor(resolve: (path: string) => string = (path) => path, fetch: FetchBytes = fetchBytes, topLod: Lod = 0) {
    this.resolve = resolve;
    this.fetch = fetch;
    this.topLod = topLod;
  }

  glbs(specJson: string): Promise<CarModelGlbs> {
    let p = this.cache.get(specJson);
    if (!p) {
      p = this.load(specJson);
      this.cache.set(specJson, p);
    }
    return p;
  }

  private async load(specJson: string): Promise<CarModelGlbs> {
    const spec = JSON.parse(specJson) as SpecForModel;
    const set = modelSet(spec.overrides?.meridian?.model);
    if (!set) return generated(spec);
    const url = (lod: number) => {
      const file = `${set}_lod${lod}.glb`;
      return /^[a-z]+:|^\//i.test(file) ? file : this.resolve(file);
    };
    // From the tier's top level down: phones never download LOD0.
    const lods: Uint8Array[] = [];
    for (const lod of LODS.slice(this.topLod)) {
      try {
        lods.push(await this.fetch(url(lod)));
      } catch (e) {
        if (lod === this.topLod) {
          console.warn(
            `car model ${set}: can't load LOD${lod} (${e instanceof Error ? e.message : String(e)}); drawing the generated car`,
          );
          return generated(spec);
        }
        break;
      }
    }
    const asset = await loadGltf(lods[0]);
    // Drawn either way, but a model off the contract (wheels off the hubs) shows it: say so.
    if (spec.wheels?.length)
      for (const issue of errors(checkCar(asset, { wheels: spec.wheels }, this.topLod)))
        console.warn(`car model ${set}: ${issue.message} (docs/car-asset-kit.md)`);
    if (!asset.copyright) console.warn(`car model ${set}: no credit (glTF asset.copyright); see DATA_SOURCES.md`);
    return {
      lods,
      distances: LOD_DISTANCES.slice(this.topLod, this.topLod + lods.length - 1),
      source: 'file',
      credit: asset.copyright,
    };
  }
}

/** Sets a loaded model's `paint` material to the spec's paint colour, if it has one, and its flake. */
export function paintCar(asset: GltfAsset, specJson: string): GltfAsset {
  const paint = (JSON.parse(specJson) as SpecForModel).overrides?.meridian?.paint;
  if (paint)
    for (const m of asset.materials)
      if (m.name === 'paint') m.baseColor = [paint[0], paint[1], paint[2], m.baseColor[3]];
  return paintFinish(asset);
}

/** Loads a car spec's model levels as glTF assets, painted. */
export async function carAssets(
  models: CarModels,
  specJson: string,
): Promise<{ assets: GltfAsset[]; glbs: CarModelGlbs }> {
  const glbs = await models.glbs(specJson);
  const assets = await Promise.all(glbs.lods.map(async (g) => paintCar(await loadGltf(g), specJson)));
  return { assets, glbs };
}
