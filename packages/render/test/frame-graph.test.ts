import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { FrameGraph, FrameGraphError, type ImportedTexture, type TextureFactory } from '../src/frame-graph.ts';

interface FakeTexture {
  id: number;
  desc: GPUTextureDescriptor;
  destroyed: boolean;
}

/** A device that hands out plain objects instead of GPU textures. */
function fakeDevice() {
  const textures: FakeTexture[] = [];
  const device: TextureFactory = {
    createTexture(desc) {
      const t = { id: textures.length, desc, destroyed: false };
      textures.push(t);
      return {
        ...t,
        get destroyed() {
          return t.destroyed;
        },
        createView: () => ({ texture: t }),
        destroy: () => {
          t.destroyed = true;
        },
      } as unknown as GPUTexture;
    },
  };
  return { device, textures };
}

const output: ImportedTexture = { width: 64, height: 32, createView: () => ({}) as GPUTextureView };
const encoder = {} as GPUCommandEncoder;
const noop = () => {};

test('orders passes by their reads and writes, not by declaration', () => {
  const { device } = fakeDevice();
  const g = new FrameGraph(device)
    .importTexture('out', output)
    .createTexture('a', { format: 'rgba8unorm' })
    .createTexture('b', { format: 'rgba8unorm' })
    .addPass({ name: 'final', reads: ['b'], writes: ['out'], execute: noop })
    .addPass({ name: 'second', reads: ['a'], writes: ['b'], execute: noop })
    .addPass({ name: 'first', writes: ['a'], execute: noop });
  assert.deepEqual(g.compile().order, ['first', 'second', 'final']);
});

test('a pass that loads and stores a resource runs after its earlier writers', () => {
  const { device } = fakeDevice();
  const g = new FrameGraph(device)
    .importTexture('out', output)
    .createTexture('hdr', { format: 'rgba16float' })
    .addPass({ name: 'opaque', writes: ['hdr'], execute: noop })
    .addPass({ name: 'sky', reads: ['hdr'], writes: ['hdr'], execute: noop })
    .addPass({ name: 'tonemap', reads: ['hdr'], writes: ['out'], execute: noop });
  assert.deepEqual(g.compile().order, ['opaque', 'sky', 'tonemap']);
});

test('culls passes whose outputs nobody consumes, keeps side effects', () => {
  const { device } = fakeDevice();
  const g = new FrameGraph(device)
    .importTexture('out', output)
    .createTexture('a', { format: 'rgba8unorm' })
    .createTexture('unused', { format: 'rgba8unorm' })
    .createTexture('debug', { format: 'rgba8unorm' })
    .addPass({ name: 'a', writes: ['a'], execute: noop })
    .addPass({ name: 'orphan', writes: ['unused'], execute: noop })
    .addPass({ name: 'readback', writes: ['debug'], sideEffect: true, execute: noop })
    .addPass({ name: 'final', reads: ['a'], writes: ['out'], execute: noop });
  const c = g.compile();
  assert.deepEqual(c.order, ['a', 'readback', 'final']);
  assert.deepEqual(c.culled, ['orphan']);
});

test('detects cycles', () => {
  const { device } = fakeDevice();
  const g = new FrameGraph(device)
    .importTexture('out', output)
    .createTexture('x', { format: 'rgba8unorm' })
    .createTexture('y', { format: 'rgba8unorm' })
    .addPass({ name: 'p', reads: ['y'], writes: ['x'], execute: noop })
    .addPass({ name: 'q', reads: ['x'], writes: ['y', 'out'], execute: noop });
  assert.throws(
    () => g.compile(),
    (e) => e instanceof FrameGraphError && /cycle/.test(e.message),
  );
});

test('reading a transient nobody writes is an error', () => {
  const { device } = fakeDevice();
  const g = new FrameGraph(device)
    .importTexture('out', output)
    .createTexture('ghost', { format: 'rgba8unorm' })
    .addPass({ name: 'final', reads: ['ghost'], writes: ['out'], execute: noop });
  assert.throws(() => g.compile(), /no pass writes/);
});

test('reading an unknown resource is an error; imported resources need no producer', () => {
  const { device } = fakeDevice();
  const bad = new FrameGraph(device).addPass({ name: 'p', reads: ['nope'], sideEffect: true, execute: noop });
  assert.throws(() => bad.compile(), /unknown resource/);
  const ok = new FrameGraph(device)
    .importTexture('in', output)
    .importTexture('out', output)
    .addPass({ name: 'blit', reads: ['in'], writes: ['out'], execute: noop });
  assert.deepEqual(ok.compile().order, ['blit']);
});

function hdrGraph(device: TextureFactory, seen: GPUTexture[][]) {
  const frame: GPUTexture[] = [];
  return new FrameGraph(device)
    .importTexture('out')
    .createTexture('hdr', { format: 'rgba16float' })
    .createTexture('depth', { format: 'depth24plus', sampleCount: 4 })
    .createTexture('half', { format: 'rg11b10ufloat', scale: 0.5 })
    .addPass({
      name: 'opaque',
      writes: ['hdr', 'depth'],
      execute: (ctx) => {
        frame.length = 0;
        frame.push(ctx.texture('hdr') as GPUTexture, ctx.texture('depth') as GPUTexture);
      },
    })
    .addPass({
      name: 'bloom',
      reads: ['hdr'],
      writes: ['half'],
      execute: (ctx) => frame.push(ctx.texture('half') as GPUTexture),
    })
    .addPass({
      name: 'tonemap',
      reads: ['hdr', 'half'],
      writes: ['out'],
      execute: () => seen.push([...frame]),
    });
}

test('transient textures are pooled: the same descriptor gives the same texture every frame', () => {
  const { device, textures } = fakeDevice();
  const seen: GPUTexture[][] = [];
  const g = hdrGraph(device, seen).setSize(64, 32).bind('out', output);
  g.execute(encoder);
  g.execute(encoder);
  g.execute(encoder);
  assert.equal(textures.length, 3, 'allocates once, then reuses');
  assert.deepEqual(seen[0], seen[1]);
  assert.deepEqual(seen[1], seen[2]);
  const [hdr, depth, half] = textures;
  assert.deepEqual(hdr.desc.size, [64, 32]);
  assert.equal(depth.desc.sampleCount, 4);
  assert.deepEqual(half.desc.size, [32, 16]);
  // Written as attachment and read as a texture: both usages inferred.
  assert.equal(hdr.desc.usage, 0x10 | 0x04);
  assert.equal(depth.desc.usage, 0x10);
});

test('transients with disjoint lifetimes share a texture within a frame', () => {
  const { device, textures } = fakeDevice();
  const used: unknown[] = [];
  const g = new FrameGraph(device)
    .importTexture('out', output)
    .createTexture('a', { format: 'rgba8unorm' })
    .createTexture('b', { format: 'rgba8unorm' })
    .createTexture('c', { format: 'rgba8unorm' })
    .addPass({ name: 'pa', writes: ['a'], execute: (ctx) => used.push(ctx.texture('a')) })
    .addPass({ name: 'pb', reads: ['a'], writes: ['b'], execute: (ctx) => used.push(ctx.texture('b')) })
    .addPass({ name: 'pc', reads: ['b'], writes: ['c'], execute: (ctx) => used.push(ctx.texture('c')) })
    .addPass({ name: 'out', reads: ['c'], writes: ['out'], execute: noop });
  g.setSize(8, 8).execute(encoder);
  // a dies after pb, so c can take its texture; b overlaps both.
  assert.equal(textures.length, 2);
  assert.equal(used[0], used[2]);
  assert.notEqual(used[0], used[1]);
});

test('an output size change reallocates and the old textures are destroyed once idle', () => {
  const { device, textures } = fakeDevice();
  const seen: GPUTexture[][] = [];
  const g = hdrGraph(device, seen);
  g.setSize(64, 32).bind('out', output).execute(encoder);
  const before = seen[0];
  g.setSize(128, 64).execute(encoder);
  const after = seen[1];
  assert.equal(textures.length, 6);
  for (let i = 0; i < 3; i++) assert.notEqual(before[i], after[i]);
  assert.deepEqual(textures[3].desc.size, [128, 64]);
  for (let i = 0; i < g.pool.maxIdleFrames; i++) g.execute(encoder);
  assert.ok(textures.slice(0, 3).every((t) => t.destroyed));
  assert.ok(textures.slice(3).every((t) => !t.destroyed));
  assert.equal(g.pool.size, 3);
});

test('a pass may only touch the resources it declared', () => {
  const { device } = fakeDevice();
  const g = new FrameGraph(device)
    .importTexture('out', output)
    .createTexture('a', { format: 'rgba8unorm' })
    .addPass({ name: 'pa', writes: ['a'], execute: noop })
    .addPass({ name: 'final', reads: ['a'], writes: ['out'], execute: (ctx) => ctx.view('b') });
  assert.throws(() => g.execute(encoder), /did not declare 'b'/);
});
