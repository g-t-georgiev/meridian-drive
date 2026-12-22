/**
 * Rescue: a car that has left the ground for good (off the edge of the map, or through the
 * ground) is put back where it came from. In a race that is the last gate, and the race does it
 * (race/race.ts), so a replay does the same on the same tick. In all other driving
 * `RescueSystem` keeps a trail of where the car was last on a road, and puts it back there,
 * in the same lane and facing the way it was going.
 *
 * Everything here depends only on the simulation's state, never on time or frame rate.
 */
import { indexOf, Phase, System, type Query, type SystemContext } from '@meridian/ecs';
import { PhysicsService, PlayerControlled, Pose, RaceService, RescueService } from './components.ts';
import { headingOf } from './systems.ts';
import { nearestOnRoads, type Spawn } from './world-source.ts';

/** Metres below both the nearest road and the ground (if there is any) that count as fallen. */
export const FALLEN_BELOW = 20;
/** And still falling at least this fast, m/s: a car standing under a high bridge has not fallen. */
export const FALLEN_SPEED = 12;
/** The car goes back at least this far before the last place it was on the road, metres. */
const BACK = 20;
/** The trail: a spot every `SPACING` metres, the last `TRAIL` of them. */
const SPACING = 2;
const TRAIL = 40;
/** Further than this in one tick, metres, is not driving. */
const MOVED = 5;
/** No traffic car's centre within this of the spot, metres. */
export const SPOT_CLEAR = 7;
/** Without a trail: how far in from the place it fell off the car is put back, metres. */
const INSET = 20;

export type RescueRoads = readonly {
  tunnel: boolean;
  lanesForward: number;
  lanesBackward: number;
  laneWidth: number;
  points: [number, number, number][];
}[];

/** What the rescue needs of the game. */
export interface RescueHost {
  roads: RescueRoads;
  placeCar(x: number, z: number, yaw: number): void;
  /** Whether a traffic car is in the way at (x, z). */
  occupied(x: number, z: number): boolean;
}

/** A place the car stood or drove, and its heading there. */
export interface Spot {
  x: number;
  z: number;
  yaw: number;
}
/** The ground's height at (x, z), NaN where there is none. */
export type GroundHeight = (x: number, z: number) => number;

/** Whether a car at (x, y, z), falling at `fallSpeed` m/s, has left the world. */
export function hasFallen(
  [x, y, z]: readonly [number, number, number],
  fallSpeed: number,
  roads: RescueRoads,
  ground: GroundHeight,
): boolean {
  // Cheapest first: hardly any tick gets past the speed.
  if (fallSpeed < FALLEN_SPEED) return false;
  const h = ground(x, z);
  if (!Number.isNaN(h) && y > h - FALLEN_BELOW) return false;
  return y < nearestOnRoads(roads, [x, z]).position[1] - FALLEN_BELOW;
}

/** Whether (x, z) is on the roadway of a road whose surface is within 2 m of height `y`. */
export function onRoad(roads: RescueRoads, x: number, y: number, z: number): boolean {
  for (const e of roads) {
    if (e.tunnel) continue;
    const half = (Math.max(2, e.lanesForward + e.lanesBackward) * e.laneWidth) / 2;
    for (let i = 0; i + 1 < e.points.length; i++) {
      const [a, b] = [e.points[i], e.points[i + 1]];
      const [dx, dz] = [b[0] - a[0], b[2] - a[2]];
      const len2 = dx * dx + dz * dz;
      const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - a[0]) * dx + (z - a[2]) * dz) / len2)) : 0;
      if (Math.hypot(a[0] + dx * t - x, a[2] + dz * t - z) > half) continue;
      if (Math.abs(a[1] + (b[1] - a[1]) * t - y) < 2) return true;
    }
  }
  return false;
}

/** The places the car was last on a road, oldest first. */
export class Trail {
  private readonly spots: Spot[] = [];

  add(spot: Spot): void {
    const last = this.spots[this.spots.length - 1];
    if (last && Math.hypot(spot.x - last.x, spot.z - last.z) < SPACING) return;
    this.spots.push(spot);
    if (this.spots.length > TRAIL) this.spots.shift();
  }

  clear(): void {
    this.spots.length = 0;
  }

  /**
   * Where to put the car back: the newest spot at least `BACK` metres from the last one that
   * nothing is in the way of, or the oldest there is. None without a trail.
   */
  spot(occupied: (x: number, z: number) => boolean): Spot | undefined {
    const last = this.spots[this.spots.length - 1];
    if (!last) return undefined;
    for (let k = this.spots.length - 1; k >= 0; k--) {
      const s = this.spots[k];
      if (Math.hypot(s.x - last.x, s.z - last.z) >= BACK && !occupied(s.x, s.z)) return s;
    }
    return this.spots[0];
  }
}

/**
 * Without a trail (the car never was on a road): where to put back a car that fell at (x, z), on
 * the nearest road, a little way in from there and facing away from it, so that it doesn't drive
 * straight off again. Never the wrong way along a one-way road: another road is used instead.
 */
export function rescueSpot([x, z]: readonly [number, number], roads: RescueRoads, ground: GroundHeight): Spawn {
  const dist = (s: Spawn, [px, pz]: readonly [number, number]) => Math.hypot(s.position[0] - px, s.position[2] - pz);
  // The nearest place on a road from which the traffic's way leads away from the drop.
  const nearest = (from: [number, number]): Spawn => {
    let best: Spawn | undefined;
    for (const e of roads) {
      if (e.tunnel) continue;
      const s = nearestOnRoads([e], from);
      if (best && dist(s, from) >= dist(best, from)) continue;
      const back = (s.position[0] - x) * Math.sin(s.yaw) + (s.position[2] - z) * Math.cos(s.yaw) < 0;
      if ((back ? e.lanesBackward : e.lanesForward) === 0) continue;
      best = back ? { ...s, yaw: s.yaw + Math.PI } : s;
    }
    return best ?? nearestOnRoads(roads, from);
  };
  // Along the road from the edge, until there is ground under the whole car.
  let { position: at, yaw } = nearest([x, z]);
  for (let k = 0; k < 10; k++) {
    ({ position: at, yaw } = nearest([at[0] + Math.sin(yaw) * INSET, at[2] + Math.cos(yaw) * INSET]));
    const solid = [-4, 0, 4].every((d) => !Number.isNaN(ground(at[0] + Math.sin(yaw) * d, at[2] + Math.cos(yaw) * d)));
    if (solid) break;
  }
  // Without ground loaded near here, `Game.placeCar` waits for it.
  return { position: at, yaw };
}

/** Puts the player's car back where it came from when it has fallen, outside of a race run. */
export class RescueSystem extends System {
  readonly phase = Phase.PostSimulation;
  /** After the race system, which rescues the car itself while a run is on. */
  readonly order = 6;
  /** Ticks between looks at whether the car is on a road (a tenth of a second). */
  private readonly interval = 12;
  private readonly trail = new Trail();
  private query!: Query;

  init({ world }: SystemContext): void {
    this.query = world.query([Pose, PlayerControlled]);
  }

  update({ world, services, dt, tick }: SystemContext): void {
    if (this.query.size === 0) return;
    const i = indexOf(this.query.entities[0]);
    const p = world.store(Pose);
    const [x, y, z] = [p.x[i], p.y[i], p.z[i]];
    const physics = services.get(PhysicsService);
    const ground: GroundHeight = (gx, gz) => physics.ground_height(gx, gz);
    const host = services.get(RescueService);
    // Put somewhere else since the last look (a race's start, a reset): a new trail from there.
    if (this.last && Math.hypot(x - this.last[0], z - this.last[1]) > MOVED) this.trail.clear();
    this.last = [x, z];
    if (tick % this.interval === 0) {
      const up = 1 - 2 * (p.qx[i] ** 2 + p.qz[i] ** 2);
      // Upright, on the ground and on a road.
      if (up > 0.8 && Math.abs(y - ground(x, z)) < 1.5 && onRoad(host.roads, x, y, z))
        this.trail.add({ x, z, yaw: headingOf([p.qx[i], p.qy[i], p.qz[i], p.qw[i]]) });
    }
    if (services.has(RaceService) && services.get(RaceService).run?.recording) return;
    if (!hasFallen([x, y, z], (p.py[i] - y) / dt, host.roads, ground)) return;
    const back = this.trail.spot((sx, sz) => host.occupied(sx, sz));
    if (back) return host.placeCar(back.x, back.z, back.yaw);
    const spot = rescueSpot([x, z], host.roads, ground);
    host.placeCar(spot.position[0], spot.position[2], spot.yaw);
  }

  private last?: [number, number];
}
