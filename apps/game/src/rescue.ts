/**
 * Rescue: a car that has left the ground for good (off the edge of the map, or through the
 * ground) is put back on a road. In a race the race does it, at the last gate (race/race.ts),
 * so a replay does the same on the same tick; `RescueSystem` covers all other driving.
 *
 * Everything here depends only on the simulation's state, never on time or frame rate.
 */
import { indexOf, Phase, System, type Query, type SystemContext } from '@meridian/ecs';
import { PhysicsService, PlayerControlled, Pose, RaceService, RescueService } from './components.ts';
import { nearestOnRoads, type Spawn } from './world-source.ts';

/** Metres below both the nearest road and the ground (if there is any) that count as fallen. */
export const FALLEN_BELOW = 20;
/** And still falling at least this fast, m/s: a car standing under a high bridge has not fallen. */
export const FALLEN_SPEED = 12;
/** How far in from the place it fell off the car is put back, metres. */
const INSET = 20;

export type RescueRoads = Parameters<typeof nearestOnRoads>[0];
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

/**
 * Where to put back a car that fell at (x, z): on the nearest road, a little way in from
 * there and facing away from it, so that it doesn't drive straight off again.
 */
export function rescueSpot([x, z]: readonly [number, number], roads: RescueRoads, ground: GroundHeight): Spawn {
  const away = (s: Spawn): Spawn => {
    const d = (s.position[0] - x) * Math.sin(s.yaw) + (s.position[2] - z) * Math.cos(s.yaw);
    return d < 0 ? { ...s, yaw: s.yaw + Math.PI } : s;
  };
  // Along the road from the edge, until there is ground under the whole car.
  let { position: at, yaw } = away(nearestOnRoads(roads, [x, z]));
  for (let k = 0; k < 10; k++) {
    ({ position: at, yaw } = away(
      nearestOnRoads(roads, [at[0] + Math.sin(yaw) * INSET, at[2] + Math.cos(yaw) * INSET]),
    ));
    const solid = [-4, 0, 4].every((d) => !Number.isNaN(ground(at[0] + Math.sin(yaw) * d, at[2] + Math.cos(yaw) * d)));
    if (solid) break;
  }
  // Without ground loaded near here, `Game.placeCar` waits for it.
  return { position: at, yaw };
}

/** Puts the player's car back on a road when it has fallen, outside of a race run. */
export class RescueSystem extends System {
  readonly phase = Phase.PostSimulation;
  /** After the race system, which rescues the car itself while a run is on. */
  readonly order = 6;
  private query!: Query;

  init({ world }: SystemContext): void {
    this.query = world.query([Pose, PlayerControlled]);
  }

  update({ world, services, dt }: SystemContext): void {
    if (this.query.size === 0) return;
    if (services.has(RaceService) && services.get(RaceService).run?.recording) return;
    const i = indexOf(this.query.entities[0]);
    const p = world.store(Pose);
    const physics = services.get(PhysicsService);
    const ground: GroundHeight = (x, z) => physics.ground_height(x, z);
    const rescue = services.get(RescueService);
    const roads = rescue.roads;
    if (!hasFallen([p.x[i], p.y[i], p.z[i]], (p.py[i] - p.y[i]) / dt, roads, ground)) return;
    const spot = rescueSpot([p.x[i], p.z[i]], roads, ground);
    rescue.placeCar(spot.position[0], spot.position[2], spot.yaw);
  }
}
