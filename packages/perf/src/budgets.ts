/**
 * Per-device-tier performance targets (docs/perf-budgets.md explains them). The frame rate
 * and resolution of each tier come from the plan; the split of the frame between GPU, CPU
 * and physics, and the draw and memory caps, are starting points to tune once real content
 * and real devices are measured.
 */

export type PerfTier = 'high' | 'medium' | 'low';

export interface PerfBudget {
  label: string;
  fps: number;
  /** Render resolution the tier targets. */
  resolution: [number, number];
  /** Scale the render resolution down (to a floor) to hold the frame rate. */
  dynamicResolution: boolean;
  /** Smallest dynamic-resolution scale per axis. */
  minScale: number;
  /** Whole frame, ms (1000 / fps). */
  frameMs: number;
  gpuMs: number;
  /** Main-thread CPU per frame, ms, simulation excluded. */
  cpuMs: number;
  /** Physics per rendered frame (all substeps), ms. */
  physicsMs: number;
  drawCalls: number;
  gpuMemoryMB: number;
  /** Ambient traffic cars kept around the player. */
  trafficCars: number;
  /** Of those, how many near the player are driven in the physics. */
  trafficPhysical: number;
  /** How far around the player traffic is kept, metres (fewer far cars to draw on phones). */
  trafficRadius: number;
  /** Traffic model per rendered frame (all ticks), ms; the physical cars' physics counts as physics. */
  trafficMs: number;
  /** Pedestrians kept around the player, and how far out they are drawn (metres). */
  pedestrians: number;
  pedestrianDrawRadius: number;
}

export const PERF_BUDGETS: Record<PerfTier, PerfBudget> = {
  high: {
    label: 'High · desktop GPU · 1440p60',
    fps: 60,
    resolution: [2560, 1440],
    dynamicResolution: false,
    minScale: 1,
    frameMs: 1000 / 60,
    gpuMs: 12,
    cpuMs: 6,
    physicsMs: 2,
    drawCalls: 3000,
    gpuMemoryMB: 3072,
    trafficCars: 80,
    trafficPhysical: 8,
    trafficRadius: 380,
    trafficMs: 1,
    pedestrians: 120,
    pedestrianDrawRadius: 150,
  },
  medium: {
    label: 'Medium · integrated GPU · 1080p60',
    fps: 60,
    resolution: [1920, 1080],
    dynamicResolution: false,
    minScale: 1,
    frameMs: 1000 / 60,
    gpuMs: 13,
    cpuMs: 6,
    physicsMs: 2,
    drawCalls: 1500,
    gpuMemoryMB: 1536,
    trafficCars: 60,
    trafficPhysical: 6,
    trafficRadius: 380,
    trafficMs: 1,
    pedestrians: 80,
    pedestrianDrawRadius: 120,
  },
  low: {
    label: 'Low · phone · 30 fps, dynamic resolution',
    fps: 30,
    resolution: [1280, 720],
    dynamicResolution: true,
    minScale: 0.6,
    frameMs: 1000 / 30,
    gpuMs: 26,
    cpuMs: 12,
    physicsMs: 4,
    drawCalls: 600,
    gpuMemoryMB: 512,
    trafficCars: 25,
    trafficPhysical: 3,
    trafficRadius: 260,
    trafficMs: 1.5,
    pedestrians: 30,
    pedestrianDrawRadius: 70,
  },
};

export type BudgetStatus = 'ok' | 'warn' | 'over';

/** Within budget, within 25 % over it, or further over. */
export function budgetStatus(value: number, budget: number): BudgetStatus {
  return value <= budget ? 'ok' : value <= budget * 1.25 ? 'warn' : 'over';
}

/**
 * The next dynamic-resolution scale: steps down when the GPU is over budget, back up when
 * there's 15 % headroom, never below the tier's floor or above 1.
 */
export function nextResolutionScale(scale: number, gpuMs: number, budget: PerfBudget): number {
  if (!budget.dynamicResolution) return 1;
  if (gpuMs > budget.gpuMs) return Math.max(budget.minScale, scale * 0.95);
  if (gpuMs < budget.gpuMs * 0.85) return Math.min(1, scale * 1.02);
  return scale;
}

/**
 * The first download: everything a player fetches before driving (the game build plus the
 * world data around the spawn point), on the slowest tier's connection. 50 MB.
 */
export const FIRST_DOWNLOAD_BUDGET_BYTES = 50 * 1024 * 1024;

/**
 * Holds a capped frame rate by scaling the render resolution: when rendered frames come
 * further apart than the tier's frame time (the device can't keep up), the scale steps
 * down 5 % (to the tier's floor); after a second of frames on time, it steps back up 2 %.
 * Fed the interval between rendered frames, so it works without GPU timestamps.
 */
export class FrameRateGovernor {
  scale = 1;
  private readonly budget: PerfBudget;
  private mean: number;
  private onTime = 0;

  constructor(budget: PerfBudget) {
    this.budget = budget;
    this.mean = budget.frameMs;
  }

  /** The interval (ms) since the last rendered frame; returns the scale to render at. */
  update(intervalMs: number): number {
    if (!this.budget.dynamicResolution) return 1;
    this.mean = this.mean * 0.9 + Math.min(intervalMs, 250) * 0.1;
    if (this.mean > this.budget.frameMs * 1.15) {
      this.scale = Math.max(this.budget.minScale, this.scale * 0.95);
      this.mean = this.budget.frameMs;
      this.onTime = 0;
    } else if (this.mean < this.budget.frameMs * 1.05 && (this.onTime += intervalMs) > 1000) {
      this.scale = Math.min(1, this.scale * 1.02);
      this.onTime = 0;
    }
    return this.scale;
  }
}
