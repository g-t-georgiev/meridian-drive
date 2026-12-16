/**
 * The placeholder car as a .glb, built to the asset naming contract so the real model can
 * drop in later: a root at the car's origin (centre of mass), `body`, `wheel_FL/FR/RL/RR`
 * nodes at the hub centres, `light_head_L/R` and `light_tail_L/R`. Frame: Y up, +Z
 * forward, +X left. Wheel positions match crates/vehicle/cars/sample-coupe.json.
 * The tyres carry a generated tread normal map, so the textured path is always exercised.
 */
import { writeGlb, type WriterNode } from './glb-writer.ts';
import type { Material } from './gltf.ts';
import { treadNormalMapPng } from './procedural-textures.ts';
import { box, wheel } from './shapes.ts';

const M = { paint: 0, glass: 1, tyre: 2, rim: 3, head: 4, tail: 5, trim: 6 };

export const PLACEHOLDER_MATERIALS: Material[] = [
  {
    name: 'paint',
    baseColor: [0.55, 0.03, 0.02, 1],
    metallic: 0.4,
    roughness: 0.35,
    emissive: [0, 0, 0],
    clearcoat: 1,
    clearcoatRoughness: 0.04,
  },
  {
    name: 'glass',
    baseColor: [0.02, 0.025, 0.03, 1],
    metallic: 0,
    roughness: 0.05,
    emissive: [0, 0, 0],
    clearcoat: 0,
    clearcoatRoughness: 0,
  },
  {
    name: 'tyre',
    baseColor: [0.03, 0.03, 0.03, 1],
    metallic: 0,
    roughness: 0.85,
    emissive: [0, 0, 0],
    clearcoat: 0,
    clearcoatRoughness: 0,
    normalTexture: { index: 0 },
    normalScale: 1,
  },
  {
    name: 'rim',
    baseColor: [0.75, 0.75, 0.78, 1],
    metallic: 1,
    roughness: 0.25,
    emissive: [0, 0, 0],
    clearcoat: 0,
    clearcoatRoughness: 0,
  },
  {
    name: 'light_head',
    baseColor: [1, 1, 1, 1],
    metallic: 0,
    roughness: 0.1,
    emissive: [4, 4, 3.6],
    clearcoat: 0,
    clearcoatRoughness: 0,
  },
  {
    name: 'light_tail',
    baseColor: [0.5, 0, 0, 1],
    metallic: 0,
    roughness: 0.2,
    emissive: [2.5, 0.05, 0.02],
    clearcoat: 0,
    clearcoatRoughness: 0,
  },
  {
    name: 'trim',
    baseColor: [0.04, 0.04, 0.045, 1],
    metallic: 0,
    roughness: 0.5,
    emissive: [0, 0, 0],
    clearcoat: 0,
    clearcoatRoughness: 0,
  },
];

const WHEELS: { name: string; pos: [number, number, number]; radius: number }[] = [
  { name: 'wheel_FL', pos: [0.78, -0.2, 1.32], radius: 0.33 },
  { name: 'wheel_FR', pos: [-0.78, -0.2, 1.32], radius: 0.33 },
  { name: 'wheel_RL', pos: [0.8, -0.2, -1.38], radius: 0.34 },
  { name: 'wheel_RR', pos: [-0.8, -0.2, -1.38], radius: 0.34 },
];

export function placeholderCarGlb(): Uint8Array {
  const body: WriterNode = {
    name: 'body',
    mesh: {
      name: 'body',
      primitives: [
        box(0, 0.12, 0.05, 0.9, 0.28, 2.2, M.paint), // lower body
        box(0, 0.12, 1.85, 0.86, 0.22, 0.4, M.paint), // nose
        box(0, 0.5, -0.25, 0.74, 0.2, 1.05, M.glass), // cabin glass
        box(0, 0.71, -0.3, 0.7, 0.02, 0.85, M.paint), // roof
        box(0, -0.13, 0.05, 0.92, 0.05, 2.15, M.trim), // sills
        box(0, 0.28, -2.18, 0.8, 0.04, 0.1, M.trim), // spoiler lip
      ],
    },
  };
  const lights: WriterNode[] = [
    {
      name: 'light_head_L',
      mesh: { name: 'light_head_L', primitives: [box(0.6, 0.2, 2.25, 0.18, 0.05, 0.02, M.head)] },
    },
    {
      name: 'light_head_R',
      mesh: { name: 'light_head_R', primitives: [box(-0.6, 0.2, 2.25, 0.18, 0.05, 0.02, M.head)] },
    },
    {
      name: 'light_tail_L',
      mesh: { name: 'light_tail_L', primitives: [box(0.62, 0.25, -2.21, 0.2, 0.04, 0.02, M.tail)] },
    },
    {
      name: 'light_tail_R',
      mesh: { name: 'light_tail_R', primitives: [box(-0.62, 0.25, -2.21, 0.2, 0.04, 0.02, M.tail)] },
    },
  ];
  const wheels: WriterNode[] = WHEELS.map((w) => ({
    name: w.name,
    translation: w.pos,
    mesh: { name: w.name, primitives: wheel(w.radius, 0.235, M.tyre, M.rim, w.pos[0] > 0 ? 1 : -1) },
  }));
  return writeGlb({ name: 'car', children: [body, ...lights, ...wheels] }, PLACEHOLDER_MATERIALS, [
    { image: treadNormalMapPng(), mimeType: 'image/png' },
  ]);
}
