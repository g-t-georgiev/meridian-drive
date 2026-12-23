/**
 * The driving camera: behind and above the car, following its heading with a lag so turns
 * read as turns, pulled back a little with speed, and kept above the ground.
 *
 * It keeps the car in view: when something solid (a wall, a pillar, a bridge, a hillside) is
 * between the car and the camera's place, the camera moves in front of it at once, and eases
 * back when there is room again. Too close to see over the car, it rises and looks down
 * past the roof at the road ahead.
 */
import { lookAt, mat4, perspective, type Camera, type Vec3 } from '@meridian/render';

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

export class ChaseCamera implements Camera {
  /** Metres behind the car at rest, and how much further at 50 m/s. */
  distance = 6.2;
  speedPullback = 2.5;
  height = 1.9;
  /** Look this far above the car's origin. */
  lookHeight = 0.9;
  /** How fast the camera swings round to the car's heading (1/s). */
  yawStiffness = 4;
  /** Where the view is measured from, above the car's origin: just over the roof. */
  pivotHeight = 1.2;
  /** How fast it goes up over higher ground behind the car, and back down (1/s). */
  liftStiffness = 5;
  /** Room kept around the camera, metres: more than the near plane's corners need. */
  radius = 0.3;
  /** How fast it goes back out once there is room (1/s). */
  returnStiffness = 2.5;
  /** Closer to the car than this (metres behind its origin) the camera starts to rise, by up to `closeRise`. */
  closeDistance = 4;
  closeRise = 1.4;
  /** Up close it looks at the road this far ahead of the car, not at the roof under it. */
  closeLookAhead = 3;
  /** Ground up to this far above the car lifts the camera; anything higher is overhead (a bridge). */
  groundReach = 3.5;
  fovY = (55 * Math.PI) / 180;
  near = 0.1;
  far = 6000;
  /** The highest ground under a point that is no higher than `below`, to keep the camera above it. */
  ground: (x: number, z: number, below: number) => number = () => -Infinity;
  /** How far (0 to 1) a ball gets from one point to another before something solid stops it. */
  clear: (from: Vec3, to: Vec3, radius: number) => number = () => 1;

  readonly view = mat4();
  readonly proj = mat4();
  position: Vec3 = [0, 0, 0];
  private yaw = 0;
  /** How much of the way out from the car the camera is: 1 at its usual place. */
  private reach = 1;
  /** How far the ground behind the car lifts the camera, metres. */
  private lift = 0;
  private initialised = false;

  /**
   * Places the camera for a car at `target` (world position) heading `heading` (radians
   * about +Y, 0 = +Z) at `speed` m/s, `dt` seconds after the last update.
   */
  follow(target: Vec3, heading: number, speed: number, dt: number, aspect: number): this {
    const first = !this.initialised;
    if (first) {
      this.yaw = heading;
      this.initialised = true;
    }
    // Shortest way round, then ease towards it.
    const diff = Math.atan2(Math.sin(heading - this.yaw), Math.cos(heading - this.yaw));
    this.yaw += diff * (1 - Math.exp(-this.yawStiffness * dt));
    const back = this.distance + this.speedPullback * Math.min(1, Math.abs(speed) / 50);
    const [sin, cos] = [Math.sin(this.yaw), Math.cos(this.yaw)];
    const x = target[0] - sin * back;
    const z = target[2] - cos * back;
    // Over higher ground behind. The ground can step up or down (a ledge, a low ramp's edge), so ease.
    const usual = target[1] + this.height;
    const lift = Math.max(0, this.ground(x, z, target[1] + this.groundReach) + 0.6 - usual);
    this.lift = first ? lift : mix(this.lift, lift, 1 - Math.exp(-this.liftStiffness * dt));
    const y = usual + this.lift;

    // In front of whatever is in the way at once, back out gently.
    const pivot: Vec3 = [target[0], target[1] + this.pivotHeight, target[2]];
    const free = this.clear(pivot, [x, y, z], this.radius);
    const eased = this.reach + (1 - this.reach) * (1 - Math.exp(-this.returnStiffness * dt));
    this.reach = Math.min(free, eased);
    const eye: Vec3 = [mix(pivot[0], x, this.reach), mix(pivot[1], y, this.reach), mix(pivot[2], z, this.reach)];

    // Up close: rise, as far as there is headroom, and look past the car.
    const close = Math.max(0, 1 - (back * this.reach) / this.closeDistance);
    if (close > 0) {
      const rise = close * this.closeRise;
      eye[1] += rise * this.clear(eye, [eye[0], eye[1] + rise, eye[2]], this.radius);
    }
    const ahead = close * this.closeLookAhead;

    this.position = eye;
    const look: Vec3 = [target[0] + sin * ahead, target[1] + this.lookHeight, target[2] + cos * ahead];
    lookAt(this.view, this.position, look, [0, 1, 0]);
    perspective(this.proj, this.fovY, aspect, this.near, this.far);
    return this;
  }
}
