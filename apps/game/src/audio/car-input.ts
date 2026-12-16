/** What the sound follows, read from the vehicle simulation's `car_state` and `car_telemetry`. */
import type { CarInput } from '@meridian/audio';
import { decodeTelemetry } from '@meridian/physics';

export function audioInput(state: Float32Array, telemetry: Float32Array): CarInput {
  const t = decodeTelemetry(telemetry);
  return { speed: state[10] ?? 0, rpm: state[11] ?? 0, throttle: t.throttle ?? 0, wheels: t.wheels };
}
