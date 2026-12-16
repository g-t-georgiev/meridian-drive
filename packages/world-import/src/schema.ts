/**
 * Versioning of everything the importer writes: the world manifest, the road graph, the
 * tiles and the Unreal export manifest. Each file carries `schemaVersion`; readers reject
 * versions newer than they know and step older ones up through `MIGRATIONS`.
 *
 * Version 1 files called the field `format` and used array positions as road and junction
 * ids. Version 2 has stable ids (see graph.ts). Version 3 adds the datasets used, with
 * their licences, to the manifests (`source.datasets`, see provenance.ts). Version 4 moves the
 * Unreal export to the project-wide axis convention of crates/coords (X south, Y west).
 */
import { compareEdgeIds, edgeId, junctionId } from './graph.ts';
import { attributionFor, type DatasetId } from './provenance.ts';

export const SCHEMA_VERSION = 4;

export type SchemaKind = 'manifest' | 'graph' | 'tile' | 'ue-manifest';

export class SchemaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SchemaError';
  }
}

type Json = Record<string, unknown>;
/** Migrations per kind: `[v]` turns a version-v document into version v + 1. */
type Migration = (doc: Json) => Json;

const renameFormat: Migration = (doc) => {
  const rest = { ...doc };
  delete rest.format;
  return { schemaVersion: 2, ...rest };
};

interface V1Graph {
  junctions: { id: number; osmNode: number; edges: number[] }[];
  edges: { id: number; wayId: number; from: number; to: number }[];
}

/**
 * v1 graphs numbered junctions and edges by position. Junctions map to their OSM node;
 * edges of one way were written in split order, so their order within the way gives k
 * (exact unless a zero-length split was dropped, which v1 can't tell apart).
 */
const migrateGraphV1: Migration = (doc) => {
  const g = doc as unknown as V1Graph & Json;
  const junction = new Map(g.junctions.map((j) => [j.id, junctionId(j.osmNode)]));
  const seen = new Map<number, number>();
  const edge = new Map<number, string>();
  for (const e of [...g.edges].sort((a, b) => a.id - b.id)) {
    const k = seen.get(e.wayId) ?? 0;
    seen.set(e.wayId, k + 1);
    edge.set(e.id, edgeId(e.wayId, k));
  }
  const rest: Json = { ...g };
  delete rest.format;
  return {
    ...rest,
    schemaVersion: 2,
    junctions: g.junctions.map((j) => ({
      ...j,
      id: junction.get(j.id),
      edges: j.edges.map((id) => edge.get(id)).sort((a, b) => compareEdgeIds(a!, b!)),
    })),
    edges: g.edges.map((e) => ({ ...e, id: edge.get(e.id), from: junction.get(e.from), to: junction.get(e.to) })),
  };
};

const bump =
  (to: number): Migration =>
  (doc) => ({ ...doc, schemaVersion: to });

/** v2 manifests named OSM and the terrain tiles in their attribution text only. */
const v2Datasets = (attribution: unknown): DatasetId[] =>
  typeof attribution === 'string' && !/terrain/i.test(attribution) ? ['osm'] : ['osm', 'terrain-tiles'];

const addDatasets: Migration = (doc) => {
  const source = (doc.source ?? {}) as Json;
  const { datasets } = attributionFor(v2Datasets(source.attribution));
  return { ...doc, schemaVersion: 3, source: { ...source, datasets } };
};

const addUeDatasets: Migration = (doc) => ({
  ...doc,
  schemaVersion: 3,
  datasets: attributionFor(v2Datasets(doc.attribution)).datasets,
});

const rejectUeV3: Migration = () => {
  throw new SchemaError('Unreal export schema 3 used X east / Y south axes: re-export the world with --ue');
};

const rejectTileV1: Migration = () => {
  throw new SchemaError('tile schema 1 refers to roads by array position, which no longer exists: re-import the world');
};

export const MIGRATIONS: Record<SchemaKind, Record<number, Migration>> = {
  manifest: { 1: renameFormat, 2: addDatasets, 3: bump(4) },
  'ue-manifest': { 1: renameFormat, 2: addUeDatasets, 3: rejectUeV3 },
  graph: { 1: migrateGraphV1, 2: bump(3), 3: bump(4) },
  tile: { 1: rejectTileV1, 2: bump(3), 3: bump(4) },
};

/** The schema version of a parsed document (`format` in version 1 files). */
export function schemaVersionOf(doc: unknown): number {
  const d = doc as Json;
  const v = d && typeof d === 'object' ? (d.schemaVersion ?? d.format) : undefined;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1)
    throw new SchemaError('not a versioned Meridian Drive world file (no schemaVersion)');
  return v;
}

/**
 * Checks a parsed document's version and migrates it to SCHEMA_VERSION. Throws a
 * SchemaError for files from a newer importer or versions with no migration.
 */
export function readVersioned<T>(kind: SchemaKind, doc: unknown): T {
  let v = schemaVersionOf(doc);
  if (v > SCHEMA_VERSION)
    throw new SchemaError(
      `${kind} has schema version ${v}, newer than this reader (${SCHEMA_VERSION}): update the importer`,
    );
  let d = doc as Json;
  while (v < SCHEMA_VERSION) {
    const step = MIGRATIONS[kind][v];
    if (!step) throw new SchemaError(`no migration for ${kind} schema ${v}`);
    d = step(d);
    v++;
  }
  return d as T;
}

/**
 * A stable id for generated content with no source id (editor-made or procedural features):
 * `<prefix><hash>` over its canonical JSON, so the same content always gets the same id.
 */
export function contentId(prefix: string, content: unknown): string {
  const text = JSON.stringify(content, (_, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Json).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
  // FNV-1a, 52 bits (safe in a double), as hex.
  let h = 0xcbf29ce484222325n;
  for (let i = 0; i < text.length; i++) {
    h ^= BigInt(text.charCodeAt(i));
    h = (h * 0x100000001b3n) & 0xfffffffffffffn;
  }
  return `${prefix}${h.toString(16).padStart(13, '0')}`;
}
