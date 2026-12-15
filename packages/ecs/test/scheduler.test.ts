import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import {
  defineComponent,
  EventBus,
  Phase,
  Scheduler,
  Services,
  System,
  token,
  World,
  type SystemContext,
} from '../src/index.ts';

const Position = defineComponent('Position', { x: 'f64' });
const Velocity = defineComponent('Velocity', { x: 'f64' });

class Move extends System {
  readonly phase = Phase.Simulation;
  update({ world, dt }: SystemContext): void {
    const q = world.query([Position, Velocity]);
    const p = world.store(Position).x;
    const v = world.store(Velocity).x;
    for (let k = 0; k < q.size; k++) {
      const i = q.entities[k] & 0xfffff;
      p[i] += v[i] * dt;
    }
  }
}

class Log extends System {
  readonly phase: Phase;
  readonly order: number;
  readonly log: string[];
  readonly label: string;
  constructor(phase: Phase, order: number, label: string, log: string[]) {
    super();
    this.phase = phase;
    this.order = order;
    this.label = label;
    this.log = log;
  }
  update(): void {
    this.log.push(this.label);
  }
}

test('fixed steps follow the accumulator and report alpha', () => {
  const w = new World({ capacity: 8 });
  const s = new Scheduler(w, new Services(), { tickRate: 100 });
  const e = w.create();
  w.add(e, Position).add(e, Velocity, { x: 10 });
  s.add(new Move());
  const r = s.frame(0.025);
  assert.equal(r.steps, 2);
  assert.ok(Math.abs(r.alpha - 0.5) < 1e-9);
  assert.equal(s.tick, 2);
  assert.ok(Math.abs(w.read(e, Position).x - 0.2) < 1e-12);
});

test('a long frame is capped at maxStepsPerFrame and the rest is dropped', () => {
  const s = new Scheduler(new World({ capacity: 4 }), new Services(), { tickRate: 120, maxStepsPerFrame: 4 });
  const r = s.frame(1);
  assert.equal(r.steps, 4);
  assert.ok(r.droppedSeconds > 0.9);
  assert.ok(r.alpha < 1);
});

test('phases run in order, systems by order within a phase', () => {
  const log: string[] = [];
  const s = new Scheduler(new World({ capacity: 4 }), new Services(), { tickRate: 10 });
  s.add(
    new Log(Phase.Render, 0, 'render', log),
    new Log(Phase.Simulation, 5, 'sim-late', log),
    new Log(Phase.Input, 0, 'input', log),
    new Log(Phase.Simulation, 0, 'sim', log),
  );
  s.frame(0.1);
  assert.deepEqual(log, ['input', 'sim', 'sim-late', 'render']);
});

test('the same inputs give the same state (determinism)', () => {
  const run = () => {
    const w = new World({ capacity: 64 });
    const s = new Scheduler(w, new Services());
    for (let i = 0; i < 50; i++) w.add(w.create(), Position, { x: i }).add(i, Velocity, { x: Math.sin(i) });
    s.add(new Move());
    for (let t = 0; t < 600; t++) s.step();
    return Array.from(w.store(Position).x.slice(0, 50));
  };
  assert.deepEqual(run(), run());
});

test('services resolve by token and refuse duplicates', () => {
  const Clock = token<{ now(): number }>('Clock');
  const services = new Services().provide(Clock, { now: () => 42 });
  assert.equal(services.get(Clock).now(), 42);
  assert.throws(() => services.provide(Clock, { now: () => 0 }));
  assert.equal(services.tryGet(token('Missing')), undefined);
});

test('the event bus delivers now or on flush, and unsubscribes', () => {
  const bus = new EventBus<{ CHECKPOINT_PASSED: { index: number } }>();
  const seen: number[] = [];
  const off = bus.on('CHECKPOINT_PASSED', (p) => seen.push(p.index));
  bus.emit('CHECKPOINT_PASSED', { index: 1 });
  bus.post('CHECKPOINT_PASSED', { index: 2 });
  assert.deepEqual(seen, [1]);
  bus.flush();
  assert.deepEqual(seen, [1, 2]);
  off();
  bus.emit('CHECKPOINT_PASSED', { index: 3 });
  assert.deepEqual(seen, [1, 2]);
});
