/**
 * The events' systems:
 *
 * - `EventSystem` (PostSimulation, after the race system): enters an event when the player
 *   drives into its marker (or picks it from the list), and scores its results;
 * - `EventMarkerSystem` (Render): stands a glowing marker at each event's start while no race
 *   is on, nearby ones only;
 * - `EventsHudSystem` (Ui): the events list, the prompt near a marker and the medal.
 */
import { indexOf, Phase, System, type SystemContext, type World } from '@meridian/ecs';
import { fromTRS, mat4, worldMatrices, writeGlb, type DrawItem, type Material } from '@meridian/render';
import type { EventType } from '@meridian/world-import/browser';
import { MeshBuilder, type V3 } from '@meridian/world-render';
import {
  CarTelemetry,
  EventsHudService,
  EventsService,
  PlayerControlled,
  Pose,
  RaceService,
  SceneService,
} from '../components.ts';
import { ENTER_RADIUS } from './director.ts';
import { eventsReadout } from './events-hud.ts';

function player(world: World): { x: number; z: number; speed: number } | undefined {
  const q = world.query([PlayerControlled, Pose]);
  if (!q.size) return undefined;
  const e = q.entities[0];
  const i = indexOf(e);
  const p = world.store(Pose);
  return { x: p.x[i], z: p.z[i], speed: Math.abs(world.get(e, CarTelemetry)?.state[10] ?? 0) };
}

export class EventSystem extends System {
  readonly phase = Phase.PostSimulation;
  readonly order = 6;

  update({ world, services }: SystemContext): void {
    services.tryGet(EventsService)?.update(player(world));
  }
}

/** Marker colours by event type. */
const TYPE_COLOURS: Record<EventType, V3> = {
  race: [0.95, 0.3, 0.15],
  'time-attack': [0.95, 0.75, 0.1],
  circuit: [0.2, 0.55, 1],
  challenge: [0.55, 0.85, 0.2],
};

/**
 * A start marker: a ring on the ground `ENTER_RADIUS` across and a tall beam of light in its
 * middle, at the origin. One model per event type (its colour).
 */
export function markerGlb(type: EventType): Uint8Array {
  const [ring, beam] = [new MeshBuilder(), new MeshBuilder()];
  const n = 24;
  for (let k = 0; k < n; k++) {
    const [a, b] = [(k / n) * 2 * Math.PI, ((k + 1) / n) * 2 * Math.PI];
    const at = (r: number, t: number, y: number): V3 => [Math.cos(t) * r, y, Math.sin(t) * r];
    const [r0, r1] = [ENTER_RADIUS - 0.35, ENTER_RADIUS];
    ring.quad(at(r0, a, 0.08), at(r0, b, 0.08), at(r1, b, 0.08), at(r1, a, 0.08));
    ring.quad(at(r0, b, 0.08), at(r0, a, 0.08), at(r1, a, 0.08), at(r1, b, 0.08));
  }
  const h = 14;
  for (let k = 0; k < 8; k++) {
    const [a, b] = [(k / 8) * 2 * Math.PI, ((k + 1) / 8) * 2 * Math.PI];
    const at = (t: number, y: number): V3 => [Math.cos(t) * 0.6, y, Math.sin(t) * 0.6];
    beam.quad(at(a, 0), at(b, 0), at(b, h), at(a, h));
    beam.quad(at(b, 0), at(a, 0), at(a, h), at(b, h));
  }
  const [r, g, b] = TYPE_COLOURS[type];
  const glow = (name: string, k: number, opacity: number): Material => ({
    name,
    baseColor: [r, g, b, 1],
    metallic: 0,
    roughness: 0.6,
    emissive: [r * k, g * k, b * k],
    clearcoat: 0,
    clearcoatRoughness: 0,
    opacity,
  });
  return writeGlb(
    { name: 'event-marker', mesh: { name: 'event-marker', primitives: [ring.primitive(0), beam.primitive(1)] } },
    [glow('ring', 2.5, 1), glow('beam', 1.6, 0.45)],
  );
}

/** Markers are drawn within this distance of the player, metres. */
const MARKER_RANGE = 600;

export class EventMarkerSystem extends System {
  readonly phase = Phase.Render;
  readonly order = 3;
  private readonly root = mat4();
  /** One draw item per event (filled in by the game once the models are made). */
  readonly items = new Map<string, DrawItem>();

  update({ world, services }: SystemContext): void {
    const events = services.tryGet(EventsService);
    const scene = services.tryGet(SceneService);
    if (!events || !scene) return;
    const racing = !!services.tryGet(RaceService)?.course;
    const p = player(world);
    for (const { event, marker } of events.entries) {
      const item = this.items.get(event.id);
      if (!item) continue;
      const show = !racing && !!p && Math.hypot(p.x - marker[0], p.z - marker[1]) < MARKER_RANGE;
      if (!show) {
        scene.delete(item);
        continue;
      }
      const y = events.groundHeight(marker[0], marker[1]);
      fromTRS(this.root, [marker[0], y, marker[1]], [0, 0, 0, 1], [1, 1, 1]);
      worldMatrices(item.model.asset, this.root, item.matrices);
      scene.add(item);
    }
  }
}

export class EventsHudSystem extends System {
  readonly phase = Phase.Ui;
  readonly order = 2;

  update({ world, services }: SystemContext): void {
    const events = services.tryGet(EventsService);
    const hud = services.tryGet(EventsHudService);
    if (!events || !hud) return;
    hud.onPick ??= (id) => {
      events.requested = id;
    };
    hud.show(eventsReadout(events, player(world), !!services.tryGet(RaceService)?.course));
  }
}
