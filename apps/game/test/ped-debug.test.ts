import { describe, expect, test } from 'vite-plus/test';
import { mat4 } from '@meridian/render';
import { scareColour, threatLine, toScreen, traitsLine } from '../src/traffic/ped-debug.ts';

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
