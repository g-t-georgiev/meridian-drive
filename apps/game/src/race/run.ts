/**
 * One attempt at a course, tick by tick: the race rules (race.ts) and the recording
 * (ghost.ts) behind one small protocol that the race systems follow:
 *
 *   before each step: `input()` gives the input to apply (held on the brakes during the
 *   countdown, or the replayed ghost's), as the wire bytes it records; `assists()` notes
 *   the assist levels (a replay hands back the recorded changes to apply instead);
 *   after each step: `afterStep()` with the chassis position before and after.
 *
 * A replay goes through exactly the same code as the run it replays, in a physics world
 * set up the same way (race/director.ts), so it reaches the same state bit for bit.
 */
import type { DriverInput } from '../input.ts';
import type { Course } from './course.ts';
import { encodeInput, GhostRecorder, INPUT_BYTES, type Ghost } from './ghost.ts';
import { Race, type RaceEvent, type RaceRoute } from './race.ts';
import type { RaceTraffic } from './race-traffic.ts';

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
  /** The run being played back instead of the driver's input. */
  readonly replay?: Ghost;
  private replayAssist = 0;
  /** The AI traffic of this attempt (none when left out). */
  readonly traffic?: RaceTraffic;

  constructor(
    course: Course,
    tickRate: number,
    car: string,
    best?: Ghost,
    replay?: Ghost,
    route?: RaceRoute,
    traffic?: RaceTraffic,
  ) {
    this.best = best?.course === course.id && best.car === car ? best : undefined;
    this.race = new Race(course, tickRate, this.best?.splits, route);
    this.car = car;
    this.replay = replay;
    this.traffic = traffic;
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
    const t = this.race.ticks;
    if (this.replay && this.recording && (t + 1) * INPUT_BYTES <= this.replay.inputs.length)
      return this.recorder.wire(this.replay.inputs.subarray(t * INPUT_BYTES));
    const input = this.race.phase === 'countdown' || this.replay ? HOLD : driver;
    return this.recording ? this.recorder.input(input) : encodeOnce(input);
  }

  /**
   * The assist levels in force from this tick on (from the car). When replaying, returns
   * the recorded levels to set on the car first, if they change on this tick.
   */
  assists(abs: number, tcs: number, esc: number): [number, number, number] | undefined {
    let set: [number, number, number] | undefined;
    const r = this.replay?.assists;
    while (r && this.replayAssist < r.length && r[this.replayAssist][0] <= this.race.ticks) {
      const a = r[this.replayAssist++];
      set = [a[1], a[2], a[3]];
    }
    if (set) [abs, tcs, esc] = set;
    if (this.recording) this.recorder.setAssists(abs, tcs, esc);
    return set;
  }

  /**
   * After the step: `from` and `to` are the chassis x, z before and after it, `pose` the
   * chassis position and rotation now (7 numbers), `fallen` whether the car has fallen off
   * the world. Returns the race events of this tick.
   */
  afterStep(from: readonly number[], to: readonly number[], pose: ArrayLike<number>, fallen = false): RaceEvent[] {
    if (!this.recording) return [];
    const events = this.race.step(from, to, fallen);
    this.recorder.endTick(pose);
    if (this.race.phase === 'finished')
      this.ghost = this.recorder.finish({
        course: this.race.course.id,
        car: this.car,
        ticks: this.race.raceTicks,
        splits: this.race.splitTicks(),
        tickRate: this.race.tickRate,
        countdownTicks: this.race.countdownTicks,
        ...(this.traffic && { traffic: this.traffic }),
      });
    return events;
  }

  /** Whether the finished run beats the best one (a run that ran out of time never does). */
  get improved(): boolean {
    return !!this.ghost && !this.race.timedOut && (!this.best || this.ghost.ticks < this.best.ticks);
  }
}

const scratch = new Uint8Array(INPUT_BYTES);
const encodeOnce = (input: DriverInput) => encodeInput(input, scratch);
