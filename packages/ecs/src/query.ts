import type { Component } from './component.ts';
import { indexOf, type Entity } from './entity.ts';
import type { World } from './world.ts';

/**
 * A live set of entities matching a component filter, kept as a sparse set: `entities`
 * is a dense array of the matches (iterate `0..size`), `sparse` maps a slot to its place
 * in it. Adding and removing are O(1); iterating touches only the matches.
 */
export class Query {
  readonly key: string;
  private readonly world: World;
  private readonly all: Component[];
  private readonly none: Component[];
  private allMask: Uint32Array;
  private noneMask: Uint32Array;
  private words: number;
  /** Matching entities, packed. Valid from 0 to `size - 1`. */
  readonly entities: Uint32Array;
  private readonly sparse: Int32Array;
  size = 0;

  constructor(world: World, key: string, all: Component[], none: Component[], capacity: number, words: number) {
    this.world = world;
    this.key = key;
    this.all = all;
    this.none = none;
    this.words = words;
    this.allMask = Query.mask(all, words);
    this.noneMask = Query.mask(none, words);
    this.entities = new Uint32Array(capacity);
    this.sparse = new Int32Array(capacity).fill(-1);
  }

  static key(all: Component[], none: Component[]): string {
    const ids = (cs: Component[]) =>
      cs
        .map((c) => c.id)
        .sort((a, b) => a - b)
        .join(',');
    return `${ids(all)}|${ids(none)}`;
  }

  private static mask(cs: Component[], words: number): Uint32Array {
    const m = new Uint32Array(words);
    for (const c of cs) m[c.id >> 5] |= 1 << (c.id & 31);
    return m;
  }

  /** @internal The world grew its component bitsets. */
  resize(words: number): void {
    this.words = words;
    this.allMask = Query.mask(this.all, words);
    this.noneMask = Query.mask(this.none, words);
  }

  /** @internal Re-evaluates one entity after its components changed. */
  check(e: Entity, masks: Uint32Array, base: number): void {
    let match = true;
    for (let w = 0; w < this.words; w++) {
      const m = masks[base + w];
      if ((m & this.allMask[w]) !== this.allMask[w] || (m & this.noneMask[w]) !== 0) {
        match = false;
        break;
      }
    }
    const slot = indexOf(e);
    const at = this.sparse[slot];
    if (match && at === -1) {
      this.sparse[slot] = this.size;
      this.entities[this.size++] = e;
    } else if (match && at !== -1) {
      this.entities[at] = e;
    } else if (!match && at !== -1) {
      this.removeAt(at, slot);
    }
  }

  /** @internal */
  remove(e: Entity): void {
    const slot = indexOf(e);
    const at = this.sparse[slot];
    if (at !== -1) this.removeAt(at, slot);
  }

  private removeAt(at: number, slot: number): void {
    const last = this.entities[--this.size];
    this.entities[at] = last;
    this.sparse[indexOf(last)] = at;
    this.sparse[slot] = -1;
  }

  has(e: Entity): boolean {
    return this.sparse[indexOf(e)] !== -1 && this.entities[this.sparse[indexOf(e)]] === e;
  }

  /**
   * Calls `fn` for each match. Structural changes made inside are deferred until the loop
   * ends. Hot systems can instead loop over `entities` up to `size` directly.
   */
  forEach(fn: (e: Entity) => void): void {
    this.world.beginIteration();
    try {
      for (let k = 0; k < this.size; k++) fn(this.entities[k]);
    } finally {
      this.world.endIteration();
    }
  }
}
