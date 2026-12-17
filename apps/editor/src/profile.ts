/**
 * The selected road's vertical profile: height against distance along the road. It shows
 * the road as built (grey), the edited profile (blue, through its control points), stretches
 * steeper than the road class allows (red), and where the road needs clearance over another.
 * Click to add a control point, drag one to move it, right-click it to delete it.
 */
import { MAX_GRADE, monotoneCubic } from '@meridian/world-import/browser';

type P2 = [number, number];

export interface ProfileData {
  roadClass: string;
  /** Length of the road, metres. */
  length: number;
  /** The road's heights as built, (s, y). */
  built: P2[];
  /** Edited control points, (s, y); empty when the height isn't edited. */
  control: P2[];
  /** Heights the profile must reach, (s, y) (clearance over a crossing road). */
  needs: { s: number; y: number; label: string }[];
}

/** The edited heights at `samples` stations: the control points anchored to the built ends. */
export function editedHeights(data: ProfileData, samples: number[]): number[] {
  const anchors: P2[] = [...data.control];
  const [first, last] = [data.built[0], data.built[data.built.length - 1]];
  if (!anchors.some((p) => p[0] <= 0.01)) anchors.push([0, first[1]]);
  if (!anchors.some((p) => p[0] >= data.length - 0.01)) anchors.push([data.length, last[1]]);
  const y = monotoneCubic(anchors);
  return samples.map(y);
}

export class ProfileView {
  private readonly ctx: CanvasRenderingContext2D;
  private data?: ProfileData;
  private drag = -1;
  private box = { s0: 0, s1: 1, y0: 0, y1: 1, w: 1, h: 1 };
  /** Called with the new control points after an edit. */
  onChange: (control: P2[]) => void = () => {};

  private readonly canvas: HTMLCanvasElement;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    canvas.addEventListener('pointerdown', (e) => this.down(e));
    canvas.addEventListener('pointermove', (e) => this.move(e));
    canvas.addEventListener('pointerup', () => this.up());
    canvas.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const i = this.pick(e);
      if (i >= 0 && this.data) this.onChange(this.data.control.filter((_, k) => k !== i));
    });
  }

  show(data: ProfileData | undefined): void {
    this.data = data;
    this.draw();
  }

  private toScreen(s: number, y: number): P2 {
    const b = this.box;
    return [40 + ((s - b.s0) / (b.s1 - b.s0)) * (b.w - 52), b.h - 18 - ((y - b.y0) / (b.y1 - b.y0)) * (b.h - 30)];
  }

  private toProfile(px: number, py: number): P2 {
    const b = this.box;
    return [b.s0 + ((px - 40) / (b.w - 52)) * (b.s1 - b.s0), b.y0 + ((b.h - 18 - py) / (b.h - 30)) * (b.y1 - b.y0)];
  }

  private local(e: PointerEvent | MouseEvent): P2 {
    const r = this.canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  private pick(e: PointerEvent | MouseEvent): number {
    if (!this.data) return -1;
    const [px, py] = this.local(e);
    return this.data.control.findIndex((c) => {
      const [sx, sy] = this.toScreen(c[0], c[1]);
      return Math.hypot(sx - px, sy - py) < 8;
    });
  }

  private down(e: PointerEvent): void {
    if (!this.data || e.button !== 0) return;
    const i = this.pick(e);
    if (i >= 0) {
      this.drag = i;
      this.canvas.setPointerCapture(e.pointerId);
      return;
    }
    const [s, y] = this.toProfile(...this.local(e));
    if (s <= 0 || s >= this.data.length) return;
    const control = [...this.data.control, [s, y] as P2].sort((a, b) => a[0] - b[0]);
    this.onChange(control);
  }

  private move(e: PointerEvent): void {
    if (this.drag < 0 || !this.data) return;
    const [s, y] = this.toProfile(...this.local(e));
    const control = this.data.control.map((c, k): P2 =>
      k === this.drag ? [Math.min(this.data!.length - 1, Math.max(1, s)), y] : c,
    );
    this.data = { ...this.data, control };
    this.draw();
  }

  private up(): void {
    if (this.drag < 0 || !this.data) return;
    this.drag = -1;
    this.onChange([...this.data.control].sort((a, b) => a[0] - b[0]));
  }

  draw(): void {
    const { ctx, canvas } = this;
    const dpr = window.devicePixelRatio || 1;
    const [w, h] = [canvas.clientWidth, canvas.clientHeight];
    if (canvas.width !== Math.round(w * dpr))
      [canvas.width, canvas.height] = [Math.round(w * dpr), Math.round(h * dpr)];
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#16191d';
    ctx.fillRect(0, 0, w, h);
    const d = this.data;
    ctx.font = '11px system-ui';
    if (!d) {
      ctx.fillStyle = '#8a929c';
      ctx.fillText('Select a road to see and edit its height profile.', 12, 20);
      return;
    }
    const samples = Array.from({ length: 121 }, (_, i) => (i / 120) * d.length);
    const edited = d.control.length ? editedHeights(d, samples) : undefined;
    const ys = [
      ...d.built.map((p) => p[1]),
      ...(edited ?? []),
      ...d.needs.map((n) => n.y),
      ...d.control.map((c) => c[1]),
    ];
    const [lo, hi] = [Math.min(...ys), Math.max(...ys)];
    const pad = Math.max(2, (hi - lo) * 0.15);
    this.box = { s0: 0, s1: Math.max(1, d.length), y0: lo - pad, y1: hi + pad, w, h };

    // Axes.
    ctx.strokeStyle = '#2c3138';
    ctx.fillStyle = '#8a929c';
    ctx.lineWidth = 1;
    for (const y of [this.box.y0 + pad, (lo + hi) / 2, hi]) {
      const [, sy] = this.toScreen(0, y);
      ctx.beginPath();
      ctx.moveTo(40, sy);
      ctx.lineTo(w - 12, sy);
      ctx.stroke();
      ctx.fillText(`${y.toFixed(0)} m`, 4, sy + 4);
    }
    ctx.fillText(`${d.length.toFixed(0)} m`, w - 44, h - 4);

    const path = (pts: P2[]) => {
      ctx.beginPath();
      pts.forEach(([s, y], i) => {
        const [sx, sy] = this.toScreen(s, y);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      });
    };
    ctx.strokeStyle = '#6b737d';
    ctx.lineWidth = 2;
    path(d.built);
    ctx.stroke();

    const limit = MAX_GRADE[d.roadClass as keyof typeof MAX_GRADE] ?? 0.12;
    if (edited) {
      let steepest = 0;
      for (let i = 1; i < samples.length; i++) {
        const g = Math.abs(edited[i] - edited[i - 1]) / (samples[i] - samples[i - 1]);
        steepest = Math.max(steepest, g);
        ctx.strokeStyle = g > limit + 1e-6 ? '#ff4d4f' : '#3d8bfd';
        ctx.lineWidth = 2.5;
        path([
          [samples[i - 1], edited[i - 1]],
          [samples[i], edited[i]],
        ]);
        ctx.stroke();
      }
      ctx.fillStyle = steepest > limit + 1e-6 ? '#ff4d4f' : '#8a929c';
      ctx.fillText(
        `steepest ${(steepest * 100).toFixed(1)} % · ${d.roadClass} limit ${(limit * 100).toFixed(0)} %`,
        48,
        12,
      );
    } else {
      ctx.fillStyle = '#8a929c';
      ctx.fillText('Click to add a height control point.', 48, 12);
    }

    for (const n of d.needs) {
      const [sx, sy] = this.toScreen(n.s, n.y);
      ctx.strokeStyle = '#ff4d4f';
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(sx - 18, sy);
      ctx.lineTo(sx + 18, sy);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#ff4d4f';
      ctx.fillText(n.label, sx + 20, sy + 4);
    }
    for (const c of d.control) {
      const [sx, sy] = this.toScreen(c[0], c[1]);
      ctx.beginPath();
      ctx.arc(sx, sy, 5, 0, Math.PI * 2);
      ctx.fillStyle = '#fff';
      ctx.fill();
      ctx.strokeStyle = '#3d8bfd';
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  }
}
