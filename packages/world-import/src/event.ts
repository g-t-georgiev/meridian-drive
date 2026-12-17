/**
 * Events: what the player can enter in a world, in `content/events/<world>/<id>.json`.
 *
 * An event is a course (`content/races/<world>/<course>.json`) raced in a particular way, with
 * medal times to beat:
 *
 * - `type`: how it is billed and listed: `race` (a street race), `time-attack` (against the
 *   clock, often a countdown course with bonus gates), `circuit` (laps), `challenge` (a
 *   free-roam challenge, e.g. off-road).
 * - `course`: the course id, in the same world.
 * - `car`: the car it is meant for (`hero`, the default, for now the only one).
 * - `traffic`: overrides the course's traffic level.
 * - `medals`: finish times for gold, silver and bronze, seconds (gold the fastest). Finishing
 *   slower than bronze still counts as finished; running out of time does not.
 * - `marker`: where its start marker stands, if not at the course's start line (x, z).
 */
import { TRAFFIC_LEVELS, type TrafficLevel } from './course.ts';

export const EVENT_SCHEMA_VERSION = 1;

export type EventType = 'race' | 'time-attack' | 'circuit' | 'challenge';
export const EVENT_TYPES: readonly EventType[] = ['race', 'time-attack', 'circuit', 'challenge'];

export interface EventMedals {
  gold: number;
  silver: number;
  bronze: number;
}

export interface EventDef {
  schemaVersion: 1;
  id: string;
  name: string;
  /** One line about it, for the events list. */
  description?: string;
  world: string;
  type: EventType;
  course: string;
  car?: string;
  traffic?: TrafficLevel;
  medals: EventMedals;
  marker?: [number, number];
}

/** 0 none (not finished), 1 bronze, 2 silver, 3 gold. */
export type Medal = 0 | 1 | 2 | 3;
export const MEDAL_NAMES = ['', 'Bronze', 'Silver', 'Gold'] as const;

/** The medal a finish time earns (seconds; `undefined` for a run that didn't finish). */
export function medalFor(medals: EventMedals, time: number | undefined): Medal {
  if (time === undefined || !Number.isFinite(time)) return 0;
  if (time <= medals.gold) return 3;
  if (time <= medals.silver) return 2;
  if (time <= medals.bronze) return 1;
  return 0;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Checks an event file. Throws with what is wrong. */
export function parseEvent(json: unknown): EventDef {
  const e = json as Partial<EventDef>;
  const fail = (why: string): never => {
    throw new Error(`event ${typeof e?.id === 'string' ? e.id : '?'}: ${why}`);
  };
  if (!e || typeof e !== 'object') fail('not an object');
  if (e.schemaVersion !== EVENT_SCHEMA_VERSION) fail(`schemaVersion ${String(e.schemaVersion)} is not supported`);
  if (typeof e.id !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(e.id)) fail('id must be lower-case words with dashes');
  if (typeof e.name !== 'string' || !e.name) fail('needs a name');
  if (typeof e.world !== 'string' || !e.world) fail('needs a world');
  if (!EVENT_TYPES.includes(e.type as EventType)) fail(`type must be one of ${EVENT_TYPES.join(', ')}`);
  if (typeof e.course !== 'string' || !e.course) fail('needs a course');
  if (e.car !== undefined && (typeof e.car !== 'string' || !e.car)) fail('car must be a car id');
  if (e.traffic !== undefined && !TRAFFIC_LEVELS.includes(e.traffic))
    fail(`traffic must be one of ${TRAFFIC_LEVELS.join(', ')}`);
  const m = e.medals;
  if (!m || !finite(m.gold) || !finite(m.silver) || !finite(m.bronze) || m.gold <= 0)
    fail('medals needs gold, silver and bronze times in seconds');
  if (!(m!.gold < m!.silver && m!.silver < m!.bronze)) fail('medal times must be gold < silver < bronze');
  if (e.marker !== undefined && !(Array.isArray(e.marker) && e.marker.length === 2 && e.marker.every(finite)))
    fail('marker must be [x, z]');
  return e as EventDef;
}
