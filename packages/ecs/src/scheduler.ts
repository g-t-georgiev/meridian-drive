import type { Services } from './services.ts';
import { FIXED_PHASES, FRAME_PHASES, type Phase, type System, type SystemContext } from './system.ts';
import type { World } from './world.ts';

export interface SchedulerOptions {
  /** Simulation rate in Hz. Default 120. */
  tickRate?: number;
  /** Most fixed steps per frame before dropping time, so a slow frame can't snowball. Default 8. */
  maxStepsPerFrame?: number;
  /** Called after each fixed tick (event flushes, network snapshots, rewind buffer). */
  afterTick?: (tick: number) => void;
}

export interface FrameStats {
  steps: number;
  droppedSeconds: number;
  alpha: number;
}

/**
 * Runs systems: fixed phases on an accumulator at `tickRate`, frame phases once per
 * `frame(dt)`. The server and headless tests call `step()` directly with no frames.
 */
export class Scheduler {
  readonly tickRate: number;
  readonly fixedDt: number;
  private readonly maxSteps: number;
  private readonly afterTick?: (tick: number) => void;
  private readonly byPhase = new Map<Phase, System[]>();
  private accumulator = 0;
  private initialised = false;
  tick = 0;

  readonly world: World;
  readonly services: Services;

  constructor(world: World, services: Services, options: SchedulerOptions = {}) {
    this.world = world;
    this.services = services;
    this.tickRate = options.tickRate ?? 120;
    this.fixedDt = 1 / this.tickRate;
    this.maxSteps = options.maxStepsPerFrame ?? 8;
    this.afterTick = options.afterTick;
  }

  add(...systems: System[]): this {
    for (const s of systems) {
      const list = this.byPhase.get(s.phase) ?? [];
      list.push(s);
      list.sort((a, b) => a.order - b.order);
      this.byPhase.set(s.phase, list);
      if (this.initialised) s.init?.(this.ctx(this.fixedDt, 1));
    }
    return this;
  }

  private ctx(dt: number, alpha: number): SystemContext {
    return { world: this.world, services: this.services, dt, tick: this.tick, alpha };
  }

  private init(): void {
    if (this.initialised) return;
    this.initialised = true;
    for (const list of this.byPhase.values()) for (const s of list) s.init?.(this.ctx(this.fixedDt, 1));
  }

  private run(phase: Phase, ctx: SystemContext): void {
    const list = this.byPhase.get(phase);
    if (!list) return;
    for (const s of list) {
      if (!s.enabled) continue;
      this.world.beginIteration();
      try {
        s.update(ctx);
      } finally {
        this.world.endIteration();
      }
    }
  }

  /** Advances the simulation by exactly one fixed tick. */
  step(): void {
    this.init();
    const ctx = this.ctx(this.fixedDt, 1);
    for (const phase of FIXED_PHASES) this.run(phase, ctx);
    this.tick++;
    this.afterTick?.(this.tick);
  }

  /** Called once per rendered frame with the real elapsed time in seconds. */
  frame(dt: number): FrameStats {
    this.init();
    this.accumulator += Math.max(0, dt);
    let steps = 0;
    while (this.accumulator >= this.fixedDt && steps < this.maxSteps) {
      this.step();
      this.accumulator -= this.fixedDt;
      steps++;
    }
    let dropped = 0;
    if (steps === this.maxSteps && this.accumulator >= this.fixedDt) {
      dropped = this.accumulator - (this.accumulator % this.fixedDt);
      this.accumulator %= this.fixedDt;
    }
    const alpha = this.accumulator / this.fixedDt;
    const ctx = this.ctx(dt, alpha);
    for (const phase of FRAME_PHASES) this.run(phase, ctx);
    return { steps, droppedSeconds: dropped, alpha };
  }

  dispose(): void {
    for (const list of this.byPhase.values()) for (const s of list) s.dispose?.();
    this.byPhase.clear();
  }
}
