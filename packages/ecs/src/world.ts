import { DataComponent, ObjectComponent, type Columns, type Component, type Schema } from './component.ts';
import { EntityAllocator, indexOf, type Entity } from './entity.ts';
import { Query } from './query.ts';

export interface WorldOptions {
  /** Maximum live entities; storage is allocated up front. Default 65,536. */
  capacity?: number;
  /** Put data columns on SharedArrayBuffers so workers can read them. Default false. */
  shared?: boolean;
}

/**
 * Holds entities, their component data and the queries over them. Systems never store
 * entity data themselves; they read and write columns here. Structural changes (add,
 * remove, destroy) made while systems iterate go through `defer` and apply at the end of
 * the step, so a query is never modified under a running loop.
 */
export class World {
  readonly capacity: number;
  readonly shared: boolean;
  private readonly entities: EntityAllocator;
  /** Bitset of components per entity slot: `masks[slot * words + (id >> 5)]`. */
  private masks: Uint32Array;
  private words = 1;
  private readonly data = new Map<number, Columns<Schema>>();
  private readonly objects = new Map<number, Map<number, unknown>>();
  private readonly registered = new Map<number, Component>();
  private readonly queries: Query[] = [];
  private readonly deferred: (() => void)[] = [];
  private iterating = 0;

  constructor(options: WorldOptions = {}) {
    this.capacity = options.capacity ?? 65_536;
    this.shared = options.shared ?? false;
    this.entities = new EntityAllocator(this.capacity);
    this.masks = new Uint32Array(this.capacity * this.words);
  }

  get entityCount(): number {
    return this.entities.count;
  }

  // ---- registration ------------------------------------------------------

  register(...components: Component[]): this {
    for (const c of components) {
      if (this.registered.has(c.id)) continue;
      this.registered.set(c.id, c);
      if (c instanceof DataComponent) this.data.set(c.id, c.allocate(this.capacity, this.shared));
      if (c instanceof ObjectComponent) this.objects.set(c.id, new Map());
      const needed = (c.id >> 5) + 1;
      if (needed > this.words) this.growMasks(needed);
    }
    return this;
  }

  private growMasks(words: number): void {
    const next = new Uint32Array(this.capacity * words);
    for (let i = 0; i < this.capacity; i++) {
      for (let w = 0; w < this.words; w++) next[i * words + w] = this.masks[i * this.words + w];
    }
    this.masks = next;
    this.words = words;
    for (const q of this.queries) q.resize(words);
  }

  /** The typed-array columns of a data component. Fetch once, keep in the system. */
  store<S extends Schema>(c: DataComponent<S>): Columns<S> {
    const cols = this.data.get(c.id);
    if (!cols) throw new Error(`component ${c.name} is not registered`);
    return cols as Columns<S>;
  }

  // ---- entities ------------------------------------------------------------

  create(): Entity {
    return this.entities.create();
  }

  isAlive(e: Entity): boolean {
    return this.entities.isAlive(e);
  }

  destroy(e: Entity): void {
    if (this.iterating) return this.defer(() => this.destroy(e));
    if (!this.entities.isAlive(e)) return;
    const base = indexOf(e) * this.words;
    for (const q of this.queries) q.remove(e);
    for (const [id, map] of this.objects) if (this.hasId(e, id)) map.delete(indexOf(e));
    this.masks.fill(0, base, base + this.words);
    this.entities.destroy(e);
  }

  // ---- components ----------------------------------------------------------

  add<S extends Schema>(e: Entity, c: DataComponent<S>, values?: Partial<Record<keyof S, number>>): this;
  add<T>(e: Entity, c: ObjectComponent<T>, value: T): this;
  add(e: Entity, c: Component): this;
  add(e: Entity, c: Component, value?: unknown): this {
    if (this.iterating) {
      this.defer(() => this.add(e, c as never, value as never));
      return this;
    }
    this.assertAlive(e);
    if (!this.registered.has(c.id)) this.register(c);
    const i = indexOf(e);
    if (c instanceof DataComponent) {
      const cols = this.data.get(c.id) as Record<string, { [n: number]: number }>;
      const values = value as Record<string, number> | undefined;
      for (const field in c.schema) cols[field][i] = values?.[field] ?? 0;
    } else if (c instanceof ObjectComponent) {
      this.objects.get(c.id)!.set(i, value);
    }
    if (!this.hasId(e, c.id)) {
      this.masks[i * this.words + (c.id >> 5)] |= 1 << (c.id & 31);
      for (const q of this.queries) q.check(e, this.masks, i * this.words);
    }
    return this;
  }

  remove(e: Entity, c: Component): this {
    if (this.iterating) {
      this.defer(() => this.remove(e, c));
      return this;
    }
    if (!this.entities.isAlive(e) || !this.hasId(e, c.id)) return this;
    const i = indexOf(e);
    this.masks[i * this.words + (c.id >> 5)] &= ~(1 << (c.id & 31));
    if (c instanceof ObjectComponent) this.objects.get(c.id)!.delete(i);
    for (const q of this.queries) q.check(e, this.masks, i * this.words);
    return this;
  }

  has(e: Entity, c: Component): boolean {
    return this.entities.isAlive(e) && this.hasId(e, c.id);
  }

  private hasId(e: Entity, id: number): boolean {
    return (this.masks[indexOf(e) * this.words + (id >> 5)] & (1 << (id & 31))) !== 0;
  }

  /** Value of an object component, or undefined. */
  get<T>(e: Entity, c: ObjectComponent<T>): T | undefined {
    return this.objects.get(c.id)?.get(indexOf(e)) as T | undefined;
  }

  /** One entity's data component values as a plain object (tools, saves, tests; not hot code). */
  read<S extends Schema>(e: Entity, c: DataComponent<S>): Record<keyof S, number> {
    const cols = this.store(c) as Record<string, { [n: number]: number }>;
    const i = indexOf(e);
    const out = {} as Record<string, number>;
    for (const field in c.schema) out[field] = cols[field][i];
    return out as Record<keyof S, number>;
  }

  private assertAlive(e: Entity): void {
    if (!this.entities.isAlive(e)) throw new Error(`entity ${e} is not alive`);
  }

  // ---- queries -------------------------------------------------------------

  /**
   * A live list of entities that have every component in `all` and none in `none`.
   * Membership updates as components change, so iterating costs only the matches.
   */
  query(all: Component[], none: Component[] = []): Query {
    this.register(...all, ...none);
    const key = Query.key(all, none);
    const existing = this.queries.find((q) => q.key === key);
    if (existing) return existing;
    const q = new Query(this, key, all, none, this.capacity, this.words);
    this.queries.push(q);
    for (let slot = 0; slot < this.entities.highWater; slot++) {
      const e = this.entities.entityAt(slot);
      if (e !== -1) q.check(e, this.masks, slot * this.words);
    }
    return q;
  }

  /** @internal Wraps iteration so structural changes inside it are deferred. */
  beginIteration(): void {
    this.iterating++;
  }

  /** @internal */
  endIteration(): void {
    this.iterating--;
    if (this.iterating === 0) this.flush();
  }

  /** Queues a change to run once no system is iterating. */
  defer(fn: () => void): void {
    this.deferred.push(fn);
  }

  /** Applies deferred changes in the order they were made. */
  flush(): void {
    if (this.iterating) return;
    for (let k = 0; k < this.deferred.length; k++) this.deferred[k]();
    this.deferred.length = 0;
  }
}
