/**
 * The local driver's controls: keyboard and gamepad mapped to the simulation's
 * `DriverInput` (throttle, brake, steer, handbrake, shift), sampled once per tick.
 *
 * Keys are digital, so throttle, brake and steering ramp towards the pressed value instead
 * of jumping, and steering eases back to centre: the car stays drivable on a keyboard. A
 * gamepad's analogue triggers and stick pass through unsmoothed (with a small dead zone).
 *
 * Keyboard: W / ↑ throttle, S / ↓ brake (and reverse when stopped), A D / ← → steer,
 * Space handbrake, E / Q shift up / down (manual gearbox). Gamepad (standard mapping):
 * right trigger throttle, left trigger brake, left stick steer, A handbrake, RB / LB shift.
 */

export interface DriverInput {
  throttle: number;
  brake: number;
  /** -1 full right .. 1 full left (the simulation's convention). */
  steer: number;
  handbrake: number;
  /** -1, 0 or 1, for one tick per press. */
  shift: number;
}

/** What the controls read: pressed keys (`KeyboardEvent.code`) and gamepads. */
export interface InputSource {
  isDown(code: string): boolean;
  gamepads(): readonly (Gamepad | null)[];
}

/** Listens to key events on a target (the window). */
export class KeyboardSource implements InputSource {
  private readonly down = new Set<string>();

  constructor(target: Window) {
    target.addEventListener('keydown', (e) => {
      if (CONTROL_KEYS.has(e.code)) e.preventDefault();
      this.down.add(e.code);
    });
    target.addEventListener('keyup', (e) => this.down.delete(e.code));
    target.addEventListener('blur', () => this.down.clear());
  }

  isDown(code: string): boolean {
    return this.down.has(code);
  }

  gamepads(): readonly (Gamepad | null)[] {
    return typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : [];
  }
}

const KEYS = {
  throttle: ['KeyW', 'ArrowUp'],
  brake: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  handbrake: ['Space'],
  shiftUp: ['KeyE'],
  shiftDown: ['KeyQ'],
};
const CONTROL_KEYS = new Set(Object.values(KEYS).flat());

/** Per-second rates for keyboard ramps. */
const PEDAL_RATE = 6;
const STEER_RATE = 3.2;
const STEER_RETURN = 5;
const DEAD_ZONE = 0.08;

export class DriverControls {
  private readonly source: InputSource;
  private readonly state: DriverInput = { throttle: 0, brake: 0, steer: 0, handbrake: 0, shift: 0 };
  private shiftHeld = 0;

  constructor(source: InputSource) {
    this.source = source;
  }

  private any(codes: string[]): boolean {
    return codes.some((c) => this.source.isDown(c));
  }

  /** Advances the ramps by `dt` seconds and returns this tick's input (the same object each call). */
  sample(dt: number): DriverInput {
    const s = this.state;
    const pad = this.source.gamepads().find((g) => g?.connected && g.mapping === 'standard');
    const approach = (v: number, target: number, rate: number) =>
      v < target ? Math.min(target, v + rate * dt) : Math.max(target, v - rate * dt);

    const keyThrottle = this.any(KEYS.throttle) ? 1 : 0;
    const keyBrake = this.any(KEYS.brake) ? 1 : 0;
    const keySteer = (this.any(KEYS.left) ? 1 : 0) - (this.any(KEYS.right) ? 1 : 0);
    s.throttle = approach(s.throttle, keyThrottle, PEDAL_RATE);
    s.brake = approach(s.brake, keyBrake, PEDAL_RATE);
    s.steer = approach(s.steer, keySteer, keySteer === 0 ? STEER_RETURN : STEER_RATE);
    s.handbrake = this.any(KEYS.handbrake) ? 1 : 0;
    let shift = (this.any(KEYS.shiftUp) ? 1 : 0) - (this.any(KEYS.shiftDown) ? 1 : 0);

    if (pad) {
      const stick = -(pad.axes[0] ?? 0);
      const live = Math.abs(stick) > DEAD_ZONE ? (stick - Math.sign(stick) * DEAD_ZONE) / (1 - DEAD_ZONE) : 0;
      // Analogue input wins over the keyboard ramps when it's in use.
      s.throttle = Math.max(s.throttle, pad.buttons[7]?.value ?? 0);
      s.brake = Math.max(s.brake, pad.buttons[6]?.value ?? 0);
      if (live !== 0) s.steer = live;
      if (pad.buttons[0]?.pressed) s.handbrake = 1;
      shift += (pad.buttons[5]?.pressed ? 1 : 0) - (pad.buttons[4]?.pressed ? 1 : 0);
    }
    // A shift is one tick per press, not one per tick held.
    shift = Math.sign(shift);
    s.shift = shift !== 0 && shift !== this.shiftHeld ? shift : 0;
    this.shiftHeld = shift;
    return s;
  }
}
