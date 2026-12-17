/**
 * The editor's camera: it orbits a target point on the ground. Pitch runs from near
 * top-down (the whole map) to a few degrees above the horizon (street level); distance runs
 * from a few metres to tens of kilometres, and zooming eases towards the point under the
 * cursor. Near and far planes follow the distance so depth stays precise at every scale.
 */
import { lookAt, mat4, perspective, type Camera, type Vec3 } from '@meridian/render';

export const MIN_DISTANCE = 4;
export const MAX_DISTANCE = 40_000;
export const MIN_PITCH = (4 * Math.PI) / 180;
export const MAX_PITCH = (89 * Math.PI) / 180;

export interface Ray {
  origin: Vec3;
  /** Unit direction. */
  dir: Vec3;
}

export class EditorCamera implements Camera {
  target: Vec3 = [0, 0, 0];
  /** Radians about +Y; 0 looks towards +Z (south), with north at the top of the screen at 0. */
  yaw = Math.PI;
  pitch = MAX_PITCH;
  distance = 2000;
  fovY = (50 * Math.PI) / 180;
  width = 800;
  height = 600;
  readonly view = mat4();
  readonly proj = mat4();
  position: Vec3 = [0, 0, 0];
  /** Where an eased zoom is heading (distance and target), if one is under way. */
  private goal?: { distance: number; target: Vec3 };

  update(): this {
    const cp = Math.cos(this.pitch);
    const [x, y, z] = this.target;
    this.position = [
      x - Math.sin(this.yaw) * cp * this.distance,
      y + Math.sin(this.pitch) * this.distance,
      z - Math.cos(this.yaw) * cp * this.distance,
    ];
    // Looking straight down needs an up vector other than +Y.
    const up: Vec3 = this.pitch > MAX_PITCH - 1e-3 ? [Math.sin(this.yaw), 0, Math.cos(this.yaw)] : [0, 1, 0];
    lookAt(this.view, this.position, this.target, up);
    const near = Math.max(0.05, this.distance * 0.002);
    perspective(this.proj, this.fovY, this.width / this.height, near, Math.max(20_000, this.distance * 30));
    return this;
  }

  /** Advances an eased zoom by `dt` seconds; true while it is still moving. */
  step(dt: number): boolean {
    if (!this.goal) return false;
    const k = 1 - Math.exp(-14 * dt);
    this.distance += (this.goal.distance - this.distance) * k;
    for (let i = 0; i < 3; i++) this.target[i] += (this.goal.target[i] - this.target[i]) * k;
    if (Math.abs(this.goal.distance - this.distance) < this.distance * 1e-3) {
      this.distance = this.goal.distance;
      this.target = [...this.goal.target];
      this.goal = undefined;
    }
    this.update();
    return true;
  }

  /** A ray from the eye through screen pixel (sx, sy). */
  ray(sx: number, sy: number): Ray {
    this.update();
    const ndcX = (sx / this.width) * 2 - 1;
    const ndcY = 1 - (sy / this.height) * 2;
    const t = Math.tan(this.fovY / 2);
    const aspect = this.width / this.height;
    // Camera basis from the view matrix (rows of its rotation part, column-major storage).
    const v = this.view;
    const right: Vec3 = [v[0], v[4], v[8]];
    const up: Vec3 = [v[1], v[5], v[9]];
    const back: Vec3 = [v[2], v[6], v[10]];
    const d: Vec3 = [0, 1, 2].map((i) => right[i] * ndcX * t * aspect + up[i] * ndcY * t - back[i]) as Vec3;
    const len = Math.hypot(...d);
    return { origin: [...this.position], dir: [d[0] / len, d[1] / len, d[2] / len] };
  }

  /** The screen pixel of a world point (and whether it is in front of the camera). */
  project(p: Vec3): { x: number; y: number; visible: boolean } {
    const v = this.view;
    const q = [0, 1, 2, 3].map((r) => v[r] * p[0] + v[4 + r] * p[1] + v[8 + r] * p[2] + v[12 + r]);
    const c = [0, 1, 3].map(
      (r) => this.proj[r] * q[0] + this.proj[4 + r] * q[1] + this.proj[8 + r] * q[2] + this.proj[12 + r] * q[3],
    );
    const w = c[2];
    return { x: ((c[0] / w + 1) / 2) * this.width, y: ((1 - c[1] / w) / 2) * this.height, visible: w > 0 };
  }

  /**
   * Whether an axis-aligned box can be on screen: tested against the frustum's four side
   * planes (conservative: a box near a corner may pass).
   */
  boxVisible(min: Vec3, max: Vec3): boolean {
    const [v, p] = [this.view, this.proj];
    // Rows of proj × view (column-major).
    const row = (r: number) =>
      [0, 1, 2, 3].map(
        (c) => p[r] * v[c * 4] + p[4 + r] * v[c * 4 + 1] + p[8 + r] * v[c * 4 + 2] + p[12 + r] * v[c * 4 + 3],
      );
    const [r0, r1, r3] = [row(0), row(1), row(3)];
    for (const [s, r] of [
      [1, r0],
      [-1, r0],
      [1, r1],
      [-1, r1],
    ] as const) {
      const n = [r3[0] + s * r[0], r3[1] + s * r[1], r3[2] + s * r[2], r3[3] + s * r[3]];
      // The box corner furthest along the plane's normal.
      const x = n[0] >= 0 ? max[0] : min[0];
      const y = n[1] >= 0 ? max[1] : min[1];
      const z = n[2] >= 0 ? max[2] : min[2];
      if (n[0] * x + n[1] * y + n[2] * z + n[3] < 0) return false;
    }
    return true;
  }

  /** Metres per pixel at a distance from the eye. */
  metresPerPixel(distance = this.distance): number {
    return (2 * distance * Math.tan(this.fovY / 2)) / this.height;
  }

  orbit(dx: number, dy: number): void {
    this.goal = undefined;
    this.yaw -= dx * 0.005;
    this.pitch = Math.min(MAX_PITCH, Math.max(MIN_PITCH, this.pitch + dy * 0.005));
    this.update();
  }

  /** Moves the target along the ground by a screen-space drag. */
  pan(dx: number, dy: number): void {
    this.goal = undefined;
    const m = this.metresPerPixel();
    const [s, c] = [Math.sin(this.yaw), Math.cos(this.yaw)];
    // Screen right is (-cos, sin) on the ground at this yaw; screen up is (sin, cos).
    this.target[0] += (dx * c - (dy * s) / Math.max(0.3, Math.sin(this.pitch))) * m * 1;
    this.target[2] += (-dx * s - (dy * c) / Math.max(0.3, Math.sin(this.pitch))) * m * 1;
    this.update();
  }

  /**
   * Zooms by `factor` (> 1 zooms in), easing towards `towards` (the ground point under the
   * cursor) so it stays under the cursor.
   */
  zoom(factor: number, towards?: Vec3): void {
    const from = this.goal ?? { distance: this.distance, target: [...this.target] as Vec3 };
    const distance = Math.min(MAX_DISTANCE, Math.max(MIN_DISTANCE, from.distance / factor));
    const k = 1 - distance / from.distance;
    const target: Vec3 = towards
      ? ([0, 1, 2].map((i) => from.target[i] + (towards[i] - from.target[i]) * k) as Vec3)
      : from.target;
    this.goal = { distance, target };
  }

  /** Frames a world rectangle from above. */
  fit(minX: number, minZ: number, maxX: number, maxZ: number, groundY = 0): void {
    this.goal = undefined;
    this.target = [(minX + maxX) / 2, groundY, (minZ + maxZ) / 2];
    this.pitch = MAX_PITCH;
    const span = Math.max(maxX - minX, ((maxZ - minZ) * this.width) / this.height);
    this.distance = Math.min(MAX_DISTANCE, (span * 0.6) / Math.tan(this.fovY / 2) / (this.width / this.height));
    this.update();
  }

  /** Flies to look at a point from close by. */
  focus(p: Vec3, distance = 80): void {
    this.pitch = Math.max(this.pitch > 1.2 ? 0.75 : this.pitch, MIN_PITCH);
    this.goal = { distance, target: [...p] };
  }
}
