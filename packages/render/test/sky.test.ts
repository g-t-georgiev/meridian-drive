import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import {
  MAX_SOFTBOXES,
  normalize,
  packSky,
  SKY_FLOATS,
  skyRadiance,
  softboxAxes,
  type SkyParams,
} from '../src/index.ts';

const studio: SkyParams = {
  zenith: [0.3, 0.3, 0.3],
  horizon: [0.25, 0.25, 0.25],
  ground: [0.1, 0.1, 0.1],
  sunDirection: [0, 1, 0],
  sunColor: [0, 0, 0],
  softboxes: [{ direction: [0, 0.25, 1], halfWidth: 0.5, halfHeight: 0.2, radiance: [4, 4, 4] }],
};

test('a softbox lights its rectangle of sky, in reflections only', () => {
  const centre = normalize([0, 0.25, 1]);
  assert.ok(skyRadiance(centre, studio, true)[0] > 4);
  // Without softboxes (the visible sky), the gradient alone.
  assert.ok(skyRadiance(centre, studio, false)[0] < 0.3);
  // Beside it (tan 0.8 off its centre: past its half-width of 0.5), dark.
  const beside = normalize([0.8, 0.25, 1]);
  assert.ok(skyRadiance(beside, studio, true)[0] < 0.3);
  // Behind (facing away), nothing.
  assert.ok(skyRadiance(normalize([0, 0.25, -1]), studio, true)[0] < 0.3);
});

test("a softbox's axes are orthonormal, its height running up (or along +z overhead)", () => {
  const side = softboxAxes({ direction: [1, 0, 0], halfWidth: 1, halfHeight: 1, radiance: [1, 1, 1] });
  assert.deepEqual(
    side.up.map((x) => Math.round(x * 1e6) / 1e6 + 0),
    [0, 1, 0],
  );
  const overhead = softboxAxes({ direction: [0, 1, 0], halfWidth: 1, halfHeight: 1, radiance: [1, 1, 1] });
  assert.ok(Math.abs(overhead.up[2]) > 0.99);
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  for (const { n, right, up } of [side, overhead]) {
    assert.ok(Math.abs(dot(n, right)) < 1e-9 && Math.abs(dot(n, up)) < 1e-9 && Math.abs(dot(right, up)) < 1e-9);
  }
});

test("the sun's aureole brightens the sky around it, not below the horizon", () => {
  const day: SkyParams = { ...studio, sunDirection: normalize([0, 0.3, 1]), sunColor: [3, 3, 3], softboxes: [] };
  const toward = skyRadiance(normalize([0, 0.3, 1]), day, true)[0];
  const away = skyRadiance(normalize([0, 0.3, -1]), day, true)[0];
  assert.ok(toward > away + 0.1);
  assert.ok(Math.abs(skyRadiance([0, -1, 0], day, true)[0] - 0.1) < 1e-9);
});

test('packSky lays out the uniform as the WGSL struct reads it', () => {
  const many = Array.from({ length: MAX_SOFTBOXES + 2 }, () => studio.softboxes![0]);
  const data = packSky({ ...studio, softboxes: many });
  assert.equal(data.length, SKY_FLOATS);
  assert.equal(data[20], MAX_SOFTBOXES);
  // The first box: its normal and half-width, then right and half-height, up, radiance.
  const n = normalize([0, 0.25, 1]);
  assert.ok(Math.abs(data[24 + 2] - n[2]) < 1e-6);
  assert.equal(data[24 + 3], 0.5);
  assert.ok(Math.abs(data[24 + 7] - 0.2) < 1e-6);
  assert.equal(data[24 + 12], 4);
});
