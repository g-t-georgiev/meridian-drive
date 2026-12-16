/**
 * What a race adds to the 3D scene: an arch over every gate (two posts and a banner; the
 * start/finish banner chequered), a glowing banner that moves to the next gate, and the
 * ghost car, drawn see-through (screen-door opacity, `Material.opacity`).
 */
import { writeGlb, type Material } from '@meridian/render';
import { MeshBuilder, type V3 } from '@meridian/world-render';
import type { Course, Gate } from './course.ts';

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

/** The unit vector across a gate (perpendicular to its heading). */
const acrossOf = (g: Gate): V3 => [Math.cos(g.heading), 0, -Math.sin(g.heading)];

/** Every gate's arch, standing on `ground`. */
export function gatesGlb(course: Course, ground: (x: number, z: number) => number): Uint8Array {
  const [posts, banners, chequer] = [new MeshBuilder(), new MeshBuilder(), new MeshBuilder()];
  course.gates.forEach((g, i) => {
    const across = acrossOf(g);
    const half = g.width / 2;
    let top = -Infinity;
    for (const s of [-1, 1]) {
      const [x, z] = [g.at[0] + across[0] * half * s, g.at[1] + across[2] * half * s];
      const y = ground(x, z);
      top = Math.max(top, y + HEIGHT);
      box(posts, [x, y + HEIGHT / 2 - 0.5, z], across, [POST, HEIGHT / 2 + 0.5, POST]);
    }
    const finish = course.kind === 'circuit' ? i === 0 : i === course.gates.length - 1;
    const centre: V3 = [g.at[0], top - BANNER / 2, g.at[1]];
    if (!finish) box(banners, centre, across, [half, BANNER / 2, 0.08]);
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
  const prims = [posts, banners, chequer].flatMap((m, k) => (m.empty ? [] : [m.primitive(k)]));
  return writeGlb({ name: 'gates', mesh: { name: 'gates', primitives: prims } }, [
    material('post', [0.75, 0.76, 0.78], [0, 0, 0], 0.4),
    material('banner', [0.95, 0.95, 0.95], [0.25, 0.25, 0.25]),
    material('chequer', [0.05, 0.05, 0.05]),
  ]);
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

/** How see-through the ghost car is drawn. */
export const GHOST_OPACITY = 0.4;
