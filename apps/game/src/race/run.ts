/**
 * One attempt at a course, tick by tick: the race rules (race.ts) and the recording
 * (ghost.ts) behind one small protocol that the game's systems and the headless replay
 * both follow, so a recorded run and its replay go through the same code:
 *
 *   before each step: `input()` — the input to apply, held on the brakes during the
 *   countdown, recorded in the wire form; `assists()` when they may have changed;
 *   after each step: `afterStep()` with the chassis pose before and after.
 *
 * `replayGhost` plays a ghost's inputs back in a fresh physics world.
 */
import { CAR_HEADER, type Physics } from '@meridian/physics';
import type { DriverInput } from '../input.ts';
import type { Course } from './course.ts';
import { encodeInput, GhostRecorder, INPUT_BYTES, type Ghost } from './ghost.ts';
import { Race, type RaceEvent } from './race.ts';

/** What the car is held with while the lights count down. */
const HOLD: DriverInput = { throttle: 0, brake: 1, steer: 0, handbrake: 1, shift: 0 };

export class RaceRun {
  readonly race: Race;
  readonly car: string;
  /** The best run it races against (its ghost is drawn and its splits give the deltas). */
  readonly best?: Ghost;
  private readonly recorder = new GhostRecorder();
  /** The finished run's ghost. */
  ghost?: Ghost;

  constructor(course: Course, tickRate: number, car: string, best?: Ghost) {
    this.best = best?.course === course.id && best.car === car ? best : undefined;
    this.race = new Race(course, tickRate, this.best?.splits);
    this.car = car;
  }

  get recording(): boolean {
    return !this.ghost;
  }

  /** Ticks since the car was put on the start line. */
  get ticks(): number {
    return this.race.ticks;
  }

  /** This tick's input as the wire bytes to apply (recorded while the run is on). */
  input(driver: DriverInput): Uint8Array {
    const input = this.race.phase === 'countdown' ? HOLD : driver;
    return this.recording ? this.recorder.input(input) : encodeOnce(input);
  }

  /** The assist levels in force from this tick on. */
  assists(abs: number, tcs: number, esc: number): void {
    if (this.recording) this.recorder.setAssists(abs, tcs, esc);
  }

  /**
   * After the step: `from` and `to` are the chassis x, z before and after it, `pose` the
   * chassis position and rotation now (7 numbers). Returns the race events of this tick.
   */
  afterStep(from: readonly number[], to: readonly number[], pose: ArrayLike<number>): RaceEvent[] {
    if (!this.recording) return [];
    const events = this.race.step(from, to);
    this.recorder.endTick(pose);
    if (this.race.phase === 'finished')
      this.ghost = this.recorder.finish({
        course: this.race.course.id,
        car: this.car,
        ticks: this.race.raceTicks,
        splits: this.race.splitTicks(),
        tickRate: this.race.tickRate,
        countdownTicks: this.race.countdownTicks,
      });
    return events;
  }

  /** Whether the finished run beats the best one. */
  get improved(): boolean {
    return !!this.ghost && (!this.best || this.ghost.ticks < this.best.ticks);
  }
}

const scratch = new Uint8Array(INPUT_BYTES);
const encodeOnce = (input: DriverInput) => encodeInput(input, scratch);

/**
 * Plays a ghost's inputs on `car` from where it stands now (put it on the start line in a
 * world set up as when it was recorded), one physics step per recorded tick. Returns the
 * physics state hash at the end.
 */
export function replayGhost(physics: Physics, car: number, ghost: Ghost): string {
  const ticks = ghost.inputs.length / INPUT_BYTES;
  let a = 0;
  for (let t = 0; t < ticks; t++) {
    while (a < ghost.assists.length && ghost.assists[a][0] === t) {
      const [, abs, tcs, esc] = ghost.assists[a++];
      physics.set_assists(car, abs as 0 | 1 | 2, tcs as 0 | 1 | 2, esc as 0 | 1 | 2);
    }
    physics.set_input_wire(car, ghost.inputs.subarray(t * INPUT_BYTES, (t + 1) * INPUT_BYTES));
    physics.step();
  }
  return physics.state_hash();
}

/** The chassis pose (position, rotation) from a `car_state` array. */
export const chassisPose = (state: Float32Array): Float32Array => state.subarray(0, Math.min(7, CAR_HEADER));
