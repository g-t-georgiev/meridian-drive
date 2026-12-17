import { TELEMETRY_HEADER, TELEMETRY_WHEEL_FIELDS } from '@meridian/physics';
import { describe, expect, test } from 'vite-plus/test';
import { HudControls } from '../src/hud/hud-controls.ts';
import { hudReadout, nextLevel } from '../src/hud/readout.ts';
import type { InputSource } from '../src/input.ts';

const state = (speed: number, rpm: number, gear: number) => {
  const f = new Float32Array(13);
  f.set([speed, rpm, gear], 10);
  return f;
};

/** Telemetry floats: header then per-wheel rows. */
const telemetry = (header: number[], wheels: number[][]) => {
  const f = new Float32Array(TELEMETRY_HEADER + wheels.length * TELEMETRY_WHEEL_FIELDS);
  f.set(header);
  wheels.forEach((w, i) => f.set(w, TELEMETRY_HEADER + i * TELEMETRY_WHEEL_FIELDS));
  return f;
};

const HEADER = [0.8, 0, 2, 1, 0, 1, 0, 0, 900, 7000, 6];

describe('HUD readout', () => {
  test('speed, gear, rpm dial and shift light', () => {
    const r = hudReadout(state(27.8, 6800, 3), telemetry(HEADER, []));
    expect(r.speedKmh).toBe(100);
    expect(r.gear).toBe('3');
    expect(r.rpmFraction).toBeCloseTo((6800 / 7000) * 0.9, 5);
    expect(r.shiftLight).toBe(true);
    expect(r.throttle).toBeCloseTo(0.8);
    // No shift light in top gear, reverse or neutral.
    expect(hudReadout(state(60, 6900, 6), telemetry(HEADER, [])).shiftLight).toBe(false);
    expect(hudReadout(state(-2, 2000, -1), telemetry(HEADER, [])).gear).toBe('R');
    expect(hudReadout(state(0, 900, 0), telemetry(HEADER, [])).gear).toBe('N');
  });

  test('assist levels and activity', () => {
    const r = hudReadout(state(10, 3000, 2), telemetry(HEADER, []));
    expect(r.assists).toEqual([
      { name: 'abs', level: 'high', active: true },
      { name: 'tcs', level: 'low', active: false },
      { name: 'esc', level: 'off', active: false },
    ]);
    expect([0, 1, 2].map((l) => nextLevel(l as 0 | 1 | 2))).toEqual([1, 2, 0]);
  });

  test('per-wheel rows: slip, load, temperatures, wear, surface, sliding and airborne', () => {
    const r = hudReadout(
      state(10, 3000, 2),
      telemetry(HEADER, [
        [0.02, 0.01, 3450, 85.4, 70.2, 0.123, 120, 1, 0],
        [0.3, 0.2, 2000, 0, 0, 0, 0, 1, 5],
        [0, 0, 0, 0, 0, 0, 0, 0, 0],
      ]),
    );
    expect(r.wheels[0]).toMatchObject({
      name: 'FL',
      slipRatio: '0.02',
      slipAngle: '0.6°',
      load: '3.45',
      temp: '85 / 70',
      wear: '12.3 %',
      surface: 'asphalt',
      sliding: false,
      airborne: false,
    });
    expect(r.wheels[1]).toMatchObject({ temp: '–', surface: 'grass', sliding: true });
    expect(r.wheels[2]).toMatchObject({ surface: 'air', airborne: true, sliding: false });
  });
});

describe('HUD controls', () => {
  class Keys implements InputSource {
    down = new Set<string>();
    pads: (Gamepad | null)[] = [];
    isDown(code: string): boolean {
      return this.down.has(code);
    }
    gamepads() {
      return this.pads;
    }
  }

  test('one action per press', () => {
    const keys = new Keys();
    const hud = new HudControls(keys);
    keys.down.add('KeyT');
    expect(hud.sample().toggleOverlay).toBe(true);
    expect(hud.sample().toggleOverlay).toBe(false);
    keys.down.clear();
    hud.sample();
    keys.down.add('Digit3');
    keys.down.add('Digit1');
    expect(hud.sample().cycle.sort()).toEqual(['abs', 'esc']);
    expect(hud.sample().cycle).toEqual([]);
  });

  test('gamepad Y toggles the overlay and X steps every assist', () => {
    const keys = new Keys();
    const hud = new HudControls(keys);
    const buttons = Array.from({ length: 16 }, () => ({ pressed: false, touched: false, value: 0 }));
    keys.pads = [{ connected: true, mapping: 'standard', axes: [0, 0], buttons } as unknown as Gamepad];
    buttons[3].pressed = true;
    buttons[2].pressed = true;
    expect(hud.sample()).toEqual({ toggleOverlay: true, cycle: ['abs', 'tcs', 'esc'] });
  });
});
