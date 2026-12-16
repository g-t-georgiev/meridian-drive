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
