/**
 * What a race adds to the 3D scene: every gate as its kind looks (an arch, the start/finish
 * banner chequered; a slalom pole; a cone pair), a glowing banner that moves to the next gate, arrows
 * on the road along the route, and the
 * ghost car, drawn see-through (screen-door opacity, `Material.opacity`).
 */
import { writeGlb, type Material } from '@meridian/render';
import { MeshBuilder, type V3 } from '@meridian/world-render';
import { gateKind, type Course, type Gate, type RoutePath } from './course.ts';

const POST = 0.25;
const HEIGHT = 5.2;
const BANNER = 0.9;

const material = (name: string, rgb: V3, emissive: V3 = [0, 0, 0], roughness = 0.6): Material => ({
  name,
  baseColor: [rgb[0], rgb[1], rgb[2], 1],
  metallic: 0,
  roughness,
  emissive,
  clearcoat: 0,
  clearcoatRoughness: 0,
});

/** An oriented box: centre, half sizes along the gate's across / up / along axes. */
function box(m: MeshBuilder, c: V3, across: V3, half: V3): void {
  const up: V3 = [0, 1, 0];
  const along: V3 = [-across[2], 0, across[0]];
  const p = (sx: number, sy: number, sz: number): V3 => [
    c[0] + across[0] * half[0] * sx + along[0] * half[2] * sz,
    c[1] + up[1] * half[1] * sy,
    c[2] + across[2] * half[0] * sx + along[2] * half[2] * sz,
  ];
  m.quad(p(-1, 1, -1), p(-1, 1, 1), p(1, 1, 1), p(1, 1, -1));
  m.quad(p(-1, -1, 1), p(-1, -1, -1), p(1, -1, -1), p(1, -1, 1));
  m.quad(p(-1, -1, 1), p(1, -1, 1), p(1, 1, 1), p(-1, 1, 1));
  m.quad(p(1, -1, -1), p(-1, -1, -1), p(-1, 1, -1), p(1, 1, -1));
  m.quad(p(1, -1, 1), p(1, -1, -1), p(1, 1, -1), p(1, 1, 1));
  m.quad(p(-1, -1, -1), p(-1, -1, 1), p(-1, 1, 1), p(-1, 1, -1));
}

/** The unit vector across a gate (perpendicular to its heading), pointing to the driver's left. */
const acrossOf = (g: Gate): V3 => [Math.cos(g.heading), 0, -Math.sin(g.heading)];

/** A slalom pole's height and a pair cone's, metres. */
const POLE = 3.2;
const CONE = 1.1;

/**
 * Every gate as its kind looks, standing on `ground`:
 *
 * - checkpoint: an arch, its banner white (the finish chequered);
 * - bonus: an arch with a gold banner;
 * - sector: nothing (it only splits the time);
 * - slalom: a pole with a flag pointing to the side to pass on, blue to the left, red to the right;
 * - pair: two orange cones.
 */
export function gatesGlb(course: Course, ground: (x: number, z: number) => number): Uint8Array {
  const [posts, banners, chequer, gold, blue, red, cones] = Array.from({ length: 7 }, () => new MeshBuilder());
  course.gates.forEach((g, i) => {
    const across = acrossOf(g);
    const kind = gateKind(g);
    if (kind === 'sector') return;
    if (kind === 'slalom') {
      const y = ground(g.at[0], g.at[1]);
      const s = g.side === 'left' ? 1 : -1;
      const paint = s > 0 ? blue : red;
      box(paint, [g.at[0], y + POLE / 2 - 0.3, g.at[1]], across, [0.12, POLE / 2 + 0.3, 0.12]);
      const flag: V3 = [g.at[0] + across[0] * s * 0.6, y + POLE - 0.35, g.at[1] + across[2] * s * 0.6];
      box(paint, flag, across, [0.5, 0.3, 0.03]);
      return;
    }
    const half = g.width / 2;
    if (kind === 'pair') {
      for (const s of [-1, 1]) {
        const [x, z] = [g.at[0] + across[0] * half * s, g.at[1] + across[2] * half * s];
        const y = ground(x, z);
        box(cones, [x, y + CONE / 2, z], across, [0.25, CONE / 2, 0.25]);
        box(cones, [x, y + CONE + 0.1, z], across, [0.12, 0.1, 0.12]);
      }
      return;
    }
    let top = -Infinity;
    for (const s of [-1, 1]) {
      const [x, z] = [g.at[0] + across[0] * half * s, g.at[1] + across[2] * half * s];
      const y = ground(x, z);
      top = Math.max(top, y + HEIGHT);
      box(posts, [x, y + HEIGHT / 2 - 0.5, z], across, [POST, HEIGHT / 2 + 0.5, POST]);
    }
    const finish = course.kind === 'circuit' ? i === 0 : i === course.gates.length - 1;
    const centre: V3 = [g.at[0], top - BANNER / 2, g.at[1]];
    if (!finish) box(kind === 'bonus' ? gold : banners, centre, across, [half, BANNER / 2, 0.08]);
    else {
      // Chequered: alternating squares along the banner.
      const n = Math.max(2, Math.round(g.width / BANNER));
      for (let k = 0; k < n; k++)
        for (let row = 0; row < 2; row++) {
          const off = -half + (k + 0.5) * (g.width / n);
          const c: V3 = [
            centre[0] + across[0] * off,
            centre[1] + (row - 0.5) * (BANNER / 2),
            centre[2] + across[2] * off,
          ];
          box((k + row) % 2 ? chequer : banners, c, across, [g.width / n / 2, BANNER / 4, 0.08]);
        }
    }
  });
  const prims = [posts, banners, chequer, gold, blue, red, cones].flatMap((m, k) => (m.empty ? [] : [m.primitive(k)]));
  return writeGlb({ name: 'gates', mesh: { name: 'gates', primitives: prims } }, [
    material('post', [0.75, 0.76, 0.78], [0, 0, 0], 0.4),
    material('banner', [0.95, 0.95, 0.95], [0.25, 0.25, 0.25]),
    material('chequer', [0.05, 0.05, 0.05]),
    material('bonus', [0.95, 0.7, 0.12], [0.9, 0.55, 0.05], 0.35),
    material('slalom-left', [0.1, 0.3, 0.95], [0.05, 0.15, 0.6], 0.4),
    material('slalom-right', [0.95, 0.12, 0.1], [0.6, 0.05, 0.03], 0.4),
    material('cone', [1, 0.42, 0.05], [0.5, 0.18, 0], 0.5),
  ]);
}

/**
 * Where the next-gate marker stands for a gate, and how wide: under an arch's banner; for a
 * slalom gate over its passing side; for a cone pair low between the cones.
 */
export function markerPlace(g: Gate): { at: [number, number]; width: number; lift: number } {
  const kind = gateKind(g);
  if (kind === 'slalom') {
    const s = g.side === 'left' ? 1 : -1;
    const a = acrossOf(g);
    const off = (Math.min(g.width, 8) / 2) * s;
    return {
      at: [g.at[0] + a[0] * off, g.at[1] + a[2] * off],
      width: Math.min(g.width, 8),
      lift: POLE - HEIGHT + BANNER,
    };
  }
  if (kind === 'pair') return { at: g.at, width: g.width, lift: CONE + 0.6 - HEIGHT + BANNER + 0.35 };
  return { at: g.at, width: g.width, lift: 0 };
}

/**
 * The next-gate marker: a glowing banner under the arch's, at the origin facing +Z with
 * the given width (posed at each gate by its matrix).
 */
export function nextGateGlb(width: number): Uint8Array {
  const m = new MeshBuilder();
  box(m, [0, HEIGHT - BANNER - 0.35, 0], [1, 0, 0], [width / 2, 0.2, 0.06]);
  return writeGlb({ name: 'next-gate', mesh: { name: 'next-gate', primitives: [m.primitive(0)] } }, [
    material('next', [0.1, 0.4, 0.2], [0.4, 3.2, 1.2]),
  ]);
}

/** Metres between the arrows on the road, on straights and in bends. */
const ARROW_EVERY = 25;
const ARROW_BEND = 10;
/** A bend for the arrows: the route turns this much over 20 m either side, radians. */
const BEND = 0.35;
/** Ground further than this from the road's own height is not the road (a deck over it), metres. */
const ARROW_NEAR = 3;

/** Glowing chevrons lying on the road along a route, pointing the way to go, closer together in bends. */
export function routeArrowsGlb(route: RoutePath, ground: (x: number, z: number) => number): Uint8Array {
  const m = new MeshBuilder();
  const heightAt = (s: number) => {
    let k = 0;
    while (k < route.stations.length - 2 && route.stations[k + 1] < s) k++;
    const span = route.stations[k + 1] - route.stations[k] || 1;
    const t = Math.max(0, Math.min(1, (s - route.stations[k]) / span));
    return route.heights[k] + (route.heights[k + 1] - route.heights[k]) * t;
  };
  for (let s = 20; s < route.length - 5; s += route.turnAt(s) > BEND ? ARROW_BEND : ARROW_EVERY) {
    const { at, dir } = route.at(s);
    const own = heightAt(s);
    // A point `f` metres on and `l` metres to the left, just above the road.
    const p = (f: number, l: number): V3 => {
      const [x, z] = [at[0] + dir[0] * f + dir[1] * l, at[1] + dir[1] * f - dir[0] * l];
      const g = ground(x, z);
      return [x, (Math.abs(g - own) < ARROW_NEAR ? g : own) + 0.07, z];
    };
    // Two arms from the tip, back and out; long, because the driver sees them almost edge on.
    m.quad(p(3.5, 0), p(0, 1.8), p(-2.5, 1.8), p(1, 0));
    m.quad(p(1, 0), p(-2.5, -1.8), p(0, -1.8), p(3.5, 0));
  }
  return writeGlb({ name: 'route', mesh: { name: 'route', primitives: m.empty ? [] : [m.primitive(0)] } }, [
    material('route', [0.02, 0.35, 0.12], [0.02, 0.85, 0.25]),
  ]);
}

/** How see-through the ghost car is drawn. */
export const GHOST_OPACITY = 0.4;
