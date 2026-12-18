/**
 * Checks a car model against the car asset contract (./contract.ts, docs/car-asset-kit.md)
 * and its car spec: the node tree the game poses, the wheel pivots on the physics wheels,
 * material roles, budgets per level of detail, and the set of levels as a whole.
 */
import { worldMatrices, type GltfAsset, type Mat4 } from '@meridian/render';
import {
  BODY,
  CALIPER,
  CAR_BYTES,
  HEIGHT_RANGE,
  HUB_TOLERANCE,
  IDENTITY_TOLERANCE,
  LENGTH_RANGE,
  LIGHTS,
  LOADER_DEFAULT,
  LOD_BUDGETS,
  LODS,
  MATERIAL_ROLES,
  materialRole,
  RADIUS_TOLERANCE,
  ROOT,
  ROOT_TOLERANCE,
  STEERING_WHEEL,
  type Lod,
} from './contract.ts';

/** What the checker needs of a car spec (crates/vehicle/cars/*.json). */
export interface CarSpecWheels {
  wheels: { name: string; position: [number, number, number]; radius: number }[];
}

export interface Issue {
  level: 'error' | 'warning';
  /** A stable code, for tests and tools. */
  code: string;
  message: string;
}

export interface Report {
  issues: Issue[];
  /** The file's credit (glTF `asset.copyright`), if it has one. */
  credit?: string;
  /** What was measured. */
  stats: {
    triangles: number;
    primitives: number;
    /** Largest texture side found, pixels (0: none, or none it could read). */
    texture: number;
    /** Size along the car (Z), across (X) and up (Y), metres. */
    size: [number, number, number];
    /** Each spec wheel's measured hub and tyre radius (undefined: not found). */
    wheels: Record<string, { hub: [number, number, number]; radius: number } | undefined>;
  };
}

export const errors = (r: Report | Issue[]) => ('issues' in r ? r.issues : r).filter((i) => i.level === 'error');
export const warnings = (r: Report | Issue[]) => ('issues' in r ? r.issues : r).filter((i) => i.level === 'warning');

const translation = (m: Mat4): [number, number, number] => [m[12], m[13], m[14]];
const near = (a: readonly number[], b: readonly number[], tol: number) => a.every((v, i) => Math.abs(v - b[i]) <= tol);
const cm = (v: number) => `${(v * 100).toFixed(1)} cm`;
const at = (p: readonly number[]) => `(${p.map((v) => v.toFixed(3)).join(', ')})`;

/** Checks one level of detail of a car model (`bytes`: the file, for its size). */
export function checkCar(asset: GltfAsset, spec: CarSpecWheels, lod: Lod, bytes?: Uint8Array): Report {
  const issues: Issue[] = [];
  const error = (code: string, message: string) => issues.push({ level: 'error', code, message });
  const warn = (code: string, message: string) => issues.push({ level: 'warning', code, message });
  const world = worldMatrices(asset);
  const byName = new Map<string, number>();
  for (const [i, n] of asset.nodes.entries()) {
    if (byName.has(n.name)) error('duplicate-name', `two nodes are named "${n.name}": names must be unique`);
    byName.set(n.name, i);
  }

  // The root.
  const root = asset.roots.length === 1 ? asset.nodes[asset.roots[0]] : undefined;
  if (!root || root.name !== ROOT)
    error(
      'root',
      `the scene must have one root node named "${ROOT}" (found ${asset.roots.map((r) => `"${asset.nodes[r].name}"`).join(', ') || 'none'})`,
    );
  else if (
    root.matrix ||
    !near(root.translation, [0, 0, 0], ROOT_TOLERANCE) ||
    !near(root.rotation, [0, 0, 0, 1], IDENTITY_TOLERANCE) ||
    !near(root.scale, [1, 1, 1], IDENTITY_TOLERANCE)
  )
    error('root-transform', `"${ROOT}" must sit at the origin with no rotation or scale (apply its transforms)`);
  const rootIndex = root?.name === ROOT ? asset.roots[0] : -1;
  if (!byName.has(BODY)) error('body', `no "${BODY}" node: the car's body must be a node named "${BODY}"`);

  // The wheels: pivots on the spec's hubs, the tyres the spec's size.
  const wheels: Report['stats']['wheels'] = {};
  const suffixes = new Set(spec.wheels.map((w) => w.name.replace(/^wheel_/, '')));
  for (const w of spec.wheels) {
    const i = byName.get(w.name);
    if (i === undefined) {
      error('wheel-missing', `no "${w.name}" node (the spec has a wheel by that name)`);
      wheels[w.name] = undefined;
      continue;
    }
    const node = asset.nodes[i];
    if (node.parent !== rootIndex) error('wheel-parent', `"${w.name}" must be a child of "${ROOT}"`);
    if (
      node.matrix ||
      !near(node.rotation, [0, 0, 0, 1], IDENTITY_TOLERANCE) ||
      !near(node.scale, [1, 1, 1], IDENTITY_TOLERANCE)
    )
      error('wheel-transform', `"${w.name}" must have no rotation or scale: the game turns it (apply its transforms)`);
    const hub = translation(world[i]);
    const radius = tyreRadius(asset, world, i, hub);
    wheels[w.name] = { hub, radius };
    const off = Math.hypot(hub[0] - w.position[0], hub[1] - w.position[1], hub[2] - w.position[2]);
    if (off > HUB_TOLERANCE)
      error(
        'hub',
        `"${w.name}" pivot is ${cm(off)} from the spec's hub ${at(w.position)} (at ${at(hub)})${hubHint(hub, w.position)}`,
      );
    if (radius === 0) error('wheel-mesh', `"${w.name}" has no mesh under it: the tyre and rim must be its children`);
    else if (Math.abs(radius - w.radius) > RADIUS_TOLERANCE)
      error(
        'radius',
        `"${w.name}" tyre radius is ${cm(radius)}, the spec's is ${cm(w.radius)} (within ${cm(RADIUS_TOLERANCE)})`,
      );
  }

  // Names the game reads: no stray wheels or calipers, lamps that face the right way.
  for (const [name, i] of byName) {
    if (name.startsWith('wheel_') && !spec.wheels.some((w) => w.name === name))
      error(
        'wheel-unknown',
        `"${name}" is not one of the spec's wheels (${spec.wheels.map((w) => w.name).join(', ')})`,
      );
    const caliper = CALIPER.exec(name);
    if (name.startsWith('caliper') && (!caliper || !suffixes.has(caliper[1])))
      error('caliper', `"${name}" must be "caliper_" and a wheel's suffix (${[...suffixes].join(', ')})`);
    if (name.startsWith('light_') && !(LIGHTS as readonly string[]).includes(name))
      warn('light-name', `"${name}" is not a lamp the game knows (${LIGHTS.join(', ')}); it is drawn but not lit`);
    if (name.startsWith('light_head_') && world[i] && world[i][10] < 0.5)
      warn('light-forward', `"${name}" shines away from the front: a lamp's +Z is the way it shines`);
  }
  if (byName.has(STEERING_WHEEL) && asset.nodes[byName.get(STEERING_WHEEL)!].mesh === undefined)
    warn('steering-wheel', `"${STEERING_WHEEL}" has no mesh`);

  // Materials by role.
  const names = asset.materials.map((m) => m.name);
  if (!names.includes('paint'))
    warn('paint', 'no "paint" material: the game cannot recolour this car (traffic shares its model)');
  for (const name of new Set(names))
    if (name !== LOADER_DEFAULT && !materialRole(name))
      warn(
        'material-role',
        `material "${name}" has no role (${MATERIAL_ROLES.join(', ')}, or one with a variant: rim_dark); it is drawn as it is`,
      );

  // Size and budgets.
  const stats = measure(asset, world);
  const budget = LOD_BUDGETS[lod];
  const [length, , height] = stats.size;
  if (length < LENGTH_RANGE[0] || length > LENGTH_RANGE[1] || height < HEIGHT_RANGE[0] || height > HEIGHT_RANGE[1])
    error(
      'size',
      `the car is ${length.toFixed(2)} m long and ${height.toFixed(2)} m high: export in metres at scale 1, with +Y up`,
    );
  if (stats.triangles > budget.triangles)
    error('triangles', `${stats.triangles} triangles: LOD${lod}'s budget is ${budget.triangles}`);
  if (stats.primitives > budget.primitives)
    error(
      'primitives',
      `${stats.primitives} primitives (draw calls): LOD${lod}'s budget is ${budget.primitives}; merge meshes that share a material`,
    );
  if (stats.texture > budget.texture)
    error('texture', `a ${stats.texture} px texture: LOD${lod}'s largest is ${budget.texture} px`);
  if (bytes && bytes.byteLength > CAR_BYTES)
    error(
      'bytes',
      `${(bytes.byteLength / 1048576).toFixed(1)} MB: a whole car (all levels) must stay under ${CAR_BYTES / 1048576} MB`,
    );
  // The credit: who made it and under what licence (glTF asset.copyright).
  if (lod === 0 && !asset.copyright)
    warn(
      'credit',
      'no credit: fill in the glTF exporter\'s Copyright field (author and licence, e.g. "Jane Doe, CC BY 4.0"); the game shows it',
    );
  return { issues, credit: asset.copyright, stats: { ...stats, wheels } };
}

/** Checks the levels of one car together: the same node tree, and their total size. */
export function checkSet(levels: { lod: Lod; asset: GltfAsset; bytes?: number }[]): Issue[] {
  const issues: Issue[] = [];
  const sorted = [...levels].sort((a, b) => a.lod - b.lod);
  const tree = (a: GltfAsset) =>
    a.nodes
      .map((n) => `${n.name}<${n.parent >= 0 ? a.nodes[n.parent].name : ''}`)
      .sort()
      .join('\n');
  const first = sorted[0];
  for (const l of sorted.slice(1)) {
    const [a, b] = [tree(first.asset).split('\n'), tree(l.asset).split('\n')];
    const missing = a.filter((x) => !b.includes(x)).map((x) => x.split('<')[0]);
    const extra = b.filter((x) => !a.includes(x)).map((x) => x.split('<')[0]);
    if (missing.length || extra.length)
      issues.push({
        level: 'error',
        code: 'lod-tree',
        message: `LOD${l.lod}'s node tree differs from LOD${first.lod}'s${missing.length ? `: missing ${missing.join(', ')}` : ''}${extra.length ? `; extra ${extra.join(', ')}` : ''} (one set of node matrices poses every level)`,
      });
  }
  const lods = new Set(levels.map((l) => l.lod));
  for (const lod of LODS)
    if (!lods.has(lod))
      issues.push({
        level: 'warning',
        code: 'lod-missing',
        message: `no LOD${lod}: ${lod === 3 ? 'the level before it is drawn out to any distance' : 'the next level is drawn instead'}`,
      });
  const total = levels.reduce((n, l) => n + (l.bytes ?? 0), 0);
  if (total > CAR_BYTES)
    issues.push({
      level: 'error',
      code: 'bytes',
      message: `all levels together are ${(total / 1048576).toFixed(1)} MB: a car must stay under ${CAR_BYTES / 1048576} MB`,
    });
  return issues;
}

/** Why a hub may be off: the usual export mistakes. */
function hubHint(hub: readonly number[], spec: readonly number[]): string {
  if (near(hub, [-spec[0], spec[1], -spec[2]], HUB_TOLERANCE * 2))
    return ': the car faces backwards (in Blender it must face -Y)';
  if (
    near(
      hub,
      spec.map((v) => v * 100),
      1,
    )
  )
    return ': it is in centimetres (export in metres, scale 1)';
  if (
    near(hub, [spec[0], -spec[2], spec[1]], HUB_TOLERANCE * 2) ||
    near(hub, [spec[0], spec[2], -spec[1]], HUB_TOLERANCE * 2)
  )
    return ': up is the wrong axis (export with +Y up)';
  return '';
}

/** The largest distance from the hub across the wheel's axis (X) of the meshes under a wheel. */
function tyreRadius(asset: GltfAsset, world: Mat4[], wheel: number, hub: readonly number[]): number {
  let r = 0;
  const visit = (i: number) => {
    const node = asset.nodes[i];
    if (node.mesh !== undefined) {
      const m = world[i];
      for (const p of asset.meshes[node.mesh].primitives)
        for (let k = 0; k < p.positions.length; k += 3) {
          const [x, y, z] = [p.positions[k], p.positions[k + 1], p.positions[k + 2]];
          const wy = m[1] * x + m[5] * y + m[9] * z + m[13];
          const wz = m[2] * x + m[6] * y + m[10] * z + m[14];
          r = Math.max(r, Math.hypot(wy - hub[1], wz - hub[2]));
        }
    }
    for (const c of node.children) visit(c);
  };
  visit(wheel);
  return r;
}

function measure(asset: GltfAsset, world: Mat4[]): Omit<Report['stats'], 'wheels'> {
  let [triangles, primitives] = [0, 0];
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const [i, node] of asset.nodes.entries()) {
    if (node.mesh === undefined || !world[i]) continue;
    const m = world[i];
    for (const p of asset.meshes[node.mesh].primitives) {
      primitives++;
      triangles += p.indices.length / 3;
      for (let k = 0; k < p.positions.length; k += 3) {
        const [x, y, z] = [p.positions[k], p.positions[k + 1], p.positions[k + 2]];
        const w = [
          m[0] * x + m[4] * y + m[8] * z + m[12],
          m[1] * x + m[5] * y + m[9] * z + m[13],
          m[2] * x + m[6] * y + m[10] * z + m[14],
        ];
        for (let a = 0; a < 3; a++) [lo[a], hi[a]] = [Math.min(lo[a], w[a]), Math.max(hi[a], w[a])];
      }
    }
  }
  const span = (a: number) => (hi[a] >= lo[a] ? hi[a] - lo[a] : 0);
  const texture = Math.max(0, ...asset.images.map((im) => imageSide(im.bytes)));
  return { triangles, primitives, texture, size: [span(2), span(0), span(1)] };
}

/** The larger side of a PNG, JPEG or KTX2 image, pixels (0 when it can't tell). */
export function imageSide(b: Uint8Array): number {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length > 24 && b[0] === 0x89 && b[1] === 0x50) return Math.max(v.getUint32(16), v.getUint32(20));
  if (b.length > 28 && b[0] === 0xab && b[1] === 0x4b && b[2] === 0x54 && b[3] === 0x58)
    return Math.max(v.getUint32(20, true), v.getUint32(24, true));
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    // JPEG: the first start-of-frame marker has the size.
    let o = 2;
    while (o + 9 < b.length) {
      if (b[o] !== 0xff) return 0;
      const marker = b[o + 1];
      const length = v.getUint16(o + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
        return Math.max(v.getUint16(o + 5), v.getUint16(o + 7));
      o += 2 + length;
    }
  }
  return 0;
}
