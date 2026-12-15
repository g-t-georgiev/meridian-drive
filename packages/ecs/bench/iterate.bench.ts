// Rough throughput check: 50,000 moving entities stepped at 120 Hz.
import {
  defineComponent,
  indexOf,
  Phase,
  Scheduler,
  Services,
  System,
  World,
  type SystemContext,
} from '../src/index.ts';

const Position = defineComponent('Position', { x: 'f32', y: 'f32', z: 'f32' });
const Velocity = defineComponent('Velocity', { x: 'f32', y: 'f32', z: 'f32' });
const N = 50_000;

class Move extends System {
  readonly phase = Phase.Simulation;
  update({ world, dt }: SystemContext): void {
    const q = world.query([Position, Velocity]);
    const p = world.store(Position);
    const v = world.store(Velocity);
    for (let k = 0; k < q.size; k++) {
      const i = indexOf(q.entities[k]);
      p.x[i] += v.x[i] * dt;
      p.y[i] += v.y[i] * dt;
      p.z[i] += v.z[i] * dt;
    }
  }
}

const world = new World({ capacity: N });
for (let i = 0; i < N; i++) world.add(world.create(), Position).add(i, Velocity, { x: 1, y: 0, z: 2 });
const s = new Scheduler(world, new Services()).add(new Move());
for (let t = 0; t < 120; t++) s.step();
const ticks = 1200;
const t0 = performance.now();
for (let t = 0; t < ticks; t++) s.step();
const ms = (performance.now() - t0) / ticks;
console.log(
  `${N} entities: ${ms.toFixed(3)} ms per tick (${((ms / (1000 / 120)) * 100).toFixed(1)}% of a 120 Hz budget)`,
);
