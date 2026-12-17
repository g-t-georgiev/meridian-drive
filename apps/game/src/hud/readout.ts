/**
 * What the HUD shows, computed from the car's `car_state` and `car_telemetry` floats:
 * plain data with no DOM, so it can be tested and drawn by any view.
 */
import { decodeTelemetry, type AssistLevel, type CarTelemetryData } from '@meridian/physics';

export const ASSISTS = ['abs', 'tcs', 'esc'] as const;
export type AssistName = (typeof ASSISTS)[number];
const LEVEL_NAMES = ['off', 'low', 'high'] as const;

/** Off → low → high → off. */
export function nextLevel(level: AssistLevel): AssistLevel {
  return ((level + 1) % 3) as AssistLevel;
}

/** Surface ids (vehicle::Surface) as short names. */
const SURFACES = [
  'asphalt',
  'concrete',
  'cobbles',
  'gravel',
  'dirt',
  'grass',
  'sand',
  'snow',
  'ice',
  'kerb',
  'forest floor',
];

export interface WheelRow {
  name: string;
  slipRatio: string;
  /** Degrees. */
  slipAngle: string;
  /** kN */
  load: string;
  /** Tread surface / carcass, °C. */
  temp: string;
  /** Percent of the tread gone. */
  wear: string;
  surface: string;
  /** Sliding: |slip ratio| > 0.15 or |slip angle| > 8°. */
  sliding: boolean;
  airborne: boolean;
}

export interface HudReadout {
  speedKmh: number;
  gear: string;
  rpm: number;
  /** Rpm as a share of the dial (redline at 90 %). */
  rpmFraction: number;
  redlineFraction: number;
  /** Within 5 % of redline: shift now. */
  shiftLight: boolean;
  throttle: number;
  brake: number;
  assists: { name: AssistName; level: (typeof LEVEL_NAMES)[number]; active: boolean }[];
  wheels: WheelRow[];
}

const WHEEL_NAMES = ['FL', 'FR', 'RL', 'RR'];
const DIAL_REDLINE = 0.9;

export function hudReadout(state: Float32Array, telemetry: Float32Array): HudReadout {
  const t: CarTelemetryData = decodeTelemetry(telemetry);
  const [speed, rpm, gear] = [state[10] ?? 0, state[11] ?? 0, state[12] ?? 0];
  const redline = t.redlineRpm > 0 ? t.redlineRpm : 7000;
  return {
    speedKmh: Math.round(Math.abs(speed) * 3.6),
    gear: gear < 0 ? 'R' : gear === 0 ? 'N' : String(gear),
    rpm: Math.round(rpm),
    rpmFraction: Math.min(1, Math.max(0, (rpm / redline) * DIAL_REDLINE)),
    redlineFraction: DIAL_REDLINE,
    shiftLight: gear > 0 && gear < t.gears && rpm >= redline * 0.95,
    throttle: t.throttle ?? 0,
    brake: t.brake ?? 0,
    assists: ASSISTS.map((name) => ({
      name,
      level: LEVEL_NAMES[t.assists[name]] ?? 'off',
      active: t.active[name],
    })),
    wheels: t.wheels.map((w, i) => {
      const deg = (w.slipAngle * 180) / Math.PI;
      return {
        name: WHEEL_NAMES[i] ?? `W${i + 1}`,
        slipRatio: w.slipRatio.toFixed(2),
        slipAngle: `${deg.toFixed(1)}°`,
        load: (w.load / 1000).toFixed(2),
        temp: w.surfaceTemp === 0 && w.coreTemp === 0 ? '–' : `${w.surfaceTemp.toFixed(0)} / ${w.coreTemp.toFixed(0)}`,
        wear: `${(w.wear * 100).toFixed(1)} %`,
        surface: w.inContact ? (SURFACES[w.surface] ?? `#${w.surface}`) : 'air',
        sliding: w.inContact && (Math.abs(w.slipRatio) > 0.15 || Math.abs(deg) > 8),
        airborne: !w.inContact,
      };
    }),
  };
}
