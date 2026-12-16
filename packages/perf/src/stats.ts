/** Mean and worst of the last `size` values: steady numbers for an overlay that updates every frame. */
export class RollingStats {
  private readonly values: Float64Array;
  private next = 0;
  private count = 0;

  constructor(size = 120) {
    this.values = new Float64Array(size);
  }

  push(value: number): void {
    this.values[this.next] = value;
    this.next = (this.next + 1) % this.values.length;
    this.count = Math.min(this.count + 1, this.values.length);
  }

  get size(): number {
    return this.count;
  }

  get mean(): number {
    let s = 0;
    for (let i = 0; i < this.count; i++) s += this.values[i];
    return this.count ? s / this.count : 0;
  }

  get max(): number {
    let m = 0;
    for (let i = 0; i < this.count; i++) m = Math.max(m, this.values[i]);
    return m;
  }

  /** The value `q` (0..1) of the way up the sorted window, e.g. 0.95 for the 95th percentile. */
  quantile(q: number): number {
    if (!this.count) return 0;
    const sorted = [...this.values.subarray(0, this.count)].sort((a, b) => a - b);
    return sorted[Math.min(this.count - 1, Math.floor(q * this.count))];
  }
}
