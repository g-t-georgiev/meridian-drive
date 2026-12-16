import { budgetStatus, PERF_BUDGETS, type BudgetStatus, type PerfBudget, type PerfTier } from './budgets.ts';
import { RollingStats } from './stats.ts';

/** One frame's numbers. Leave out what isn't measured (it shows as "n/a"). */
export interface PerfSample {
  /** Time since the previous frame, ms. */
  frameMs: number;
  /** Main-thread time spent preparing and submitting the frame, ms. */
  cpuMs?: number;
  /** GPU pass timings from timestamp queries (a frame or two behind). */
  gpu?: { passes: { label: string; ms: number }[]; totalMs: number };
  physicsMs?: number;
  drawCalls?: number;
  instances?: number;
  /** Visible instances per culled view: camera, then shadow cascades. */
  visible?: number[];
  lights?: number;
  /** Estimated GPU allocations, bytes. */
  memory?: { buffers: number; textures: number };
  resolution?: [number, number];
}

const COLOURS: Record<BudgetStatus, string> = { ok: '#7bd88f', warn: '#ffd866', over: '#ff6188' };
const MB = 1024 * 1024;

/** A fixed corner panel with rolling frame, CPU, GPU and physics times against a tier's budget. */
export class PerfOverlay {
  readonly element: HTMLDivElement;
  budget: PerfBudget;
  private readonly frame = new RollingStats();
  private readonly cpu = new RollingStats();
  private readonly gpuTotal = new RollingStats();
  private readonly physics = new RollingStats();
  private last?: PerfSample;
  private lastPaint = 0;

  constructor(parent: HTMLElement, tier: PerfTier = 'high') {
    this.budget = PERF_BUDGETS[tier];
    this.element = document.createElement('div');
    this.element.className = 'perf-overlay';
    Object.assign(this.element.style, {
      position: 'fixed',
      right: '10px',
      top: '10px',
      padding: '8px 10px',
      background: 'rgba(10, 12, 16, 0.82)',
      color: '#d8dde3',
      font: '12px/1.45 ui-monospace, SFMono-Regular, Consolas, monospace',
      whiteSpace: 'pre',
      borderRadius: '6px',
      pointerEvents: 'none',
      zIndex: '10',
    });
    parent.appendChild(this.element);
  }

  /** Records a frame; repaints at most four times a second. */
  update(sample: PerfSample, now = performance.now()): void {
    this.frame.push(sample.frameMs);
    if (sample.cpuMs !== undefined) this.cpu.push(sample.cpuMs);
    if (sample.gpu?.passes.length) this.gpuTotal.push(sample.gpu.totalMs);
    if (sample.physicsMs !== undefined) this.physics.push(sample.physicsMs);
    this.last = sample;
    if (now - this.lastPaint < 250) return;
    this.lastPaint = now;
    this.element.innerHTML = this.render();
  }

  /** The panel's HTML for the current numbers. */
  render(): string {
    const b = this.budget;
    const s = this.last;
    const row = (label: string, stats: RollingStats, budget: number) => {
      if (!stats.size) return `${label.padEnd(9)}n/a`;
      const colour = COLOURS[budgetStatus(stats.mean, budget)];
      return `${label.padEnd(9)}<span style="color:${colour}">${stats.mean.toFixed(2).padStart(6)}</span> ms  max ${stats.max.toFixed(1).padStart(5)}  / ${budget.toFixed(1)}`;
    };
    const fps = this.frame.mean ? 1000 / this.frame.mean : 0;
    const lines = [
      `<b>${b.label}</b>`,
      `fps      ${fps.toFixed(0).padStart(6)}${s?.resolution ? `  ${s.resolution[0]}x${s.resolution[1]}` : ''}`,
      row('frame', this.frame, b.frameMs),
      row('cpu', this.cpu, b.cpuMs),
      row('gpu', this.gpuTotal, b.gpuMs),
      row('physics', this.physics, b.physicsMs),
    ];
    for (const p of s?.gpu?.passes ?? []) lines.push(`  ${p.label.padEnd(18)}${p.ms.toFixed(3).padStart(7)} ms`);
    if (s?.drawCalls !== undefined)
      lines.push(
        `draws    <span style="color:${COLOURS[budgetStatus(s.drawCalls, b.drawCalls)]}">${String(s.drawCalls).padStart(6)}</span>  / ${b.drawCalls}`,
      );
    if (s?.instances !== undefined)
      lines.push(`instances${String(s.instances).padStart(6)}${s.visible ? `  visible ${s.visible.join(' / ')}` : ''}`);
    if (s?.lights !== undefined) lines.push(`lights   ${String(s.lights).padStart(6)}`);
    if (s?.memory) {
      const total = (s.memory.buffers + s.memory.textures) / MB;
      const colour = COLOURS[budgetStatus(total, b.gpuMemoryMB)];
      lines.push(
        `gpu mem  <span style="color:${colour}">${total.toFixed(0).padStart(6)}</span> MB  (buf ${(s.memory.buffers / MB).toFixed(0)}, tex ${(s.memory.textures / MB).toFixed(0)})  / ${b.gpuMemoryMB}`,
      );
    }
    return lines.join('\n');
  }

  destroy(): void {
    this.element.remove();
  }
}
