/**
 * A small frame graph. Passes declare which named resources they read and write; the graph
 * culls passes nothing consumes, orders the rest, allocates transient textures from a pool
 * and runs the pass callbacks with resolved views. It knows nothing about what the passes
 * draw.
 *
 * Ordering rules:
 * - A pass that only reads a resource runs after every pass that writes it.
 * - A pass that reads and writes a resource (load, draw on top, store) runs after the
 *   writers of that resource declared before it.
 * - Otherwise declaration order breaks ties.
 *
 * Roots for culling: passes marked `sideEffect` and passes writing an imported resource
 * (the output). Every pass a root depends on, transitively, is kept.
 *
 * Transient textures live in a pool keyed by their descriptor. A texture is taken from the
 * pool just before its first use in the frame and returned right after its last use, so
 * resources with disjoint lifetimes share memory, and the same textures come back frame after
 * frame (no allocation once warm). A size change gives new descriptors; textures nobody used
 * for `maxIdleFrames` frames are destroyed.
 */

// GPUTextureUsage values, inlined so the module loads where WebGPU globals don't exist (tests).
const TEXTURE_BINDING = 0x04;
const RENDER_ATTACHMENT = 0x10;

export interface TransientTextureDesc {
  format: GPUTextureFormat;
  /** Size relative to the graph's output size (default 1). Ignored when `width`/`height` are set. */
  scale?: number;
  width?: number;
  height?: number;
  sampleCount?: number;
  mipLevelCount?: number;
  /** Extra usage flags. Render attachment and texture binding are inferred from the passes. */
  usage?: GPUTextureUsageFlags;
}

/** What the graph needs from an imported texture. A `GPUTexture` fits. */
export interface ImportedTexture {
  readonly width: number;
  readonly height: number;
  createView(desc?: GPUTextureViewDescriptor): GPUTextureView;
}

export interface PassContext {
  readonly encoder: GPUCommandEncoder;
  /** Output size the graph was set to. */
  readonly width: number;
  readonly height: number;
  /** A view of the whole texture behind a resource this pass declared. */
  view(name: string): GPUTextureView;
  texture(name: string): GPUTexture | ImportedTexture;
}

export interface PassDesc {
  name: string;
  reads?: readonly string[];
  writes?: readonly string[];
  /** Keep the pass even if none of its outputs is consumed (readbacks, queries, uploads). */
  sideEffect?: boolean;
  execute(ctx: PassContext): void;
}

export interface CompiledGraph {
  /** Pass names in execution order. */
  readonly order: readonly string[];
  /** Pass names that were culled. */
  readonly culled: readonly string[];
}

export class FrameGraphError extends Error {}

/** The slice of `GPUDevice` the pool uses; tests pass a fake. */
export interface TextureFactory {
  createTexture(desc: GPUTextureDescriptor): GPUTexture;
}

interface PoolEntry {
  texture: GPUTexture;
  view: GPUTextureView;
  key: string;
  lastUsedFrame: number;
}

/** Reuses textures by descriptor. Exposed for tests and for passes that need scratch targets. */
export class TexturePool {
  private readonly free = new Map<string, PoolEntry[]>();
  private readonly all = new Set<PoolEntry>();
  private frame = 0;
  /** Textures created over the pool's life (for tests and stats). */
  created = 0;

  private readonly device: TextureFactory;
  readonly maxIdleFrames: number;

  constructor(device: TextureFactory, maxIdleFrames = 2) {
    this.device = device;
    this.maxIdleFrames = maxIdleFrames;
  }

  static key(d: GPUTextureDescriptor): string {
    const [w, h] = d.size as [number, number];
    return `${d.format}|${w}x${h}|s${d.sampleCount ?? 1}|m${d.mipLevelCount ?? 1}|u${d.usage}`;
  }

  acquire(desc: GPUTextureDescriptor): PoolEntry {
    const key = TexturePool.key(desc);
    let entry = this.free.get(key)?.pop();
    if (!entry) {
      const texture = this.device.createTexture(desc);
      entry = { texture, view: texture.createView(), key, lastUsedFrame: this.frame };
      this.all.add(entry);
      this.created++;
    }
    entry.lastUsedFrame = this.frame;
    return entry;
  }

  release(entry: PoolEntry): void {
    let list = this.free.get(entry.key);
    if (!list) this.free.set(entry.key, (list = []));
    list.push(entry);
  }

  /** Destroys textures idle for more than `maxIdleFrames` frames and advances the frame counter. */
  endFrame(): void {
    for (const [key, list] of this.free) {
      const keep = list.filter((e) => {
        if (this.frame - e.lastUsedFrame < this.maxIdleFrames) return true;
        e.texture.destroy();
        this.all.delete(e);
        return false;
      });
      if (keep.length) this.free.set(key, keep);
      else this.free.delete(key);
    }
    this.frame++;
  }

  get size(): number {
    return this.all.size;
  }

  destroy(): void {
    for (const e of this.all) e.texture.destroy();
    this.all.clear();
    this.free.clear();
  }
}

interface Resource {
  name: string;
  desc?: TransientTextureDesc;
  imported?: ImportedTexture | null;
}

interface Compiled extends CompiledGraph {
  passes: PassDesc[];
  /** Per transient: [first, last] index into `passes` and the inferred usage. */
  lifetimes: Map<string, { first: number; last: number; usage: number }>;
}

export class FrameGraph {
  private readonly resources = new Map<string, Resource>();
  private readonly passes: PassDesc[] = [];
  private compiled?: Compiled;
  private width = 1;
  private height = 1;
  readonly pool: TexturePool;

  constructor(device: TextureFactory, options: { maxIdleFrames?: number } = {}) {
    this.pool = new TexturePool(device, options.maxIdleFrames);
  }

  /** Declares a texture the graph allocates and recycles. */
  createTexture(name: string, desc: TransientTextureDesc): this {
    this.declare({ name, desc });
    return this;
  }

  /** Declares a texture owned outside the graph (e.g. the swap chain). Bind it per frame. */
  importTexture(name: string, texture?: ImportedTexture): this {
    this.declare({ name, imported: texture ?? null });
    return this;
  }

  /**
   * Declares an external non-texture resource (a storage buffer, say) that passes read and
   * write only for ordering: the graph never allocates or resolves it.
   */
  importBuffer(name: string): this {
    this.declare({ name, imported: null });
    return this;
  }

  /** Sets the texture behind an imported resource for the next `execute`. */
  bind(name: string, texture: ImportedTexture): this {
    const r = this.resources.get(name);
    if (!r || r.imported === undefined) throw new FrameGraphError(`'${name}' is not an imported resource`);
    r.imported = texture;
    return this;
  }

  addPass(pass: PassDesc): this {
    if (this.passes.some((p) => p.name === pass.name)) throw new FrameGraphError(`duplicate pass '${pass.name}'`);
    this.passes.push(pass);
    this.compiled = undefined;
    return this;
  }

  /** The size transient textures are relative to. */
  setSize(width: number, height: number): this {
    this.width = Math.max(1, Math.floor(width));
    this.height = Math.max(1, Math.floor(height));
    return this;
  }

  private declare(r: Resource): void {
    if (this.resources.has(r.name)) throw new FrameGraphError(`duplicate resource '${r.name}'`);
    this.resources.set(r.name, r);
    this.compiled = undefined;
  }

  /** Validates, culls and orders the passes. Cached until a pass or resource is added. */
  compile(): CompiledGraph {
    return (this.compiled ??= this.build());
  }

  private build(): Compiled {
    const passes = this.passes;
    for (const p of passes)
      for (const name of [...(p.reads ?? []), ...(p.writes ?? [])])
        if (!this.resources.has(name)) throw new FrameGraphError(`pass '${p.name}' uses unknown resource '${name}'`);

    // Dependencies: indices of passes each pass must run after.
    const deps = passes.map((p, i) => {
      const out = new Set<number>();
      const writes = new Set(p.writes ?? []);
      for (const name of p.reads ?? []) {
        const readWrite = writes.has(name);
        let producers = 0;
        passes.forEach((w, j) => {
          if (j === i || !w.writes?.includes(name)) return;
          if (readWrite && j > i) return;
          out.add(j);
          producers++;
        });
        const r = this.resources.get(name)!;
        if (!producers && r.imported === undefined && !readWrite)
          throw new FrameGraphError(`pass '${p.name}' reads '${name}', which no pass writes`);
        if (!producers && r.imported === undefined && readWrite)
          throw new FrameGraphError(`pass '${p.name}' loads '${name}' before any pass writes it`);
      }
      return out;
    });

    // Cull: keep roots and everything they depend on.
    const kept = new Set<number>();
    const visit = (i: number) => {
      if (kept.has(i)) return;
      kept.add(i);
      deps[i].forEach(visit);
    };
    passes.forEach((p, i) => {
      const writesImport = p.writes?.some((n) => this.resources.get(n)!.imported !== undefined);
      if (p.sideEffect || writesImport) visit(i);
    });

    // Topological order (Kahn), lowest declaration index first among ready passes.
    const remaining = new Map<number, number>();
    for (const i of kept) remaining.set(i, [...deps[i]].filter((d) => kept.has(d)).length);
    const order: number[] = [];
    while (remaining.size) {
      let next = -1;
      for (const [i, n] of remaining) if (n === 0 && (next < 0 || i < next)) next = i;
      if (next < 0) {
        const names = [...remaining.keys()].map((i) => passes[i].name).join(', ');
        throw new FrameGraphError(`cycle between passes: ${names}`);
      }
      remaining.delete(next);
      order.push(next);
      for (const [i, n] of remaining) if (deps[i].has(next)) remaining.set(i, n - 1);
    }

    const ordered = order.map((i) => passes[i]);
    const lifetimes: Compiled['lifetimes'] = new Map();
    ordered.forEach((p, idx) => {
      const touch = (name: string, usage: number) => {
        if (this.resources.get(name)!.imported !== undefined) return;
        const l = lifetimes.get(name);
        if (l) {
          l.last = idx;
          l.usage |= usage;
        } else lifetimes.set(name, { first: idx, last: idx, usage });
      };
      const writes = p.writes ?? [];
      for (const n of writes) touch(n, RENDER_ATTACHMENT);
      for (const n of p.reads ?? []) if (!writes.includes(n)) touch(n, TEXTURE_BINDING);
    });

    return {
      passes: ordered,
      order: ordered.map((p) => p.name),
      culled: passes.filter((_, i) => !kept.has(i)).map((p) => p.name),
      lifetimes,
    };
  }

  private descriptor(name: string, usage: number): GPUTextureDescriptor {
    const d = this.resources.get(name)!.desc!;
    const s = d.scale ?? 1;
    const width = d.width ?? Math.max(1, Math.round(this.width * s));
    const height = d.height ?? Math.max(1, Math.round(this.height * s));
    return {
      label: name,
      size: [width, height],
      format: d.format,
      sampleCount: d.sampleCount ?? 1,
      mipLevelCount: d.mipLevelCount ?? 1,
      usage: usage | (d.usage ?? 0),
    };
  }

  /** Runs the compiled passes, recording into `encoder`. */
  execute(encoder: GPUCommandEncoder): void {
    const c = this.compile() as Compiled;
    const live = new Map<string, PoolEntry>();
    const importedViews = new Map<string, GPUTextureView>();
    const { width, height } = this;

    c.passes.forEach((pass, idx) => {
      for (const [name, l] of c.lifetimes)
        if (l.first === idx) live.set(name, this.pool.acquire(this.descriptor(name, l.usage)));

      const allowed = new Set([...(pass.reads ?? []), ...(pass.writes ?? [])]);
      const lookup = (name: string): PoolEntry | ImportedTexture => {
        if (!allowed.has(name)) throw new FrameGraphError(`pass '${pass.name}' did not declare '${name}'`);
        const r = this.resources.get(name)!;
        if (r.imported !== undefined) {
          if (!r.imported) throw new FrameGraphError(`imported resource '${name}' is not bound`);
          return r.imported;
        }
        return live.get(name)!;
      };
      pass.execute({
        encoder,
        width,
        height,
        view(name) {
          const v = lookup(name);
          if ('view' in v) return v.view;
          let iv = importedViews.get(name);
          if (!iv) importedViews.set(name, (iv = v.createView()));
          return iv;
        },
        texture(name) {
          const v = lookup(name);
          return 'view' in v ? v.texture : v;
        },
      });

      for (const [name, l] of c.lifetimes)
        if (l.last === idx) {
          this.pool.release(live.get(name)!);
          live.delete(name);
        }
    });
    this.pool.endFrame();
  }

  destroy(): void {
    this.pool.destroy();
  }
}
