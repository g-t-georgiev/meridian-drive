import { describe, expect, test } from 'vite-plus/test';
import { onRoad, rescueSpot, Trail } from '../src/rescue.ts';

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

  test('without a trail, never the wrong way along a one-way road', () => {
    // Fell past x = 100: the way back is towards -x, against the traffic of a one-way road.
    const at = (z: number): [number, number, number][] => [
      [0, 10, z],
      [100, 10, z],
    ];
    const oneWay = { ...road, lanesBackward: 0 };
    const twoWay = { ...road, points: at(60) };
    const spot = rescueSpot([110, 0], [oneWay, twoWay], () => 10);
    expect(spot.position[2]).toBe(60);
    expect(Math.sin(spot.yaw)).toBeCloseTo(-1);
    // A one-way road leading away from the drop is fine.
    const inbound = { ...oneWay, points: at(0).reverse() };
    expect(rescueSpot([110, 0], [inbound, twoWay], () => 10).position[2]).toBe(0);
  });
});
