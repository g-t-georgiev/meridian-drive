/**
 * The car viewer's logic, apart from the page: which cars it offers, reading dropped files
 * into a car (its levels of detail and maybe its spec), checking a car against its spec,
 * picking the level to draw, the paint, and the lighting environments.
 */
import {
  carTemplateGlb,
  checkCar,
  checkSet,
  type CarSpecWheels,
  type Issue,
  type Lod,
  type Report,
  LOD_DISTANCES,
} from '@meridian/car-check';
import {
  DEFAULT_ENVIRONMENT,
  HERO_LOD_DISTANCES,
  heroCarGlb,
  loadGltf,
  paintFinish,
  NIGHT_ENVIRONMENT,
  placeholderCarGlb,
  type Environment,
  type HeroLod,
  type GltfAsset,
  type Material,
} from '@meridian/render';

/** A car spec, as far as the viewer reads it. */
export interface ViewerSpec extends CarSpecWheels {
  id?: string;
  name?: string;
  overrides?: { meridian?: { paint?: [number, number, number] } };
}

/** One level's file. */
export interface LevelFile {
  lod: Lod;
  name: string;
  bytes: Uint8Array;
}

/** A car to view: its levels (nearest first) and the spec it is checked against. */
export interface CarSet {
  label: string;
  levels: LevelFile[];
  spec: ViewerSpec;
  /** Distances (m, at the medium tier) beyond which LOD1, LOD2, LOD3 are drawn. */
  distances: readonly number[];
}

/** The generated cars on offer, for a spec. */
export const GENERATED = {
  hero: 'Hero car (generated)',
  template: 'Blender template (car-template)',
  placeholder: 'Placeholder car',
} as const;
export type Generated = keyof typeof GENERATED;

export function generatedSet(kind: Generated, spec: ViewerSpec): CarSet {
  const id = spec.id ?? 'car';
  const lods: Lod[] = kind === 'hero' ? [0, 1, 2] : [0];
  const bytes = (lod: Lod) =>
    kind === 'hero'
      ? heroCarGlb({ wheels: spec.wheels, paint: spec.overrides?.meridian?.paint }, lod as HeroLod)
      : kind === 'template'
        ? carTemplateGlb(spec)
        : placeholderCarGlb();
  return {
    label: `${GENERATED[kind]} · ${id}`,
    levels: lods.map((lod) => ({ lod, name: `${id}_${kind}_lod${lod}.glb`, bytes: bytes(lod) })),
    spec,
    // The generated car's own (its LOD0 is light); a modelled car's are the contract's.
    distances: kind === 'hero' ? HERO_LOD_DISTANCES : LOD_DISTANCES,
  };
}

/** A file's level of detail from its name (`_lod1.glb`); LOD0 when it has none. */
export function lodOfName(name: string): Lod {
  const m = /_lod([0-3])\.glb$/i.exec(name);
  return (m ? Number(m[1]) : 0) as Lod;
}

/**
 * Dropped files as a car: .glb files are its levels (one per level, by name), a .json file is
 * its spec (else `fallback`). Problems with the files themselves come back as issues.
 */
export function droppedSet(
  files: { name: string; bytes: Uint8Array }[],
  fallback: ViewerSpec,
): { set?: CarSet; problems: string[] } {
  const problems: string[] = [];
  let spec = fallback;
  const specs = files.filter((f) => /\.json$/i.test(f.name));
  if (specs.length > 1) problems.push(`${specs.length} specs dropped: using ${specs[0].name}`);
  if (specs.length) {
    try {
      const parsed = JSON.parse(new TextDecoder().decode(specs[0].bytes)) as ViewerSpec;
      if (!Array.isArray(parsed.wheels) || parsed.wheels.length === 0) throw new Error('no "wheels"');
      spec = parsed;
    } catch (e) {
      problems.push(`${specs[0].name} is not a car spec (${e instanceof Error ? e.message : String(e)})`);
    }
  }
  const levels = new Map<Lod, LevelFile>();
  for (const f of files.filter((f) => /\.glb$/i.test(f.name))) {
    const lod = lodOfName(f.name);
    if (levels.has(lod)) problems.push(`two files for LOD${lod}: using ${levels.get(lod)!.name}`);
    else levels.set(lod, { lod, name: f.name, bytes: f.bytes });
  }
  const other = files.filter((f) => !/\.(glb|json)$/i.test(f.name));
  for (const f of other) problems.push(`${f.name}: not a .glb or a .json spec`);
  if (levels.size === 0) return { problems: [...problems, 'no .glb file dropped'] };
  const sorted = [...levels.values()].sort((a, b) => a.lod - b.lod);
  const base = sorted[0].name.replace(/(_lod\d)?\.glb$/i, '');
  return {
    set: {
      label: `${base} · checked against ${spec.id ?? 'the dropped spec'}`,
      levels: sorted,
      spec,
      distances: LOD_DISTANCES,
    },
    problems,
  };
}

/** A modelled car in the repository (content/cars/<base>_lodN.glb) and the spec that draws it. */
export interface RepoCar {
  /** The set's path under content/cars/: the spec's overrides.meridian.model. */
  base: string;
  spec: ViewerSpec;
  files: { lod: Lod; name: string; url: string }[];
}

/**
 * The modelled cars in content/cars/, from the build's URLs by file path (`…/content/cars/<path>`),
 * each with the spec whose `overrides.meridian.model` names it (cars no spec names are left out).
 */
export function repoCars(urls: Record<string, string>, specs: ViewerSpec[]): RepoCar[] {
  const sets = new Map<string, RepoCar['files']>();
  for (const [path, url] of Object.entries(urls)) {
    const m = /content\/cars\/(.+)_lod([0-3])\.glb$/.exec(path);
    if (!m) continue;
    if (!sets.has(m[1])) sets.set(m[1], []);
    sets.get(m[1])!.push({ lod: Number(m[2]) as Lod, name: path.split('/').pop()!, url });
  }
  const cars: RepoCar[] = [];
  for (const [base, files] of sets) {
    const spec = specs.find((s) => (s.overrides?.meridian as { model?: string } | undefined)?.model === base);
    if (spec) cars.push({ base, spec, files: files.sort((a, b) => a.lod - b.lod) });
  }
  return cars.sort((a, b) => a.base.localeCompare(b.base));
}

/** A loaded car: its glTF assets per level, and the checker's reports. */
export interface LoadedCar {
  set: CarSet;
  assets: GltfAsset[];
  reports: Report[];
  /** Across the levels (one node tree, none missing, total size). */
  setIssues: Issue[];
}

export async function loadCar(set: CarSet): Promise<LoadedCar> {
  const assets = await Promise.all(set.levels.map(async (l) => paintFinish(await loadGltf(l.bytes))));
  const reports = set.levels.map((l, i) => checkCar(assets[i], set.spec, l.lod, l.bytes));
  const setIssues =
    set.levels.length > 1 || set.levels[0].lod !== 0
      ? checkSet(set.levels.map((l, i) => ({ lod: l.lod, asset: assets[i], bytes: l.bytes.byteLength })))
      : [];
  return { set, assets, reports, setIssues };
}

/** Errors and warnings over all of a car's reports. */
export function tally(car: LoadedCar): { errors: number; warnings: number } {
  const all = [...car.reports.flatMap((r) => r.issues), ...car.setIssues];
  return {
    errors: all.filter((i) => i.level === 'error').length,
    warnings: all.filter((i) => i.level === 'warning').length,
  };
}

/** The level to draw: `fixed` if the car has it (else the nearest it has), or by distance. */
export function levelAt(
  levels: readonly Lod[],
  distance: number,
  fixed?: Lod,
  distances: readonly number[] = LOD_DISTANCES,
): number {
  const want = fixed ?? (distances.filter((d) => distance > d).length as Lod);
  let best = 0;
  for (const [i, lod] of levels.entries()) if (lod <= want) best = i;
  return best;
}

/** `#rrggbb` (sRGB) as linear RGB. */
export function hexToLinear(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.replace('#', ''), 16);
  const c = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return [c((n >> 16) & 255), c((n >> 8) & 255), c(n & 255)];
}

/** Linear RGB as `#rrggbb` (sRGB). */
export function linearToHex(rgb: readonly number[]): string {
  const c = (v: number) => {
    const s = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.max(0, v) ** (1 / 2.4) - 0.055;
    return Math.round(Math.min(1, Math.max(0, s)) * 255)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${c(rgb[0])}${c(rgb[1])}${c(rgb[2])}`;
}

/** Draw-item materials that repaint an asset's `paint` material (as the game's traffic does). */
export function paintMap(asset: GltfAsset, rgb: [number, number, number]): Map<Material, Material> {
  return new Map(
    asset.materials
      .filter((m) => m.name === 'paint')
      .map((m): [Material, Material] => [m, { ...m, baseColor: [...rgb, m.baseColor[3]] }]),
  );
}

/** The lighting environments: the game's day and night, and a neutral studio. */
export const ENVIRONMENTS: Record<
  'light' | 'dark' | 'showcase' | 'studio',
  { label: string; environment: Environment }
> = {
  light: { label: 'Light (day)', environment: DEFAULT_ENVIRONMENT },
  dark: { label: 'Dark (night, lamps on)', environment: NIGHT_ENVIRONMENT },
  showcase: {
    // The car-showcase's neutral studio (its studio-*.png renders): a #8a8d90 backdrop and floor,
    // a key light from above and soft room light. Approximate: the lights are ours, not three.js's.
    label: 'Showcase (grey studio, to compare with the showcase renders)',
    environment: {
      sunDirection: [0.35, 0.88, 0.32],
      sunColor: [2.0, 2.0, 2.0],
      skyZenith: [0.3, 0.31, 0.32],
      skyHorizon: [0.254, 0.262, 0.27],
      ground: [0.254, 0.262, 0.27],
      exposure: 1,
      // A studio's lights, seen in the paint and glass: two long strips overhead, a card in
      // front and low panels either side.
      softboxes: [
        { direction: [-0.28, 1, 0], halfWidth: 0.2, halfHeight: 1, radiance: [4, 4, 4] },
        { direction: [0.28, 1, 0], halfWidth: 0.2, halfHeight: 1, radiance: [4, 4, 4] },
        { direction: [0, 0.25, 1], halfWidth: 0.9, halfHeight: 0.25, radiance: [1.2, 1.2, 1.2] },
        { direction: [1, 0.2, 0], halfWidth: 1, halfHeight: 0.25, radiance: [1, 1, 1] },
        { direction: [-1, 0.2, 0], halfWidth: 1, halfHeight: 0.25, radiance: [1, 1, 1] },
      ],
    },
  },
  studio: {
    label: 'Studio',
    environment: {
      sunDirection: [0.24, 0.94, 0.24],
      sunColor: [2.2, 2.2, 2.2],
      skyZenith: [0.42, 0.42, 0.44],
      skyHorizon: [0.55, 0.55, 0.57],
      ground: [0.18, 0.18, 0.18],
      exposure: 1.1,
    },
  },
};
export type EnvironmentName = keyof typeof ENVIRONMENTS;

/** A fixed camera: position and target in metres, vertical field of view in degrees. */
export interface Shot {
  label: string;
  position: [number, number, number];
  target: [number, number, number];
  fovY: number;
}

/**
 * The car-showcase project's three cameras (its renders in car-showcase/renders/, 1600 × 900),
 * so a car can be compared with its showcase render like for like. Coordinates are the
 * showcase's: ground at y = 0, the origin under mid-wheelbase, +Z forward (the game's frame
 * with the ground moved to 0); `shotView` puts them on the viewer's ground.
 */
export const SHOWCASE_SHOTS = {
  front: { label: 'Front ¾', position: [-4.4, 1.45, 4.9], target: [0, 0.55, 0.1], fovY: 30 },
  rear: { label: 'Rear ¾', position: [3.6, 1.5, -4.6], target: [0, 0.6, -0.6], fovY: 32 },
  side: { label: 'Side', position: [-6.2, 0.75, 0], target: [0, 0.55, 0], fovY: 30 },
} satisfies Record<string, Shot>;
export type ShotName = keyof typeof SHOWCASE_SHOTS;
/** The size of the showcase's renders. */
export const SHOT_SIZE: [number, number] = [1600, 900];

/**
 * An orbit camera's settings for a shot, with the ground at `ground` (the car's frame has its
 * origin at the centre of mass, so the ground is below 0): target, distance, yaw and pitch
 * (radians, as OrbitCamera: yaw about +Y from +Z, pitch up from level) and the vertical fov.
 */
export function shotView(
  shot: Shot,
  ground: number,
): { target: [number, number, number]; distance: number; yaw: number; pitch: number; fovY: number } {
  const target: [number, number, number] = [shot.target[0], shot.target[1] + ground, shot.target[2]];
  const d = [0, 1, 2].map((i) => shot.position[i] - shot.target[i]);
  const distance = Math.hypot(d[0], d[1], d[2]);
  return {
    target,
    distance,
    yaw: Math.atan2(d[0], d[2]),
    pitch: Math.asin(d[1] / distance),
    fovY: (shot.fovY * Math.PI) / 180,
  };
}

/** Where the car's tyres touch the ground (its lowest wheel's bottom), metres. */
export function groundOf(spec: CarSpecWheels): number {
  return Math.min(...spec.wheels.map((w) => w.position[1] - w.radius));
}
