/** Field types for hot components, stored as one typed array per field (structure of arrays). */
export type FieldType = 'f32' | 'f64' | 'i8' | 'i16' | 'i32' | 'u8' | 'u16' | 'u32';

type ArrayOf<T extends FieldType> = {
  f32: Float32Array;
  f64: Float64Array;
  i8: Int8Array;
  i16: Int16Array;
  i32: Int32Array;
  u8: Uint8Array;
  u16: Uint16Array;
  u32: Uint32Array;
}[T];

const CTOR = {
  f32: Float32Array,
  f64: Float64Array,
  i8: Int8Array,
  i16: Int16Array,
  i32: Int32Array,
  u8: Uint8Array,
  u16: Uint16Array,
  u32: Uint32Array,
} as const;

export type Schema = Record<string, FieldType>;
export type Columns<S extends Schema> = { readonly [K in keyof S]: ArrayOf<S[K]> };

let nextComponentId = 0;

/**
 * A component made of numbers. It is only a definition: each world allocates the data as
 * one typed array per field, indexed by entity slot, so systems read
 * `pos.x[indexOf(e)]` with no objects and no garbage. Columns can sit on a
 * SharedArrayBuffer so another thread (the render worker) reads them without copying.
 */
export class DataComponent<S extends Schema = Schema> {
  readonly id = nextComponentId++;
  readonly kind = 'data';
  readonly name: string;
  readonly schema: S;

  constructor(name: string, schema: S) {
    this.name = name;
    this.schema = schema;
  }

  /** Allocates a fresh set of columns for `capacity` entities. */
  allocate(capacity: number, shared: boolean): Columns<S> {
    const cols: Record<string, ArrayLike<number>> = {};
    for (const [field, type] of Object.entries(this.schema)) {
      const Ctor = CTOR[type];
      const bytes = Ctor.BYTES_PER_ELEMENT * capacity;
      const buffer =
        shared && typeof SharedArrayBuffer !== 'undefined' ? new SharedArrayBuffer(bytes) : new ArrayBuffer(bytes);
      cols[field] = new Ctor(buffer as ArrayBuffer);
    }
    return cols as Columns<S>;
  }
}

/**
 * A component holding any value (strings, arrays, handles to assets or services). For
 * cold data that systems touch rarely: names, mission state, a car's asset handle.
 */
export class ObjectComponent<T> {
  readonly id = nextComponentId++;
  readonly kind = 'object';
  readonly name: string;
  /** Type marker only; never set. */
  declare readonly _type?: T;

  constructor(name: string) {
    this.name = name;
  }
}

/** A component with no data: only its presence matters (for example `PlayerControlled`). */
export class TagComponent {
  readonly id = nextComponentId++;
  readonly kind = 'tag';
  readonly name: string;

  constructor(name: string) {
    this.name = name;
  }
}

export type Component = DataComponent<Schema> | ObjectComponent<unknown> | TagComponent;

export const defineComponent = <S extends Schema>(name: string, schema: S) => new DataComponent(name, schema);
export const defineObject = <T>(name: string) => new ObjectComponent<T>(name);
export const defineTag = (name: string) => new TagComponent(name);
