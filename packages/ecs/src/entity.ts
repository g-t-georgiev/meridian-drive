/**
 * Entities are plain numbers: the low 20 bits are a slot index, the high 11 bits a
 * generation that changes each time the slot is reused, so a stale id never aliases a
 * new entity. Up to about a million live entities per world.
 */
export type Entity = number;

export const INDEX_BITS = 20;
export const MAX_ENTITIES = 1 << INDEX_BITS;
const INDEX_MASK = MAX_ENTITIES - 1;
const GENERATION_MASK = (1 << 11) - 1;

export const indexOf = (e: Entity): number => e & INDEX_MASK;
export const generationOf = (e: Entity): number => (e >>> INDEX_BITS) & GENERATION_MASK;
const make = (index: number, generation: number): Entity => ((generation << INDEX_BITS) | index) >>> 0;

/** Hands out entity ids and recycles freed slots in first-in, first-out order (deterministic). */
export class EntityAllocator {
  private readonly generations: Uint16Array;
  private readonly alive: Uint8Array;
  private readonly freeList: Uint32Array;
  private freeHead = 0;
  private freeTail = 0;
  private next = 0;
  private liveCount = 0;

  constructor(capacity = MAX_ENTITIES) {
    if (capacity > MAX_ENTITIES) throw new RangeError(`capacity above ${MAX_ENTITIES}`);
    this.generations = new Uint16Array(capacity);
    this.alive = new Uint8Array(capacity);
    this.freeList = new Uint32Array(capacity);
  }

  get capacity(): number {
    return this.alive.length;
  }

  get count(): number {
    return this.liveCount;
  }

  create(): Entity {
    let index: number;
    if (this.freeHead !== this.freeTail) {
      index = this.freeList[this.freeHead % this.freeList.length];
      this.freeHead++;
    } else {
      if (this.next >= this.alive.length) throw new RangeError('out of entity slots');
      index = this.next++;
    }
    this.alive[index] = 1;
    this.liveCount++;
    return make(index, this.generations[index]);
  }

  destroy(e: Entity): boolean {
    if (!this.isAlive(e)) return false;
    const index = indexOf(e);
    this.alive[index] = 0;
    this.generations[index] = (this.generations[index] + 1) & GENERATION_MASK;
    this.freeList[this.freeTail % this.freeList.length] = index;
    this.freeTail++;
    this.liveCount--;
    return true;
  }

  /** Number of slots ever used; live entities all have an index below this. */
  get highWater(): number {
    return this.next;
  }

  /** The live entity in a slot, or -1 if the slot is free. */
  entityAt(index: number): Entity {
    return index < this.next && this.alive[index] === 1 ? make(index, this.generations[index]) : -1;
  }

  isAlive(e: Entity): boolean {
    const index = indexOf(e);
    return index < this.next && this.alive[index] === 1 && this.generations[index] === generationOf(e);
  }
}
