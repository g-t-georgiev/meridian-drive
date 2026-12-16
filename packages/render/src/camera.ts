import { invert, lookAt, mat4, multiply, perspective, type Mat4, type Vec3 } from './math.ts';

export interface Camera {
  position: Vec3;
  view: Mat4;
  proj: Mat4;
}

/** A camera that circles a target: the garage view and the editor's 3D preview. */
export class OrbitCamera implements Camera {
  target: Vec3 = [0, 0, 0];
  yaw = 0.6;
  pitch = 0.25;
  distance = 7;
  fovY = (45 * Math.PI) / 180;
  near = 0.1;
  far = 5000;
  readonly view = mat4();
  readonly proj = mat4();
  position: Vec3 = [0, 0, 0];

  update(aspect: number): this {
    const cp = Math.cos(this.pitch);
    this.position = [
      this.target[0] + Math.sin(this.yaw) * cp * this.distance,
      this.target[1] + Math.sin(this.pitch) * this.distance,
      this.target[2] + Math.cos(this.yaw) * cp * this.distance,
    ];
    lookAt(this.view, this.position, this.target, [0, 1, 0]);
    perspective(this.proj, this.fovY, aspect, this.near, this.far);
    return this;
  }
}

export function viewProjection(c: Camera, out: Mat4 = mat4()): Mat4 {
  return multiply(out, c.proj, c.view);
}

export function inverseViewProjection(c: Camera, out: Mat4 = mat4()): Mat4 {
  return invert(out, viewProjection(c, out)) ?? out;
}
