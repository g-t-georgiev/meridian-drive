import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import { test } from 'vite-plus/test';
import { importWorld } from '../src/importer.ts';
import { LocalProjection } from '../src/projection.ts';
import {
  angularVelocityToUe,
  directionToUe,
  positionFromUe,
  positionToUe,
  quatToUe,
  type V3,
} from '../src/ue-coords.ts';
import { exportUnreal } from '../src/ue-export.ts';

const origin = { lat: 34.05, lon: -118.25 };
const proj = new LocalProjection(origin);

test('landscape pixels land where the terrain is, in Unreal world space', () => {
  // A plane tilted both ways: up 1 m per 10 m east, 1 m per 20 m south.
  const ground = (x: number, z: number) => 100 + x / 10 + z / 20;
  const elevation = {
    heightAt: (p: { lat: number; lon: number }) => {
      const q = proj.project(p);
      return ground(q.x, q.z);
    },
  };
  const r = importWorld(
    { elements: [] },
    { name: 'T', origin, halfSize: 512, elevation, elevationLabel: 's', osmLabel: 'f' },
  );
  const ue = exportUnreal(r, elevation);
  const hm = ue.manifest.heightmap;
  const png = PNG.sync.read(ue.heightmap, { skipRescale: true } as never);
  const samples = png.data as unknown as Uint16Array;
  const { landscapeLocation: loc, landscapeScale: scale } = hm;
  assert.deepEqual([loc.x, loc.y], [hm.extent.minX, hm.extent.minY], 'location is the min corner');
  for (const [c, row] of [
    [0, 0],
    [hm.size - 1, 0],
    [0, hm.size - 1],
    [hm.size - 1, hm.size - 1],
    [500, 300],
  ]) {
    // How Unreal places a landscape vertex: columns along +X, rows along +Y, 16-bit height
    // centred on the actor (32768) with 128 values per unit of Z scale.
    const value = samples[(row * png.width + c) * 4];
    const world: V3 = [loc.x + c * scale.x, loc.y + row * scale.y, loc.z + ((value - 32768) * scale.z) / 128];
    const [x, y, z] = positionFromUe(world);
    assert.ok(Math.abs(y - ground(x, z)) < 0.05, `pixel (${c}, ${row}): ${y} m vs ground ${ground(x, z)} m`);
  }
  // Pixel (0, 0) is the north-east corner: Unreal min X is our min z (north), min Y our max x (east).
  const [x0, , z0] = positionFromUe([loc.x, loc.y, 0]);
  assert.ok(
    Math.abs(z0 - r.manifest.bounds.minZ) < 0.01 && Math.abs(x0 - r.manifest.bounds.maxX) < 0.01,
    `${x0}, ${z0}`,
  );
});

/** q v q*, as Unreal's FQuat::RotateVector does it. */
const rotate = (q: number[], v: V3): V3 => {
  const [x, y, z, w] = q;
  const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const t = cross([x, y, z], v).map((c) => 2 * c) as V3;
  const u = cross([x, y, z], t);
  return [0, 1, 2].map((i) => v[i] + w * t[i] + u[i]) as V3;
};
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const close = (a: number[], b: number[], eps = 1e-9) =>
  a.forEach((c, i) => assert.ok(Math.abs(c - b[i]) < eps, `${a.join()} vs ${b.join()}`));

test('rotations and angular velocity survive the handedness flip', () => {
  const s = Math.sin(0.45);
  const q = [0.267 * s, 0.534 * s, 0.802 * s, Math.cos(0.45)];
  const v: V3 = [0.4, -1.3, 2.2];
  close(directionToUe(rotate(q, v)), rotate(quatToUe(q as [number, number, number, number]), directionToUe(v)));
  // Velocity of a point on a spinning body, v = w x r, agrees in both frames (cm/s).
  const w: V3 = [0.5, -2, 3];
  const r: V3 = [1.2, 0.3, -0.7];
  close(positionToUe(cross(w, r)), cross(angularVelocityToUe(w), positionToUe(r)), 1e-9);
  // Yawing left about our +Y is a negative yaw about Unreal +Z.
  const yaw = quatToUe([0, Math.sin(0.25), 0, Math.cos(0.25)]);
  assert.ok(yaw[2] < 0 && Math.abs(yaw[0]) < 1e-12 && Math.abs(yaw[1]) < 1e-12);
});
