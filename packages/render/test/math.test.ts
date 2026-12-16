import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { invert, lookAt, mat4, multiply, perspective, transformPoint, type Vec3 } from '../src/index.ts';

const close = (a: Vec3, b: Vec3) => a.every((v, i) => Math.abs(v - b[i]) < 1e-4);

test('perspective maps near to depth 0 and far to 1 (WebGPU clip space)', () => {
  const p = perspective(mat4(), Math.PI / 2, 1, 1, 100);
  assert.ok(Math.abs(transformPoint(p, [0, 0, -1])[2]) < 1e-6);
  assert.ok(Math.abs(transformPoint(p, [0, 0, -100])[2] - 1) < 1e-5);
});

test('lookAt puts the target in front of the camera', () => {
  const v = lookAt(mat4(), [0, 2, 10], [0, 2, 0], [0, 1, 0]);
  assert.ok(close(transformPoint(v, [0, 2, 0]), [0, 0, -10]));
});

test('a matrix times its inverse is the identity', () => {
  const v = lookAt(mat4(), [3, 4, 5], [0, 1, 0], [0, 1, 0]);
  const i = invert(mat4(), v)!;
  const id = multiply(mat4(), v, i);
  for (let k = 0; k < 16; k++) assert.ok(Math.abs(id[k] - (k % 5 === 0 ? 1 : 0)) < 1e-5);
});
