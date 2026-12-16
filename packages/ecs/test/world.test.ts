import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import {
  defineComponent,
  defineObject,
  defineTag,
  EntityAllocator,
  generationOf,
  indexOf,
  World,
} from '../src/index.ts';

const Position = defineComponent('Position', { x: 'f32', y: 'f32', z: 'f32' });
const Velocity = defineComponent('Velocity', { x: 'f32', y: 'f32', z: 'f32' });
const Name = defineObject<string>('Name');
const Parked = defineTag('Parked');

test('entity slots are reused FIFO with a new generation', () => {
  const a = new EntityAllocator(4);
  const e0 = a.create();
  const e1 = a.create();
  a.destroy(e0);
  a.destroy(e1);
  const e2 = a.create();
  assert.equal(indexOf(e2), indexOf(e0));
  assert.equal(generationOf(e2), generationOf(e0) + 1);
  assert.equal(a.isAlive(e0), false);
  assert.equal(a.isAlive(e2), true);
  assert.equal(indexOf(a.create()), indexOf(e1));
  assert.equal(a.count, 2);
});

test('allocator refuses more than its capacity', () => {
  const a = new EntityAllocator(2);
  a.create();
  a.create();
  assert.throws(() => a.create(), RangeError);
});

test('data, object and tag components are stored and read back', () => {
  const w = new World({ capacity: 16 });
  const e = w.create();
  w.add(e, Position, { x: 1, y: 2 }).add(e, Name, 'hero').add(e, Parked);
  assert.deepEqual(w.read(e, Position), { x: 1, y: 2, z: 0 });
  assert.equal(w.get(e, Name), 'hero');
  assert.ok(w.has(e, Parked));
  const pos = w.store(Position);
  pos.x[indexOf(e)] = 5;
  assert.equal(w.read(e, Position).x, 5);
  w.remove(e, Name);
  assert.equal(w.get(e, Name), undefined);
  assert.equal(w.has(e, Name), false);
});

test('queries track membership as components change', () => {
  const w = new World({ capacity: 64 });
  const moving = w.query([Position, Velocity], [Parked]);
  const a = w.create();
  const b = w.create();
  w.add(a, Position).add(a, Velocity);
  w.add(b, Position);
  assert.equal(moving.size, 1);
  assert.ok(moving.has(a));
  w.add(b, Velocity);
  assert.equal(moving.size, 2);
  w.add(a, Parked);
  assert.equal(moving.size, 1);
  assert.ok(!moving.has(a));
  w.destroy(b);
  assert.equal(moving.size, 0);
});

test('a query created late sees existing entities, and the same filter is shared', () => {
  const w = new World({ capacity: 64 });
  for (let i = 0; i < 10; i++) {
    const e = w.create();
    w.add(e, Position);
    if (i % 2) w.add(e, Velocity);
  }
  const q = w.query([Velocity, Position]);
  assert.equal(q.size, 5);
  assert.equal(w.query([Position, Velocity]), q);
});

test('a destroyed id never aliases the new entity in its slot', () => {
  const w = new World({ capacity: 4 });
  const old = w.create();
  w.add(old, Position);
  w.destroy(old);
  const fresh = w.create();
  assert.equal(indexOf(fresh), indexOf(old));
  assert.equal(w.has(old, Position), false);
  assert.equal(w.has(fresh, Position), false);
  assert.throws(() => w.add(old, Position));
});

test('structural changes during iteration are deferred to the end of the loop', () => {
  const w = new World({ capacity: 64 });
  const q = w.query([Position]);
  for (let i = 0; i < 5; i++) w.add(w.create(), Position);
  let visited = 0;
  q.forEach((e) => {
    visited++;
    w.destroy(e);
    w.add(w.create(), Position);
  });
  assert.equal(visited, 5);
  assert.equal(q.size, 5);
  assert.equal(w.entityCount, 5);
});

test('many component types grow the bitsets without losing membership', () => {
  const w = new World({ capacity: 8 });
  const e = w.create();
  w.add(e, Position);
  const q = w.query([Position]);
  const extra = Array.from({ length: 40 }, (_, i) => defineTag(`T${i}`));
  for (const t of extra) w.add(e, t);
  assert.ok(q.has(e));
  assert.ok(w.has(e, extra[39]));
  assert.equal(w.query([Position, extra[39]]).size, 1);
});

test('shared worlds put columns on SharedArrayBuffer', () => {
  const w = new World({ capacity: 8, shared: true });
  w.register(Position);
  assert.ok(w.store(Position).x.buffer instanceof SharedArrayBuffer);
});
