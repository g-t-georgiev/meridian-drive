import { describe, expect, test } from 'vite-plus/test';
import { mat4 } from '@meridian/render';
import { scareColour, threatLine, toScreen, traitsLine } from '../src/traffic/ped-debug.ts';
import { figureRotation, gaitPose } from '../src/traffic/pedestrians.ts';

describe('the pedestrians’ perception overlay', () => {
  test('scare runs green to red', () => {
    expect(scareColour(0)).toBe('rgba(80, 220, 70, 1)');
    expect(scareColour(1)).toBe('rgba(255, 50, 70, 1)');
    expect(scareColour(7)).toBe(scareColour(1));
  });

  test('a threat and traits in a line', () => {
    const t = {
      car: 3,
      seen: true,
      heard: false,
      reacted: true,
      ttc: 1.25,
      miss: 0.5,
      closing: 12,
      margin: 0.8,
      scare: 0.66,
    };
    expect(threatLine(t)).toBe('hit in 1.3 s · scare 0.66 · sees · reacted, 0.8 s to act');
    expect(
      threatLine({ ...t, ttc: Infinity, margin: Infinity, miss: 3.2, seen: false, heard: true, reacted: false }),
    ).toBe('passes 3.2 m off · scare 0.66 · hears · not yet reacted');
    expect(traitsLine({ reaction: 0.4, attentiveness: 0.3, onPhone: true, agility: 0.9, temperament: 0 })).toBe(
      'reacts 0.40 s · attentive 0.30 · on phone · agile 0.90',
    );
  });

  test('to screen: the identity maps clip space to pixels; behind the camera is nothing', () => {
    const m = mat4();
    expect(toScreen(m, 0, 0, 0, 200, 100)).toEqual([100, 50]);
    expect(toScreen(m, 1, 1, 0, 200, 100)).toEqual([200, 0]);
    m[15] = -1;
    expect(toScreen(m, 0, 0, 0, 200, 100)).toBeUndefined();
  });
});

describe('a pedestrian figure’s pose', () => {
  /** Rotates a vector by a quaternion [x, y, z, w]. */
  const rotate = ([x, y, z, w]: number[], [vx, vy, vz]: number[]) => {
    const [tx, ty, tz] = [2 * (y * vz - z * vy), 2 * (z * vx - x * vz), 2 * (x * vy - y * vx)];
    return [vx + w * tx + (y * tz - z * ty), vy + w * ty + (z * tx - x * tz), vz + w * tz + (x * ty - y * tx)];
  };
  const yaw = (a: number) => [Math.sin(a / 2), Math.cos(a / 2)] as const;

  test('upright, its up is up and it faces its heading', () => {
    const [qy, qw] = yaw(Math.PI / 2);
    const q = figureRotation(qy, qw, 0, 0);
    rotate(q, [0, 1, 0]).forEach((v, k) => expect(v).toBeCloseTo([0, 1, 0][k], 9));
    rotate(q, [0, 0, 1]).forEach((v, k) => expect(v).toBeCloseTo([1, 0, 0][k], 9));
  });

  test('lying after a dive, its head points the way it dived and its front faces the ground', () => {
    const [qy, qw] = yaw(Math.PI / 2);
    const q = figureRotation(qy, qw, 1, 0);
    rotate(q, [0, 1, 0]).forEach((v, k) => expect(v).toBeCloseTo([1, 0, 0][k], 9));
    rotate(q, [0, 0, 1]).forEach((v, k) => expect(v).toBeCloseTo([0, -1, 0][k], 9));
  });
});

describe('a pedestrian figure’s gait', () => {
  const over = (gait: Parameters<typeof gaitPose>[0]) =>
    Array.from({ length: 64 }, (_, k) => gaitPose(gait, (k / 64) * 2 * Math.PI));

  test('walking bobs evenly; limping dips and lurches to one side; shaking sways fast and wide', () => {
    const walk = over('walk');
    const limp = over('limp');
    const shake = over('shake');
    // Walking: the same either side.
    const side = (p: { sway: number }[]) => [Math.max(...p.map((q) => q.sway)), -Math.min(...p.map((q) => q.sway))];
    const [l, r] = side(walk);
    expect(l).toBeCloseTo(r, 9);
    // Limping: a dip below the walk's lowest, and more to one side than the other.
    expect(Math.min(...limp.map((p) => p.bob))).toBeLessThan(0);
    const [ll, lr] = side(limp);
    expect(ll).toBeGreaterThan(2 * lr);
    // Shaking: wider than walking, standing (no bob).
    expect(side(shake)[0]).toBeGreaterThan(2 * l);
    expect(shake.every((p) => p.bob === 0)).toBe(true);
    // Rubbing an arm: bent over a little.
    expect(over('rub')[0].lean).toBeGreaterThan(0.1);
  });
});
