/**
 * A car template from a car spec: the node tree of the asset contract with everything where
 * the spec puts it, to import into Blender (File → Import → glTF) and model over. `chassis` at
 * the origin, a box `body` the size of a car on those wheels, each `wheel_XX` at its hub with
 * a tyre of the spec's radius, the four lamps, and one material per role. It passes
 * `car-check` as LOD0 (its tests check that), so whatever is modelled over it starts right.
 */
import {
  box,
  GENERATED_CREDIT,
  wheel,
  writeGlb,
  type Material,
  type WriterNode,
  type WriterPrimitive,
} from '@meridian/render';
import { BODY, MATERIAL_ROLES, ROOT, type MaterialRole } from './contract.ts';
import type { CarSpecWheels } from './check.ts';

/** Template colours per role (linear RGB): plain, so the model's own materials stand out. */
const COLOURS: Record<MaterialRole, [number, number, number]> = {
  paint: [0.5, 0.5, 0.52],
  glass: [0.05, 0.07, 0.08],
  tyre: [0.03, 0.03, 0.03],
  rim: [0.6, 0.6, 0.6],
  light_head: [1, 1, 0.95],
  light_tail: [0.6, 0, 0],
  trim: [0.04, 0.04, 0.04],
  chrome: [0.9, 0.9, 0.9],
  light: [1, 0.6, 0.1],
};

const material = (role: MaterialRole): Material => ({
  name: role,
  baseColor: [...COLOURS[role], role === 'glass' ? 0.4 : 1],
  metallic: role === 'chrome' || role === 'rim' ? 1 : 0,
  roughness: role === 'chrome' ? 0.1 : 0.6,
  emissive:
    role === 'light_head'
      ? [1, 1, 0.95]
      : role === 'light_tail'
        ? [0.6, 0, 0]
        : role === 'light'
          ? [1, 0.6, 0.1]
          : [0, 0, 0],
  clearcoat: role === 'paint' ? 1 : 0,
  clearcoatRoughness: 0.05,
  opacity: role === 'glass' ? 0.4 : undefined,
});

/** Front and rear overhangs past the axles, metres (a typical car's). */
const OVERHANG = { front: 0.95, rear: 0.9 };

/** The template's .glb for a spec. */
export function carTemplateGlb(spec: CarSpecWheels): Uint8Array {
  const m = (role: MaterialRole) => MATERIAL_ROLES.indexOf(role);
  const zs = spec.wheels.map((w) => w.position[2]);
  const xs = spec.wheels.map((w) => Math.abs(w.position[0]));
  const radius = Math.max(...spec.wheels.map((w) => w.radius));
  const ground = Math.min(...spec.wheels.map((w) => w.position[1] - w.radius));
  const [front, rear] = [Math.max(...zs) + OVERHANG.front, Math.min(...zs) - OVERHANG.rear];
  const halfWidth = Math.max(...xs) + 0.12;
  // A plain box from just above the ground to roof height, and a cabin on top.
  const sill = ground + 0.18;
  const belt = ground + radius * 2 + 0.15;
  const roof = belt + 0.45;
  const mid = (front + rear) / 2;
  const half = (front - rear) / 2;
  const bodyParts: WriterPrimitive[] = [
    box(0, (sill + belt) / 2, mid, halfWidth, (belt - sill) / 2, half, m('paint')),
    box(0, (belt + roof) / 2, mid - half * 0.15, halfWidth * 0.85, (roof - belt) / 2, half * 0.45, m('glass')),
  ];
  const lamp = (name: string, side: 1 | -1, front_: boolean): WriterNode => ({
    name,
    translation: [side * (halfWidth - 0.2), belt - 0.15, front_ ? front : rear],
    mesh: {
      name,
      primitives: [box(0, 0, 0, 0.15, 0.04, 0.02, m(front_ ? 'light_head' : 'light_tail'))],
    },
  });
  const wheels: WriterNode[] = spec.wheels.map((w) => ({
    name: w.name,
    translation: [...w.position],
    mesh: {
      name: `${w.name}_tyre`,
      primitives: wheel(w.radius, 0.24, m('tyre'), m('rim'), w.position[0] >= 0 ? 1 : -1),
    },
  }));
  const root: WriterNode = {
    name: ROOT,
    children: [
      { name: BODY, mesh: { name: BODY, primitives: bodyParts } },
      ...wheels,
      lamp('light_head_L', 1, true),
      lamp('light_head_R', -1, true),
      lamp('light_tail_L', 1, false),
      lamp('light_tail_R', -1, false),
    ],
  };
  // The template's credit is the generated one: replace it with yours when you export.
  return writeGlb(root, MATERIAL_ROLES.map(material), [], { copyright: GENERATED_CREDIT });
}
