import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'vite-plus/test';
import {
  angularVelocityToUe,
  directionToUe,
  inertiaToUe,
  positionFromUe,
  positionToUe,
  quatToUe,
  type V3,
} from '../src/ue-coords.ts';

const vectors = JSON.parse(readFileSync(new URL('../../../crates/coords/vectors.json', import.meta.url), 'utf8')) as {
  vectors: { kind: string; ours: number[]; ue: number[] }[];
};

test('Unreal conversion matches the crates/coords test vectors', () => {
  const convert: Record<string, (v: number[]) => number[]> = {
    position: (v) => positionToUe(v as V3),
    direction: (v) => directionToUe(v as V3),
    angular_velocity: (v) => angularVelocityToUe(v as V3),
    quaternion: (v) => quatToUe(v as [number, number, number, number]),
    inertia: (v) => inertiaToUe(v as V3),
  };
  assert.ok(vectors.vectors.length >= 8);
  for (const t of vectors.vectors) {
    const got = convert[t.kind](t.ours);
    got.forEach((c, i) =>
      assert.ok(Math.abs(c - t.ue[i]) < 1e-9, `${t.kind} ${t.ours.join()}: ${got.join()} vs ${t.ue.join()}`),
    );
  }
  const p: V3 = [12.5, -3, 40000.25];
  positionFromUe(positionToUe(p)).forEach((c, i) => assert.ok(Math.abs(c - p[i]) < 1e-9));
});
