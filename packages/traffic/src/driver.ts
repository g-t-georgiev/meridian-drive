/**
 * Drives a physics car along a traffic car's lanes: pure-pursuit steering towards a point
 * ahead on its lanes, and pedals for the acceleration the traffic model asks for. Holding at
 * a stop uses the handbrake, since holding the brake at a standstill would put an automatic
 * gearbox into reverse.
 */
import type { Traffic, TrafficCar } from './traffic.ts';

export interface DriverPedals {
  throttle: number;
  brake: number;
  /** -1 .. 1, positive left. */
  steer: number;
  handbrake: number;
}

/** What the driver needs to know of the car. */
export interface CarGeometry {
  /** Front to rear axle, metres. */
  wheelbase: number;
  /** Full steering lock, radians. */
  maxSteer: number;
}

/** The car's pose in the physics: centre (x, z), heading (radians from +z, positive left), speed. */
export interface CarPose {
  x: number;
  z: number;
  heading: number;
  speed: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

export class LaneDriver {
  readonly car: CarGeometry;

  constructor(car: CarGeometry) {
    this.car = car;
  }

  /** Pedals and steering for `car` (synced to `pose`) this step. */
  drive(traffic: Traffic, car: TrafficCar, pose: CarPose, out: DriverPedals): DriverPedals {
    const lookahead = clamp(4 + 0.7 * pose.speed, 6, 28);
    const target = traffic.pointAhead(car, lookahead);
    // Moved over in its lane (`dodge`, positive left): aim that far to the side.
    target.x += target.dz * car.dodge;
    target.z -= target.dx * car.dodge;
    const alpha = wrap(Math.atan2(target.x - pose.x, target.z - pose.z) - pose.heading);
    const distance = Math.max(1, Math.hypot(target.x - pose.x, target.z - pose.z));
    const angle = Math.atan2(2 * this.car.wheelbase * Math.sin(alpha), distance);
    out.steer = clamp(angle / this.car.maxSteer, -1, 1);
    const a = car.a;
    if (a < -0.25) {
      out.throttle = 0;
      out.brake = clamp(-a / 7, 0.05, 1);
    } else {
      out.throttle = clamp(0.12 + a / 2.5, 0, 1);
      out.brake = 0;
    }
    // Stopped and meant to stay stopped: the handbrake, not the brake.
    const holding = pose.speed < 0.6 && a <= 0.05;
    out.handbrake = holding ? 1 : 0;
    if (holding) [out.throttle, out.brake] = [0, 0];
    return out;
  }
}
