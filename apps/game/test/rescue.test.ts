import { describe, expect, test } from 'vite-plus/test';
import { onRoad, Trail } from '../src/rescue.ts';

const road = {
  tunnel: false,
  lanesForward: 1,
  lanesBackward: 1,
  laneWidth: 3.5,
  points: [
    [0, 10, 0],
    [100, 10, 0],
  ] as [number, number, number][],
};

describe('rescue', () => {
  test('only the roadway counts as a road, at its own height', () => {
    expect(onRoad([road], 50, 10.6, 3)).toBe(true);
    expect(onRoad([road], 50, 10.6, 5)).toBe(false);
    // Past its end, and under it (a bridge).
    expect(onRoad([road], 110, 10.6, 0)).toBe(false);
    expect(onRoad([road], 50, 4, 0)).toBe(false);
    expect(onRoad([{ ...road, tunnel: true }], 50, 10.6, 0)).toBe(false);
  });

  test('the car goes back 20 m before the last place it was on a road, as it was driving there', () => {
    const trail = new Trail();
    expect(trail.spot(() => false)).toBeUndefined();
    for (let x = 0; x <= 60; x++) trail.add({ x, z: 2, yaw: 1.5 });
    expect(trail.spot(() => false)).toEqual({ x: 40, z: 2, yaw: 1.5 });
    // Further back when a car is in the way there.
    expect(trail.spot((x) => x > 30)).toEqual({ x: 30, z: 2, yaw: 1.5 });
    trail.clear();
    trail.add({ x: 5, z: 2, yaw: 0 });
    expect(trail.spot(() => false)).toEqual({ x: 5, z: 2, yaw: 0 });
  });
});
