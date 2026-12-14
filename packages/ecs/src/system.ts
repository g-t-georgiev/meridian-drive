import type { Services } from './services.ts';
import type { World } from './world.ts';

/**
 * When a system runs. Fixed phases run on the simulation clock (deterministic, same on
 * client and server); frame phases run once per rendered frame with the interpolation
 * factor between the last two simulation ticks.
 */
export const Phase = {
  /** Fixed: read inputs for this tick (local player, AI drivers, network). */
  Input: 0,
  /** Fixed: game rules and physics. */
  Simulation: 1,
  /** Fixed: react to the step (checkpoints, damage, events). */
  PostSimulation: 2,
  /** Frame: sync transforms to the renderer, interpolated. */
  Render: 3,
  /** Frame: audio parameters. */
  Audio: 4,
  /** Frame: HUD and UI. */
  Ui: 5,
} as const;
export type Phase = (typeof Phase)[keyof typeof Phase];

export const FIXED_PHASES = [Phase.Input, Phase.Simulation, Phase.PostSimulation] as const;
export const FRAME_PHASES = [Phase.Render, Phase.Audio, Phase.Ui] as const;

export interface SystemContext {
  readonly world: World;
  readonly services: Services;
  /** Seconds: the fixed step in fixed phases, the frame time in frame phases. */
  readonly dt: number;
  /** Simulation tick number; the same tick means the same state on every machine. */
  readonly tick: number;
  /** Frame phases: 0..1 position between the previous and current tick. 1 in fixed phases. */
  readonly alpha: number;
}

/**
 * A unit of per-tick logic. Subclass it, declare the phase, fetch component stores and
 * queries in `init`, and keep `update` free of allocation.
 */
export abstract class System {
  abstract readonly phase: Phase;
  /** Lower runs first within a phase; ties keep registration order. */
  readonly order: number = 0;
  enabled = true;

  init?(ctx: SystemContext): void;
  abstract update(ctx: SystemContext): void;
  dispose?(): void;

  get name(): string {
    return this.constructor.name;
  }
}
