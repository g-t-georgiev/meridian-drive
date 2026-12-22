/**
 * The race's systems, around the game's own:
 *
 * - `RaceInputSystem` (Input, after the player's controls): holds the car during the
 *   countdown and records the input (as the wire bytes the car input system applies);
 * - `RaceSystem` (PostSimulation): passes the car's move to the race rules and the
 *   recorder, and the events to the director;
 * - `GhostRenderSystem` (Render): poses the best run's ghost car;
 * - `RaceControlsSystem` and `RaceHudSystem` (Ui): the race keys and the race HUD.
 */
import { indexOf, Phase, System, type Query, type SystemContext } from '@meridian/ecs';
import { fromTRS, mat4, worldMatrices } from '@meridian/render';
import type { AssistLevel } from '@meridian/physics';
import {
  CarBody,
  CarInput,
  CarTelemetry,
  PhysicsService,
  PlayerControlled,
  Pose,
  RaceHudService,
  RaceService,
  RescueService,
  SceneService,
} from '../components.ts';
import type { InputSource } from '../input.ts';
import { hasFallen } from '../rescue.ts';
import { ghostPose } from './ghost.ts';
import { markerPlace } from './race-scene.ts';
import { raceReadout } from './race-hud.ts';

export class RaceInputSystem extends System {
  readonly phase = Phase.Input;
  readonly order = 5;
  private query!: Query;

  init({ world }: SystemContext): void {
    this.query = world.query([CarInput, CarTelemetry, PlayerControlled]);
  }

  update({ world, services }: SystemContext): void {
    const run = services.has(RaceService) ? services.get(RaceService).run : undefined;
    if (!run?.recording || this.query.size === 0) return;
    const e = this.query.entities[0];
    const drive = world.get(e, CarTelemetry)!.drive;
    const set = run.assists(drive[2], drive[3], drive[4]);
    if (set) {
      const physics = services.get(PhysicsService);
      const car = world.read(e, CarBody).id;
      physics.set_assists(car, ...(set as [AssistLevel, AssistLevel, AssistLevel]));
      world.get(e, CarTelemetry)!.drive = physics.car_telemetry(car);
    }
    const c = world.get(e, CarInput)!;
    c.wire = run.input(c.input);
  }
}

export class RaceSystem extends System {
  readonly phase = Phase.PostSimulation;
  readonly order = 5;
  private query!: Query;
  private readonly from = [0, 0];
  private readonly to = [0, 0];
  private readonly pose = new Float64Array(7);

  init({ world }: SystemContext): void {
    this.query = world.query([Pose, PlayerControlled]);
  }

  update({ world, services, dt }: SystemContext): void {
    if (!services.has(RaceService) || this.query.size === 0) return;
    const director = services.get(RaceService);
    const run = director.run;
    if (!run?.recording) return;
    const i = indexOf(this.query.entities[0]);
    const p = world.store(Pose);
    [this.from[0], this.from[1], this.to[0], this.to[1]] = [p.px[i], p.pz[i], p.x[i], p.z[i]];
    this.pose.set([p.x[i], p.y[i], p.z[i], p.qx[i], p.qy[i], p.qz[i], p.qw[i]]);
    const physics = services.get(PhysicsService);
    const fallen = hasFallen(
      [p.x[i], p.y[i], p.z[i]],
      (p.py[i] - p.y[i]) / dt,
      services.get(RescueService).roads,
      (x, z) => physics.ground_height(x, z),
    );
    director.onEvents(run.afterStep(this.from, this.to, this.pose, fallen));
  }
}

/** Poses the ghost car and the next-gate marker; adds them to the scene while they show. */
export class GhostRenderSystem extends System {
  readonly phase = Phase.Render;
  readonly order = 2;
  private readonly root = mat4();

  update({ services, alpha }: SystemContext): void {
    if (!services.has(RaceService) || !services.has(SceneService)) return;
    const director = services.get(RaceService);
    const scene = services.get(SceneService);
    const run = director.run;
    // The ghost: the best run at the same moment since the start line.
    if (director.ghost) {
      const pose = run?.best && run.recording ? ghostPose(run.best, run.ticks - 2 + alpha) : undefined;
      if (pose) {
        fromTRS(this.root, pose.position, pose.rotation, [1, 1, 1]);
        worldMatrices(director.ghost.model.asset, this.root, director.ghost.matrices);
        scene.add(director.ghost);
      } else scene.delete(director.ghost);
    }
    // The next shown gate's glowing banner (sector gates are invisible: the one after).
    if (director.marker && director.course) {
      const next = run?.recording ? run.race.nextShown : undefined;
      const gate = next && director.course.gates[next.gate];
      if (gate) {
        const place = markerPlace(gate);
        const y = Math.max(...[-1, 1].map((s) => groundAt(director, { ...gate, ...place }, s))) + place.lift;
        const yaw = gate.heading;
        const scale = place.width / director.markerWidth;
        fromTRS(this.root, [place.at[0], y, place.at[1]], [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)], [scale, 1, 1]);
        worldMatrices(director.marker.model.asset, this.root, director.marker.matrices);
        scene.add(director.marker);
      } else scene.delete(director.marker);
    }
  }
}

/** Ground height at one end (`side` ±1) of a gate, as its arch stands. */
function groundAt(
  director: { groundHeight(x: number, z: number): number },
  gate: { at: [number, number]; heading: number; width: number },
  side: number,
): number {
  const [ax, az] = [Math.cos(gate.heading), -Math.sin(gate.heading)];
  return director.groundHeight(gate.at[0] + ax * (gate.width / 2) * side, gate.at[1] + az * (gate.width / 2) * side);
}

/** R starts or restarts the course, C switches to the next course, Escape leaves the race. */
export class RaceControlsSystem extends System {
  readonly phase = Phase.Ui;
  private readonly source: InputSource;
  private readonly held = new Set<string>();

  constructor(source: InputSource) {
    super();
    this.source = source;
  }

  private pressed(code: string): boolean {
    const down = this.source.isDown(code);
    const was = this.held.has(code);
    if (down) this.held.add(code);
    else this.held.delete(code);
    return down && !was;
  }

  update({ services }: SystemContext): void {
    if (!services.has(RaceService)) return;
    const director = services.get(RaceService);
    const restart = this.pressed('KeyR');
    const next = this.pressed('KeyC');
    const leave = this.pressed('Escape');
    if (restart) void director.start();
    else if (next) void director.start(director.nextCourse());
    else if (leave) director.stop();
  }
}

export class RaceHudSystem extends System {
  readonly phase = Phase.Ui;
  readonly order = 1;

  update({ services }: SystemContext): void {
    if (!services.has(RaceService) || !services.has(RaceHudService)) return;
    const director = services.get(RaceService);
    services.get(RaceHudService).show(raceReadout(director));
    director.events.length = 0;
  }
}
