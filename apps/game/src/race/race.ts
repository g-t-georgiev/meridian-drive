/**
 * The rules of one race, apart from the ECS and the DOM: the start lights, then the gates in
 * order, timed in simulation ticks (so a time is exact and the same on every machine).
 * Feed it the car's position after every tick; it reports what happened.
 *
 * - Sector gates are never required: passing a later gate first skips them (no split).
 * - A countdown course runs its clock down from `countdown` seconds; bonus gates add to it
 *   and the race is lost when it runs out.
 * - With a route, a car off the road too long (or too far) is put back at its last gate, and
 *   one driving against the route is warned.
 */
import { DEFAULT_OFF_ROUTE, crossesGate, gateKind, gateSequence, type Course, type Gate } from './course.ts';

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
  /** A sector gate missed (a later gate was passed first): no time of its own. */
  skipped?: boolean;
}

/** Where a reset puts the car: a point and the way to face. */
export interface ResetPose {
  at: [number, number];
  yaw: number;
}

export interface RaceEvent {
  /**
   * `countdown`: each whole second before the green light (3, 2, 1); `bonus`: a bonus gate
   * added time; `timeout`: the countdown clock ran out; `reset`: the car is to be put back
   * at `reset`; `wrongWay`: the car began driving against the route.
   */
  kind: 'countdown' | 'go' | 'gate' | 'lap' | 'finish' | 'bonus' | 'timeout' | 'reset' | 'wrongWay';
  split?: Split;
  reset?: ResetPose;
  /** The reset is for a car that fell off the world, not one off the route. */
  fell?: boolean;
}

/** The route as the rules see it: where a point is against it. */
export interface RaceRoute {
  project(x: number, z: number): { distance: number; halfWidth: number; dir: [number, number] };
}

/** Start lights before the green light: 3 seconds. */
export const COUNTDOWN_SECONDS = 3;
/** A car this far beyond the road's edge is off the route, metres. */
export const OFF_ROAD_MARGIN = 2;
/** Driving against the route this fast (m/s) for this long (s) warns. */
const WRONG_WAY_SPEED = 3;
const WRONG_WAY_TIME = 1;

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
  /** The best run's splits (ticks since the green light; -1 for a skipped sector), for the deltas. */
  best?: number[];
  /** The route the car must keep to, if the course has one. */
  readonly route?: RaceRoute;
  /** Ticks of clock a countdown race has had added by bonus gates. */
  bonusTicks = 0;
  /** The countdown clock ran out. */
  timedOut = false;
  /** Driving against the route right now. */
  wrongWay = false;
  /** Times the car was put back at a gate. */
  resets = 0;
  private offTicks = 0;
  private wrongTicks = 0;
  private endTicks?: number;

  constructor(course: Course, tickRate: number, best?: number[], route?: RaceRoute) {
    this.course = course;
    this.tickRate = tickRate;
    this.countdownTicks = Math.round(COUNTDOWN_SECONDS * tickRate);
    this.sequence = gateSequence(course);
    this.best = best;
    this.route = route;
  }

  get phase(): RacePhase {
    if (this.ticks < this.countdownTicks) return 'countdown';
    return this.timedOut || this.splits.length === this.sequence.length ? 'finished' : 'running';
  }

  /** Whole seconds left in the start lights (3, 2, 1), 0 once they're over. */
  get countdown(): number {
    return Math.max(0, Math.ceil((this.countdownTicks - this.ticks) / this.tickRate));
  }

  /** Ticks since the green light (0 before it; frozen at the finish or timeout). */
  get raceTicks(): number {
    if (this.endTicks !== undefined) return this.endTicks;
    return Math.max(0, this.ticks - this.countdownTicks);
  }

  /** A countdown race's clock: ticks left (undefined in a race against the clock). */
  get clockTicks(): number | undefined {
    const c = this.course.countdown;
    if (c === undefined) return undefined;
    return Math.max(0, Math.round(c * this.tickRate) + this.bonusTicks - this.raceTicks);
  }

  /** The total time, seconds, once finished (undefined when the clock ran out). */
  get time(): number | undefined {
    return this.phase === 'finished' && !this.timedOut ? this.raceTicks / this.tickRate : undefined;
  }

  /** The next gate to pass and which lap the car is on (0-based). */
  get next(): { gate: number; lap: number; seq: number } | undefined {
    const s = this.sequence[this.splits.length];
    return s && { gate: s.index, lap: s.lap, seq: this.splits.length };
  }

  /** The next gate that is drawn (not a sector), for the marker. */
  get nextShown(): { gate: number; lap: number; seq: number } | undefined {
    for (let k = this.splits.length; k < this.sequence.length; k++)
      if (gateKind(this.sequence[k].gate) !== 'sector')
        return { gate: this.sequence[k].index, lap: this.sequence[k].lap, seq: k };
    return undefined;
  }

  get gateCount(): number {
    return this.sequence.length;
  }

  /** Splits as ticks since the green light (what a best run keeps; -1 for a skipped sector). */
  splitTicks(): number[] {
    return this.splits.map((s) => (s.skipped ? -1 : s.ticks));
  }

  /** Where a reset puts the car: the last gate passed, or the start line. */
  resetPose(): ResetPose {
    for (let k = this.splits.length - 1; k >= 0; k--) {
      const sp = this.splits[k];
      if (sp.skipped) continue;
      const g = this.course.gates[sp.gate];
      // A slalom gate's pole stands at `at`: back on its passing side instead.
      const off = gateKind(g) === 'slalom' ? (Math.min(g.width, 8) / 2) * (g.side === 'left' ? 1 : -1) : 0;
      return { at: [g.at[0] + Math.cos(g.heading) * off, g.at[1] - Math.sin(g.heading) * off], yaw: g.heading };
    }
    return { at: [this.course.start.at[0], this.course.start.at[1]], yaw: this.course.start.yaw };
  }

  /**
   * One simulation tick: the car moved from `from` to `to` (x, z). Returns what happened
   * on this tick, in order. `fallen`: the car has fallen off the world (rescue.ts), so it goes
   * back to its last gate, with or without a route.
   */
  step(from: readonly number[], to: readonly number[], fallen = false): RaceEvent[] {
    if (this.phase === 'finished') return [];
    this.ticks++;
    const events: RaceEvent[] = [];
    // A beep as each of the start lights' seconds begins.
    if (this.ticks < this.countdownTicks && (this.ticks - 1) % this.tickRate === 0) events.push({ kind: 'countdown' });
    if (this.ticks === this.countdownTicks) events.push({ kind: 'go' });
    if (this.phase !== 'running' || this.ticks <= this.countdownTicks) return events;
    if (this.gates(from, to, events)) {
      this.endTicks = this.ticks - this.countdownTicks;
      return events;
    }
    if (this.clockTicks === 0) {
      this.timedOut = true;
      this.endTicks = this.ticks - this.countdownTicks;
      events.push({ kind: 'timeout' });
      return events;
    }
    if (fallen) this.putBack(events, true);
    else this.keepToRoute(from, to, events);
    return events;
  }

  /**
   * The gates passed on this tick: the next one, or a later one past sectors still to come.
   * True when that was the finish.
   */
  private gates(from: readonly number[], to: readonly number[], events: RaceEvent[]): boolean {
    let k = this.splits.length;
    for (; k < this.sequence.length; k++) {
      if (crossesGate(this.sequence[k].gate, from, to)) break;
      if (gateKind(this.sequence[k].gate) !== 'sector') return false;
    }
    if (k >= this.sequence.length) return false;
    const ticks = this.ticks - this.countdownTicks;
    // Sectors passed by: skipped.
    for (let j = this.splits.length; j < k; j++) {
      const s = this.sequence[j];
      this.splits.push({ seq: j, gate: s.index, lap: s.lap, ticks, skipped: true });
    }
    const s = this.sequence[k];
    const split: Split = { seq: k, gate: s.index, lap: s.lap, ticks };
    const best = this.best?.[split.seq];
    if (best !== undefined && best >= 0) split.delta = ticks - best;
    this.splits.push(split);
    events.push({ kind: 'gate', split });
    const gate: Gate = s.gate;
    if (gateKind(gate) === 'bonus' && this.course.countdown !== undefined && gate.bonus) {
      this.bonusTicks += Math.round(gate.bonus * this.tickRate);
      events.push({ kind: 'bonus', split });
    }
    if (s.lapEnd) {
      const lapStart = this.laps.reduce((a, b) => a + b, 0);
      this.laps.push(ticks - lapStart);
      events.push({ kind: this.splits.length === this.sequence.length ? 'finish' : 'lap', split });
    }
    return this.splits.length === this.sequence.length;
  }

  /** The car goes back to its last gate. */
  private putBack(events: RaceEvent[], fell?: boolean): void {
    this.offTicks = this.wrongTicks = 0;
    this.wrongWay = false;
    this.resets++;
    events.push({ kind: 'reset', reset: this.resetPose(), ...(fell && { fell }) });
  }

  /** Off the route too long or too far: back to the last gate. Against it: a warning. */
  private keepToRoute(from: readonly number[], to: readonly number[], events: RaceEvent[]): void {
    const route = this.route;
    if (!route) return;
    const limits = this.course.offRoute ?? DEFAULT_OFF_ROUTE;
    const p = route.project(to[0], to[1]);
    const beyond = p.distance - p.halfWidth;
    this.offTicks = beyond > OFF_ROAD_MARGIN ? this.offTicks + 1 : 0;
    if (beyond > limits.metres || this.offTicks > limits.seconds * this.tickRate) {
      this.putBack(events);
      return;
    }
    const [vx, vz] = [(to[0] - from[0]) * this.tickRate, (to[1] - from[1]) * this.tickRate];
    const along = vx * p.dir[0] + vz * p.dir[1];
    if (along < -WRONG_WAY_SPEED) this.wrongTicks++;
    else if (along > WRONG_WAY_SPEED) this.wrongTicks = 0;
    const wrong = this.wrongTicks > WRONG_WAY_TIME * this.tickRate;
    if (wrong && !this.wrongWay) events.push({ kind: 'wrongWay' });
    this.wrongWay = wrong;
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
