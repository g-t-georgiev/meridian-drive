/**
 * The pedestrians' perception overlay (layer 1, docs/pedestrians.md), shown with `?pedlab`
 * or `?peddebug`: per pedestrian near the camera, its view cone (how far it sees, how wide:
 * narrow on a phone), a line to each car it has noticed, and its top threat (time to
 * collision, scare, whether it has reacted yet).
 *
 * `pedDebugReadout` works out what to draw, in screen space; `PedDebugView` draws it on a
 * canvas over the game; `PedDebugSystem` runs them each frame.
 */
import { indexOf, Phase, System, type SystemContext } from '@meridian/ecs';
import { viewProjection, type Camera, type Mat4 } from '@meridian/render';
import type { Crowd, Pedestrian, Threat, Traits } from '@meridian/traffic';
import {
  CameraService,
  PedestrianService,
  PhysicsService,
  PlayerControlled,
  Pose,
  TrafficService,
} from '../components.ts';
import { headingOf } from '../systems.ts';
import { PLAYER_VEHICLE } from './pedestrians.ts';

/** Shown for pedestrians within this distance of the camera, metres. */
export const DEBUG_RANGE = 45;
/** Cones are drawn this long at most (the real reach is in the label), metres. */
const CONE_DRAWN = 10;
const CONE_STEPS = 10;
/** Labelled within this distance of the camera (and anywhere when frightened), metres. */
const LABEL_RANGE = 18;

export interface PedDebugShape {
  /** Screen points (pixels). */
  points: [number, number][];
  closed: boolean;
  /** CSS colour. */
  colour: string;
  width: number;
}

export interface PedDebugLabel {
  x: number;
  y: number;
  lines: string[];
  colour: string;
}

export interface PedDebugReadout {
  shapes: PedDebugShape[];
  labels: PedDebugLabel[];
}

/** Scare 0 .. 1 as a colour, green to red. */
export function scareColour(scare: number, alpha = 1): string {
  const s = Math.max(0, Math.min(1, scare));
  return `rgba(${Math.round(80 + 175 * s)}, ${Math.round(220 - 170 * s)}, 70, ${alpha})`;
}

/** One line of a threat: time to collision (or the miss distance), scare and state. */
export function threatLine(t: Threat): string {
  const when = Number.isFinite(t.ttc) ? `hit in ${t.ttc.toFixed(1)} s` : `passes ${t.miss.toFixed(1)} m off`;
  const how = [t.seen ? 'sees' : '', t.heard ? 'hears' : ''].filter(Boolean).join('+') || 'remembers';
  const state = t.reacted
    ? Number.isFinite(t.margin)
      ? `reacted, ${t.margin.toFixed(1)} s to act`
      : 'reacted'
    : 'not yet reacted';
  return `${when} · scare ${t.scare.toFixed(2)} · ${how} · ${state}`;
}

/** A pedestrian's traits in one line. */
export function traitsLine(t: Traits): string {
  return `reacts ${t.reaction.toFixed(2)} s · attentive ${t.attentiveness.toFixed(2)}${t.onPhone ? ' · on phone' : ''} · agile ${t.agility.toFixed(2)}`;
}

/** World point (x, y, z) to screen pixels, or undefined behind the camera. */
export function toScreen(m: Mat4, x: number, y: number, z: number, w: number, h: number): [number, number] | undefined {
  const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
  if (cw <= 0.05) return undefined;
  const cx = (m[0] * x + m[4] * y + m[8] * z + m[12]) / cw;
  const cy = (m[1] * x + m[5] * y + m[9] * z + m[13]) / cw;
  return [((cx + 1) / 2) * w, ((1 - cy) / 2) * h];
}

/** What to draw for the crowd's pedestrians near the camera. */
export function pedDebugReadout(
  crowd: Crowd,
  camera: Camera,
  size: { w: number; h: number },
  ground: (x: number, z: number) => number,
  carAt: (id: number) => { x: number; y: number; z: number } | undefined,
): PedDebugReadout {
  const out: PedDebugReadout = { shapes: [], labels: [] };
  const perception = crowd.perception;
  if (!perception) return out;
  const m = viewProjection(camera);
  const [cx, , cz] = camera.position;
  const p = { x: 0, y: 0, z: 0, dx: 0, dz: 1 };
  for (const ped of crowd.peds) {
    crowd.position(ped, p);
    if (Math.hypot(p.x - cx, p.z - cz) > DEBUG_RANGE) continue;
    const y = ground(p.x, p.z) + 0.05;
    const traits = perception.traits(ped.id);
    const top = ped.threats[0];
    const colour = top ? scareColour(top.scare, 0.9) : 'rgba(220, 220, 230, 0.5)';
    // The view cone, drawn short; its real reach is in the label.
    const facing = Math.atan2(p.dx, p.dz);
    const half = traits.onPhone ? 0.6 : 1.75;
    const reach = Math.min(CONE_DRAWN, 70 * traits.attentiveness);
    const cone: [number, number][] = [];
    const apex = toScreen(m, p.x, y, p.z, size.w, size.h);
    if (!apex) continue;
    cone.push(apex);
    for (let k = 0; k <= CONE_STEPS; k++) {
      const a = facing - half + (2 * half * k) / CONE_STEPS;
      const s = toScreen(m, p.x + Math.sin(a) * reach, y, p.z + Math.cos(a) * reach, size.w, size.h);
      if (s) cone.push(s);
    }
    out.shapes.push({ points: cone, closed: true, colour, width: top?.reacted ? 2 : 1 });
    // A line to each car it sees or hears now (not those only remembered).
    for (const t of ped.threats) {
      if (!t.seen && !t.heard) continue;
      const car = carAt(t.car);
      const end = car && toScreen(m, car.x, car.y + 0.5, car.z, size.w, size.h);
      const start = toScreen(m, p.x, y + 1.6, p.z, size.w, size.h);
      if (end && start)
        out.shapes.push({
          points: [start, end],
          closed: false,
          colour: scareColour(t.scare, 0.8),
          width: t.reacted ? 2 : 1,
        });
    }
    // Labels for the frightened and the near only, so they stay readable.
    const near = Math.hypot(p.x - cx, p.z - cz) < LABEL_RANGE;
    const head = (near || (top?.scare ?? 0) > 0) && toScreen(m, p.x, y + 2.1, p.z, size.w, size.h);
    if (head) out.labels.push({ x: head[0], y: head[1], lines: label(ped, traits), colour });
  }
  return out;
}

function label(ped: Pedestrian, traits: Traits): string[] {
  const lines = [`#${ped.id} ${ped.state} · ${traitsLine(traits)}`];
  if (ped.threats[0]) lines.push(threatLine(ped.threats[0]));
  if (ped.threats.length > 1) lines.push(`+${ped.threats.length - 1} more noticed`);
  return lines;
}

/** Draws the readout on a canvas over the game. */
export class PedDebugView {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;

  constructor(doc: Document) {
    this.canvas = doc.createElement('canvas');
    this.canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:5';
    doc.body.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d')!;
  }

  /** The canvas size in CSS pixels. */
  get size(): { w: number; h: number } {
    return { w: this.canvas.clientWidth, h: this.canvas.clientHeight };
  }

  show(r: PedDebugReadout): void {
    const { canvas, ctx } = this;
    const ratio = window.devicePixelRatio || 1;
    const [w, h] = [Math.round(canvas.clientWidth * ratio), Math.round(canvas.clientHeight * ratio)];
    if (canvas.width !== w || canvas.height !== h) [canvas.width, canvas.height] = [w, h];
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
    for (const s of r.shapes) {
      if (s.points.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(...s.points[0]);
      for (const q of s.points.slice(1)) ctx.lineTo(...q);
      if (s.closed) ctx.closePath();
      ctx.strokeStyle = s.colour;
      ctx.lineWidth = s.width;
      ctx.stroke();
    }
    ctx.font = '11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    for (const l of r.labels) {
      l.lines.forEach((line, k) => {
        const y = l.y - (l.lines.length - 1 - k) * 13;
        ctx.fillStyle = 'rgba(0, 0, 0, 0.6)';
        const width = ctx.measureText(line).width;
        ctx.fillRect(l.x - width / 2 - 3, y - 10, width + 6, 13);
        ctx.fillStyle = k === 0 ? '#e8e8ee' : l.colour;
        ctx.fillText(line, l.x, y);
      });
    }
  }

  remove(): void {
    this.canvas.remove();
  }
}

/** Draws the overlay each frame (Ui). */
export class PedDebugSystem extends System {
  readonly phase = Phase.Ui;
  readonly order = 9;
  private readonly view: { show(r: PedDebugReadout): void; readonly size: { w: number; h: number } };

  constructor(view: { show(r: PedDebugReadout): void; readonly size: { w: number; h: number } }) {
    super();
    this.view = view;
  }

  update({ world, services }: SystemContext): void {
    const director = services.tryGet(PedestrianService);
    if (!director) return;
    const physics = services.get(PhysicsService);
    const ground = (x: number, z: number) => {
      const g = physics.ground_height(x, z);
      return Number.isFinite(g) ? g : 0;
    };
    const pose = world.store(Pose);
    const traffic = services.tryGet(TrafficService);
    const carAt = (id: number) => {
      const car = id === PLAYER_VEHICLE ? undefined : traffic?.traffic.cars.find((c) => c.id === id);
      const e =
        id === PLAYER_VEHICLE ? world.query([PlayerControlled, Pose]).entities[0] : car && traffic?.entityOf(car);
      if (e === undefined || !world.has(e, Pose)) return undefined;
      const i = indexOf(e);
      return { x: pose.x[i], y: pose.y[i], z: pose.z[i] };
    };
    this.view.show(pedDebugReadout(director.crowd, services.get(CameraService), this.view.size, ground, carAt));
  }
}

/** The lab's keys put someone this far ahead of the car, metres. */
export const STAGE_AHEAD = 30;
/** P puts them there frozen (not seeing the car) this long, seconds. */
const STAGE_FROZEN = 4;
/** Only someone within this distance of the car is moved, metres (the nearest is taken). */
const STAGE_FROM = 250;

/**
 * The lab's keys (`?pedlab`), to play-test without hunting for someone: **P** puts the nearest
 * pedestrian 30 m ahead in the car's path, frozen for 4 s (to see a knock-down and the
 * bystanders); **O** puts them there walking (to see them get out of the way).
 */
export class PedLabSystem extends System {
  readonly phase = Phase.Input;
  readonly order = 5;
  private readonly input: { isDown(code: string): boolean };
  private held = new Set<string>();

  constructor(input: { isDown(code: string): boolean }) {
    super();
    this.input = input;
  }

  update({ world, services }: SystemContext): void {
    const director = services.tryGet(PedestrianService);
    const player = world.query([PlayerControlled, Pose]).entities[0];
    for (const key of ['KeyP', 'KeyO']) {
      const down = this.input.isDown(key);
      const pressed = down && !this.held.has(key);
      if (down) this.held.add(key);
      else this.held.delete(key);
      if (!pressed || !director || player === undefined) continue;
      const pose = world.store(Pose);
      const i = indexOf(player);
      const heading = headingOf([pose.qx[i], pose.qy[i], pose.qz[i], pose.qw[i]]);
      const [x, z] = [pose.x[i] + Math.sin(heading) * STAGE_AHEAD, pose.z[i] + Math.cos(heading) * STAGE_AHEAD];
      stageNearest(director.crowd, pose.x[i], pose.z[i], x, z, key === 'KeyP' ? STAGE_FROZEN : 0);
    }
  }
}

/** Puts the nearest free pedestrian to (fromX, fromZ) at (x, z); false when there is none near. */
export function stageNearest(
  crowd: Crowd,
  fromX: number,
  fromZ: number,
  x: number,
  z: number,
  frozen: number,
): boolean {
  let best: Pedestrian | undefined;
  let bestD = STAGE_FROM;
  for (const ped of crowd.peds) {
    if (ped.knock) continue;
    const p = crowd.position(ped);
    const d = Math.hypot(p.x - fromX, p.z - fromZ);
    if (d < bestD) [best, bestD] = [ped, d];
  }
  if (!best) return false;
  crowd.stage(best, x, z, frozen);
  return true;
}
