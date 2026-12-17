/**
 * AI traffic in a race: how much there is, and what it starts from.
 *
 * A race's traffic is a fresh traffic model per attempt, seeded from the course (or, for a
 * replay, from the ghost), and stepped on exactly the ticks of the run. Its settings are fixed
 * here rather than taken from the quality tier, so a run driven on a phone replays the same
 * on a desktop. With the same seed, the same driving and the same physics, the traffic does
 * the same, and so does the car it bumps into.
 */
import { courseTrafficSeed, type Course, type TrafficLevel } from './course.ts';
import type { TrafficSettings } from '../traffic/traffic-system.ts';

/** The traffic a run was driven in (kept with its ghost). */
export interface RaceTraffic {
  level: Exclude<TrafficLevel, 'off'>;
  seed: number;
}

/** Cars around the player, how many of the nearest are driven in the physics, and how far out. */
export const RACE_TRAFFIC: Record<RaceTraffic['level'], Omit<TrafficSettings, 'seed'>> = {
  light: { density: 10, physical: 3, radius: 300, ahead: 150 },
  normal: { density: 22, physical: 5, radius: 300, ahead: 150 },
};

/**
 * The traffic level a course races in: its own `traffic`, or by default `normal` for a sprint
 * (a street race) and `off` for a circuit (a closed track).
 */
export function trafficLevel(course: Course): TrafficLevel {
  return course.traffic ?? (course.kind === 'sprint' ? 'normal' : 'off');
}

/** A course's race traffic, or undefined when it races on empty roads. */
export function courseTraffic(course: Course): RaceTraffic | undefined {
  const level = trafficLevel(course);
  return level === 'off' ? undefined : { level, seed: courseTrafficSeed(course) };
}

/** The traffic model's settings for a race. */
export function raceTrafficSettings(traffic: RaceTraffic): TrafficSettings {
  return { seed: traffic.seed, ...RACE_TRAFFIC[traffic.level] };
}
