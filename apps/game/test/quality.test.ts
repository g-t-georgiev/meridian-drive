import { describe, expect, test } from 'vite-plus/test';
import { FrameRateGovernor, PERF_BUDGETS } from '@meridian/perf';
import { pickQuality, resolutionCap } from '../src/quality.ts';
import { CombinedSource, TouchSource } from '../src/touch.ts';
import type { InputSource } from '../src/input.ts';

describe('quality tiers', () => {
  test('touch screens get the phone tier, others medium, and ?quality= wins', () => {
    expect(pickQuality({ requested: null, touchOnly: true }).tier).toBe('low');
    expect(pickQuality({ requested: null, touchOnly: false }).tier).toBe('medium');
    expect(pickQuality({ requested: 'high', touchOnly: true }).tier).toBe('high');
    expect(pickQuality({ requested: 'ultra', touchOnly: false }).tier).toBe('medium');
    const low = pickQuality({ requested: 'low', touchOnly: false });
    expect(low).toMatchObject({
      msaa: 1,
      fpsCap: 30,
      terrainFar: 2,
      taa: false,
      ao: false,
      liveReflections: false,
      bloom: false,
    });
    expect(low.budget).toBe(PERF_BUDGETS.low);
  });

  test('the render resolution is capped to the tier pixel count', () => {
    expect(resolutionCap(PERF_BUDGETS.low, 1280, 720)).toBe(1);
    expect(resolutionCap(PERF_BUDGETS.low, 2560, 1440)).toBeCloseTo(0.5);
    expect(resolutionCap(PERF_BUDGETS.low, 800, 600)).toBe(1);
  });

  test('the governor lowers the resolution when frames come late and raises it when on time', () => {
    const gov = new FrameRateGovernor(PERF_BUDGETS.low);
    for (let i = 0; i < 200; i++) gov.update(50);
    expect(gov.scale).toBe(PERF_BUDGETS.low.minScale);
    for (let i = 0; i < 2000; i++) gov.update(1000 / 30);
    expect(gov.scale).toBe(1);
    // Desktop tiers don't scale.
    expect(new FrameRateGovernor(PERF_BUDGETS.medium).update(100)).toBe(1);
  });
});

describe('touch controls', () => {
  test('each finger holds one key; sliding moves it; lifting releases it', () => {
    const t = new TouchSource();
    t.press(1, 'ArrowLeft');
    t.press(2, 'ArrowUp');
    expect(t.isDown('ArrowLeft') && t.isDown('ArrowUp')).toBe(true);
    t.move(1, 'ArrowRight');
    expect(t.isDown('ArrowLeft')).toBe(false);
    expect(t.isDown('ArrowRight')).toBe(true);
    t.move(3, 'Space');
    expect(t.isDown('Space')).toBe(false);
    t.move(2, undefined);
    expect(t.isDown('ArrowUp')).toBe(false);
    t.release(1);
    expect(t.isDown('ArrowRight')).toBe(false);
  });

  test('keys from the keyboard and the touch controls combine', () => {
    const keyboard: InputSource = { isDown: (c) => c === 'KeyW', gamepads: () => [] };
    const touch = new TouchSource();
    const both = new CombinedSource(keyboard, touch);
    touch.press(1, 'Space');
    expect(both.isDown('KeyW') && both.isDown('Space')).toBe(true);
    expect(both.isDown('KeyS')).toBe(false);
  });
});
