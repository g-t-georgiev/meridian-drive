/**
 * GPU pass timings through timestamp queries, where the device has 'timestamp-query'.
 *
 * `wrap(encoder)` hands the frame graph an encoder that adds `timestampWrites` to every
 * render and compute pass it begins, so passes need no changes; `resolve` copies the
 * queries into one of a few readback buffers, and `collect` reads it once the GPU is done.
 * A frame whose readback buffers are all still in flight goes untimed rather than stalling.
 */

const READBACKS = 3;

export interface PassTiming {
  label: string;
  ms: number;
}

/** Durations per label (passes with the same label summed), in the order they ran. */
export function passTimings(labels: readonly string[], stamps: BigInt64Array | readonly bigint[]): PassTiming[] {
  const out = new Map<string, number>();
  labels.forEach((label, i) => {
    const ns = Number(stamps[i * 2 + 1] - stamps[i * 2]);
    // Some drivers report end < begin for empty passes; count those as zero.
    out.set(label, (out.get(label) ?? 0) + Math.max(0, ns) / 1e6);
  });
  return [...out].map(([label, ms]) => ({ label, ms }));
}

interface Readback {
  buffer: GPUBuffer;
  busy: boolean;
}

export class GpuTimer {
  readonly supported: boolean;
  /** The last frame that finished: its passes and the total of them. */
  last: { passes: PassTiming[]; totalMs: number } = { passes: [], totalMs: 0 };
  private readonly device: GPUDevice;
  private readonly maxPasses: number;
  private readonly querySet?: GPUQuerySet;
  private readonly resolveBuffer?: GPUBuffer;
  private readonly readbacks: Readback[] = [];
  private labels: string[] = [];

  constructor(device: GPUDevice, maxPasses = 64) {
    this.device = device;
    this.maxPasses = maxPasses;
    this.supported = device.features.has('timestamp-query');
    if (!this.supported) return;
    const size = maxPasses * 2 * 8;
    this.querySet = device.createQuerySet({ label: 'gpu-timer', type: 'timestamp', count: maxPasses * 2 });
    this.resolveBuffer = device.createBuffer({
      label: 'gpu-timer-resolve',
      size,
      usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
    });
    for (let i = 0; i < READBACKS; i++)
      this.readbacks.push({
        buffer: device.createBuffer({
          label: `gpu-timer-read-${i}`,
          size,
          usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
        }),
        busy: false,
      });
  }

  /** An encoder that times every pass begun through it (the same encoder if unsupported). */
  wrap(encoder: GPUCommandEncoder): GPUCommandEncoder {
    this.labels = [];
    if (!this.supported) return encoder;
    const time = <D extends GPURenderPassDescriptor | GPUComputePassDescriptor>(desc: D | undefined): D => {
      const d = (desc ?? {}) as D;
      const n = this.labels.length;
      if (d.timestampWrites || n >= this.maxPasses) return d;
      this.labels.push(d.label ?? `pass-${n}`);
      return {
        ...d,
        timestampWrites: { querySet: this.querySet!, beginningOfPassWriteIndex: n * 2, endOfPassWriteIndex: n * 2 + 1 },
      };
    };
    return new Proxy(encoder, {
      get(target, key) {
        if (key === 'beginRenderPass') return (desc: GPURenderPassDescriptor) => target.beginRenderPass(time(desc));
        if (key === 'beginComputePass') return (desc?: GPUComputePassDescriptor) => target.beginComputePass(time(desc));
        const value = Reflect.get(target, key) as unknown;
        return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    });
  }

  /** Copies this frame's timestamps towards a free readback buffer. Call before `finish`. */
  resolve(encoder: GPUCommandEncoder): (() => void) | undefined {
    const n = this.labels.length;
    const slot = this.readbacks.find((r) => !r.busy);
    if (!this.supported || !n || !slot) return undefined;
    encoder.resolveQuerySet(this.querySet!, 0, n * 2, this.resolveBuffer!, 0);
    encoder.copyBufferToBuffer(this.resolveBuffer!, 0, slot.buffer, 0, n * 16);
    slot.busy = true;
    const labels = this.labels;
    // After submit: read it back when the GPU gets there.
    return () => {
      slot.buffer
        .mapAsync(GPUMapMode.READ, 0, n * 16)
        .then(() => {
          const stamps = new BigInt64Array(slot.buffer.getMappedRange(0, n * 16).slice(0));
          slot.buffer.unmap();
          const passes = passTimings(labels, stamps);
          this.last = { passes, totalMs: passes.reduce((s, p) => s + p.ms, 0) };
        })
        .catch(() => undefined)
        .finally(() => (slot.busy = false));
    };
  }

  destroy(): void {
    this.querySet?.destroy();
    this.resolveBuffer?.destroy();
    this.readbacks.forEach((r) => r.buffer.destroy());
  }
}
