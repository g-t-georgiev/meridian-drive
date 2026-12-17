/**
 * The rules of one race, apart from the ECS and the DOM: a countdown, then the gates in
 * order, timed in simulation ticks (so a time is exact and the same on every machine).
 * Feed it the car's position after every tick; it reports what happened.
 */
import { crossesGate, gateSequence, type Course } from './course.ts';

export type RacePhase = 'countdown' | 'running' | 'finished';

/** One gate passed: when (ticks since the green light) and the split against the best run. */
export interface Split {
  /** Index into the gate sequence. */
  seq: number;
  /** Gate index in the course. */
  gate: number;
  lap: number;
  ticks: number;
  /** This split minus the best run's same split, ticks (undefined without a best run). */
  delta?: number;
}

export interface RaceEvent {
  /** `countdown`: each whole second before the green light (3, 2, 1). */
  kind: 'countdown' | 'go' | 'gate' | 'lap' | 'finish';
  split?: Split;
}

/** Countdown before the green light: 3 seconds. */
export const COUNTDOWN_SECONDS = 3;

export class Race {
  readonly course: Course;
  readonly tickRate: number;
  readonly countdownTicks: number;
  private readonly sequence: ReturnType<typeof gateSequence>;
  /** Ticks since the car was put on the start line. */
  ticks = 0;
  readonly splits: Split[] = [];
  /** Lap times, ticks. */
  readonly laps: number[] = [];
  /** The best run's splits (ticks since the green light), for the deltas. */
  best?: number[];

  constructor(course: Course, tickRate: number, best?: number[]) {
    this.course = course;
    this.tickRate = tickRate;
    this.countdownTicks = Math.round(COUNTDOWN_SECONDS * tickRate);
    this.sequence = gateSequence(course);
    this.best = best;
  }

  get phase(): RacePhase {
    if (this.ticks < this.countdownTicks) return 'countdown';
    return this.splits.length === this.sequence.length ? 'finished' : 'running';
  }

  /** Whole seconds left in the countdown (3, 2, 1), 0 once it's over. */
  get countdown(): number {
    return Math.max(0, Math.ceil((this.countdownTicks - this.ticks) / this.tickRate));
  }

  /** Ticks since the green light (0 before it; frozen at the finish). */
  get raceTicks(): number {
    if (this.phase === 'finished') return this.splits[this.splits.length - 1].ticks;
    return Math.max(0, this.ticks - this.countdownTicks);
  }

  /** The total time, seconds, once finished. */
  get time(): number | undefined {
    return this.phase === 'finished' ? this.raceTicks / this.tickRate : undefined;
  }

  /** The next gate to pass and which lap the car is on (0-based). */
  get next(): { gate: number; lap: number; seq: number } | undefined {
    const s = this.sequence[this.splits.length];
    return s && { gate: s.index, lap: s.lap, seq: this.splits.length };
  }

  get gateCount(): number {
    return this.sequence.length;
  }

  /** Splits as ticks since the green light (what a best run keeps). */
  splitTicks(): number[] {
    return this.splits.map((s) => s.ticks);
  }

  /**
   * One simulation tick: the car moved from `from` to `to` (x, z). Returns what happened
   * on this tick, in order.
   */
  step(from: readonly number[], to: readonly number[]): RaceEvent[] {
    if (this.phase === 'finished') return [];
    this.ticks++;
    const events: RaceEvent[] = [];
    // A beep as each of the countdown's seconds begins.
    if (this.ticks < this.countdownTicks && (this.ticks - 1) % this.tickRate === 0) events.push({ kind: 'countdown' });
    if (this.ticks === this.countdownTicks) events.push({ kind: 'go' });
    if (this.phase !== 'running' || this.ticks <= this.countdownTicks) return events;
    const s = this.sequence[this.splits.length];
    if (!crossesGate(s.gate, from, to)) return events;
    const ticks = this.ticks - this.countdownTicks;
    const split: Split = { seq: this.splits.length, gate: s.index, lap: s.lap, ticks };
    const best = this.best?.[split.seq];
    if (best !== undefined) split.delta = ticks - best;
    this.splits.push(split);
    events.push({ kind: 'gate', split });
    if (s.lapEnd) {
      const lapStart = this.laps.reduce((a, b) => a + b, 0);
      this.laps.push(ticks - lapStart);
      events.push({ kind: this.splits.length === this.sequence.length ? 'finish' : 'lap', split });
    }
    return events;
  }
}

/** m:ss.mmm (or ss.mmm under a minute). */
export function formatTime(seconds: number): string {
  const ms = Math.round(Math.abs(seconds) * 1000);
  const m = Math.floor(ms / 60000);
  const s = ((ms % 60000) / 1000).toFixed(3).padStart(m ? 6 : 1, '0');
  return `${seconds < 0 ? '-' : ''}${m ? `${m}:` : ''}${s}`;
}

/** A split delta as +s.mmm / -s.mmm. */
export function formatDelta(seconds: number): string {
  return `${seconds >= 0 ? '+' : '-'}${Math.abs(seconds).toFixed(3)}`;
}
