/**
 * The Intelligent Driver Model (Treiber, Hennecke and Helbing, 2000): one car's acceleration
 * from its speed, the speed it wants, and the gap to the car ahead and how fast it closes.
 * It accelerates gently on a free road, keeps a time gap behind a leader, and brakes harder
 * only as much as the situation needs.
 */
export interface IdmParams {
  /** Comfortable acceleration, m/s². */
  accel: number;
  /** Comfortable braking, m/s². */
  brake: number;
  /** Bumper-to-bumper gap kept when stopped, metres. */
  minGap: number;
  /** Time gap kept behind a leader, seconds. */
  headway: number;
  /** Hardest braking it will ever ask for, m/s². */
  maxBrake: number;
}

export const IDM: IdmParams = { accel: 1.4, brake: 2.2, minGap: 2.5, headway: 1.3, maxBrake: 8 };

/**
 * Acceleration for speed `v` wanting `v0`, with `gap` metres to the leader's rear (Infinity:
 * none) closing at `dv` m/s (own speed minus the leader's).
 */
export function idmAccel(v: number, v0: number, gap: number, dv: number, p: IdmParams = IDM): number {
  const free = 1 - (Math.max(0, v) / Math.max(0.1, v0)) ** 4;
  if (!Number.isFinite(gap)) return Math.max(-p.maxBrake, p.accel * free);
  const want = p.minGap + Math.max(0, v * p.headway + (v * dv) / (2 * Math.sqrt(p.accel * p.brake)));
  const a = p.accel * (free - (want / Math.max(0.1, gap)) ** 2);
  return Math.min(p.accel, Math.max(-p.maxBrake, a));
}
