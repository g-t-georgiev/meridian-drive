/**
 * The driving camera: behind and above the car, following its heading with a lag so turns
 * read as turns, pulled back a little with speed, and kept above the ground.
 */
import { lookAt, mat4, perspective, type Camera, type Vec3 } from '@meridian/render';

export class ChaseCamera implements Camera {
  /** Metres behind the car at rest, and how much further at 50 m/s. */
  distance = 6.2;
  speedPullback = 2.5;
  height = 1.9;
  /** Look this far above the car's origin. */
  lookHeight = 0.9;
  /** How fast the camera swings round to the car's heading (1/s). */
  yawStiffness = 4;
  fovY = (55 * Math.PI) / 180;
  near = 0.1;
  far = 6000;
  /** The ground's height under a point, to keep the camera above it. */
  ground: (x: number, z: number) => number = () => -Infinity;

  readonly view = mat4();
  readonly proj = mat4();
  position: Vec3 = [0, 0, 0];
  private yaw = 0;
  private initialised = false;

  /**
   * Places the camera for a car at `target` (world position) heading `heading` (radians
   * about +Y, 0 = +Z) at `speed` m/s, `dt` seconds after the last update.
   */
  follow(target: Vec3, heading: number, speed: number, dt: number, aspect: number): this {
    if (!this.initialised) {
      this.yaw = heading;
      this.initialised = true;
    }
    // Shortest way round, then ease towards it.
    const diff = Math.atan2(Math.sin(heading - this.yaw), Math.cos(heading - this.yaw));
    this.yaw += diff * (1 - Math.exp(-this.yawStiffness * dt));
    const back = this.distance + this.speedPullback * Math.min(1, Math.abs(speed) / 50);
    const x = target[0] - Math.sin(this.yaw) * back;
    const z = target[2] - Math.cos(this.yaw) * back;
    const y = Math.max(target[1] + this.height, this.ground(x, z) + 0.6);
    this.position = [x, y, z];
    lookAt(this.view, this.position, [target[0], target[1] + this.lookHeight, target[2]], [0, 1, 0]);
    perspective(this.proj, this.fovY, aspect, this.near, this.far);
    return this;
  }
}
