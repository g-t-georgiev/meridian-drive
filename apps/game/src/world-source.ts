/**
 * Where the game's world comes from: the importer's files over HTTP (`HttpWorld`), or a
 * small generated world (`SyntheticWorld`) for CI and for running without imported data.
 * Both hand out tiles in the importer's format (`TileData`) and a spawn point on a road.
 */
import type { GraphFile, TileData, WorldManifest } from '@meridian/world-import';
import { RoadNetwork } from './world/road-network.ts';

/** Importer constants (packages/world-import: TILE_SIZE, HEIGHT_RES). */
export const TILE_SIZE = 256;
export const HEIGHT_RES = 65;
/** The importer's schema version this client reads. */
export const SCHEMA_VERSION = 4;

export interface Spawn {
  /** World position on the ground (x east, z south), metres. */
  position: [number, number, number];
  /** Heading: radians about +Y, 0 = facing +Z (south). */
  yaw: number;
}

export interface WorldSource {
  readonly name: string;
  /** One line of credits the game must show (OSM licence etc.). */
  readonly attribution: string;
  /** A tile, or null where the world has no ground. */
  tile(tx: number, tz: number): Promise<TileData | null>;
  /** Where the player starts. */
  spawn(): Spawn;
  /** The road graph with solved heights (clearance rules applied). */
  readonly roads: RoadNetwork;
  /** A race track: no AI traffic at all, ambient or in races. */
  readonly noTraffic?: boolean;
}

/** Point `t` (0..1) of the way along a polyline, and its direction. */
function along(points: [number, number, number][], t: number): Spawn {
  const lengths = points.slice(1).map((p, i) => Math.hypot(p[0] - points[i][0], p[2] - points[i][2]));
  let d = lengths.reduce((a, b) => a + b, 0) * t;
  for (let i = 0; i < lengths.length; i++) {
    if (d <= lengths[i] || i === lengths.length - 1) {
      const [a, b] = [points[i], points[i + 1]];
      const k = lengths[i] > 0 ? Math.min(1, d / lengths[i]) : 0;
      return {
        position: [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k],
        yaw: Math.atan2(b[0] - a[0], b[2] - a[2]),
      };
    }
    d -= lengths[i];
  }
  return { position: points[0], yaw: 0 };
}

const SPAWN_CLASSES = new Set(['primary', 'secondary', 'tertiary']);

/** The point of the roads (not tunnels) nearest (x, z), heading along its segment. */
export function nearestOnRoads(
  edges: readonly { tunnel: boolean; points: [number, number, number][] }[],
  [x, z]: [number, number],
): Spawn {
  let best: Spawn = { position: [x, 0, z], yaw: 0 };
  let bestD = Infinity;
  for (const e of edges) {
    if (e.tunnel) continue;
    for (let i = 0; i + 1 < e.points.length; i++) {
      const [a, b] = [e.points[i], e.points[i + 1]];
      const [dx, dz] = [b[0] - a[0], b[2] - a[2]];
      const len2 = dx * dx + dz * dz;
      const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - a[0]) * dx + (z - a[2]) * dz) / len2)) : 0;
      const p: [number, number, number] = [a[0] + dx * t, a[1] + (b[1] - a[1]) * t, a[2] + dz * t];
      const d = Math.hypot(p[0] - x, p[2] - z);
      if (d < bestD) [bestD, best] = [d, { position: p, yaw: Math.atan2(dx, dz) }];
    }
  }
  return best;
}

/** The importer's output served at `base` (`manifest.json`, `graph.json`, `tiles/<tx>_<tz>.json`). */
export class HttpWorld implements WorldSource {
  readonly name: string;
  readonly attribution: string;
  private readonly base: string;
  private readonly graph: GraphFile;
  private readonly known: Set<string>;
  readonly roads: RoadNetwork;
  readonly noTraffic: boolean;
  /** Where to start instead of the default spawn (the editor's "drive here"), x and z. */
  near?: [number, number];

  private constructor(base: string, manifest: WorldManifest, graph: GraphFile) {
    this.base = base;
    this.name = manifest.name;
    this.attribution = manifest.source.attribution;
    this.noTraffic = manifest.noTraffic === true;
    this.graph = graph;
    this.known = new Set(manifest.tiles.map((t) => t.key));
    this.roads = RoadNetwork.fromGraph(graph);
  }

  static async load(base: string): Promise<HttpWorld> {
    const get = async <T>(file: string): Promise<T> => {
      const res = await fetch(new URL(file, base));
      if (!res.ok) throw new Error(`${file}: HTTP ${res.status} (import the area first: see data/README.md)`);
      const doc = (await res.json()) as T & { schemaVersion?: number };
      if (doc.schemaVersion !== SCHEMA_VERSION)
        throw new Error(`${file}: schema ${doc.schemaVersion}, this client reads ${SCHEMA_VERSION}: re-import`);
      return doc;
    };
    const [manifest, graph] = await Promise.all([get<WorldManifest>('manifest.json'), get<GraphFile>('graph.json')]);
    if (manifest.tileSize !== TILE_SIZE || manifest.heightRes !== HEIGHT_RES)
      throw new Error(`unsupported tile layout ${manifest.tileSize} m / ${manifest.heightRes}`);
    return new HttpWorld(base, manifest, graph);
  }

  async tile(tx: number, tz: number): Promise<TileData | null> {
    const key = `${tx}_${tz}`;
    if (!this.known.has(key)) return null;
    const res = await fetch(new URL(`tiles/${key}.json`, this.base));
    return res.ok ? ((await res.json()) as TileData) : null;
  }

  /**
   * On the road nearest `near`, facing along it, when set; otherwise the middle of the main
   * road edge nearest the world origin.
   */
  spawn(): Spawn {
    if (this.near) return nearestOnRoads(this.graph.edges, this.near);
    let best: GraphFile['edges'][number] | undefined;
    let bestD = Infinity;
    for (const e of this.graph.edges) {
      if (!SPAWN_CLASSES.has(e.roadClass) || e.bridge || e.tunnel || e.length < 60) continue;
      const mid = along(e.points, 0.5).position;
      const d = Math.hypot(mid[0], mid[2]);
      if (d < bestD) [best, bestD] = [e, d];
    }
    if (!best) return { position: [0, 0, 0], yaw: 0 };
    return along(best.points, 0.5);
  }
}

/**
 * A generated world: rolling ground with a long straight road along +Z through the origin
 * (flattened across, so the road is drivable), within ±`extent` tiles. The CI smoke test
 * and `?world=test` use it; nothing is fetched.
 */
export class SyntheticWorld implements WorldSource {
  readonly name = 'Test ground';
  readonly attribution = 'Generated terrain';
  readonly extent: number;
  readonly roads: RoadNetwork;

  constructor(extent = 6) {
    this.extent = extent;
    const z0 = -extent * TILE_SIZE;
    const points: [number, number, number][] = [];
    for (let z = z0; z <= -z0; z += 64) points.push([0, SyntheticWorld.height(0, z), z]);
    this.roads = new RoadNetwork([
      {
        id: 'synthetic:0',
        roadClass: 'secondary',
        lanesForward: 2,
        lanesBackward: 2,
        laneWidth: 3.5,
        bridge: false,
        tunnel: false,
        layer: 0,
        from: 'a',
        to: 'b',
        points,
      },
    ]);
  }

  /** Ground height at (x, z). */
  static height(x: number, z: number): number {
    const hills = 6 * Math.sin(x / 70) * Math.cos(z / 90) + 3 * Math.sin((x + z) / 37);
    const road = Math.exp(-((x / 14) ** 2));
    // Along the road: a gentle 3 % grade with a long crest.
    const grade = 0.03 * z + 4 * Math.sin(z / 160);
    return grade + hills * (1 - road);
  }

  tile(tx: number, tz: number): Promise<TileData | null> {
    if (Math.abs(tx + 0.5) > this.extent || Math.abs(tz + 0.5) > this.extent) return Promise.resolve(null);
    const step = TILE_SIZE / (HEIGHT_RES - 1);
    const heights: number[] = [];
    for (let j = 0; j < HEIGHT_RES; j++)
      for (let i = 0; i < HEIGHT_RES; i++)
        heights.push(SyntheticWorld.height(tx * TILE_SIZE + i * step, tz * TILE_SIZE + j * step));
    const roads: TileData['roads'] =
      tx === 0
        ? [
            {
              edge: 'synthetic:0',
              points: [0, 0.5, 1].map((k): [number, number, number] => {
                const z = (tz + k) * TILE_SIZE;
                return [0, SyntheticWorld.height(0, z), z];
              }),
            },
          ]
        : [];
    return Promise.resolve({
      schemaVersion: SCHEMA_VERSION,
      tx,
      tz,
      heights,
      roads,
      footpaths: [],
      buildings: [],
      areas: [],
    });
  }

  spawn(): Spawn {
    return { position: [0, SyntheticWorld.height(0, 0), 0], yaw: 0 };
  }
}
