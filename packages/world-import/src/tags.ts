/** Turns OSM tags into the game's road, surface and building attributes. */

export type RoadClass =
  | 'motorway'
  | 'trunk'
  | 'primary'
  | 'secondary'
  | 'tertiary'
  | 'residential'
  | 'service'
  | 'track';

export type FootClass = 'footway' | 'pedestrian' | 'steps' | 'path' | 'cycleway';

export type Surface = 'asphalt' | 'concrete' | 'cobblestone' | 'gravel' | 'dirt' | 'grass' | 'sand';

export interface RoadAttributes {
  roadClass: RoadClass;
  /** Lanes in the direction of the way's geometry. */
  lanesForward: number;
  /** Lanes against the geometry; 0 for one-way roads. */
  lanesBackward: number;
  laneWidth: number;
  /** Speed limit in m/s. */
  speedLimit: number;
  surface: Surface;
  bridge: boolean;
  tunnel: boolean;
  layer: number;
  name?: string;
  /** The way was tagged oneway=-1: geometry must be reversed by the caller. */
  reversed: boolean;
}

const ROAD_CLASS: Record<string, RoadClass> = {
  motorway: 'motorway',
  motorway_link: 'motorway',
  trunk: 'trunk',
  trunk_link: 'trunk',
  primary: 'primary',
  primary_link: 'primary',
  secondary: 'secondary',
  secondary_link: 'secondary',
  tertiary: 'tertiary',
  tertiary_link: 'tertiary',
  residential: 'residential',
  unclassified: 'residential',
  living_street: 'residential',
  service: 'service',
  track: 'track',
};

const FOOT_CLASS: Record<string, FootClass> = {
  footway: 'footway',
  pedestrian: 'pedestrian',
  steps: 'steps',
  path: 'path',
  cycleway: 'cycleway',
  corridor: 'footway',
};

/** Default lanes per direction for a two-way road, by class. */
const DEFAULT_LANES: Record<RoadClass, number> = {
  motorway: 3,
  trunk: 2,
  primary: 2,
  secondary: 1,
  tertiary: 1,
  residential: 1,
  service: 1,
  track: 1,
};

const LANE_WIDTH: Record<RoadClass, number> = {
  motorway: 3.7,
  trunk: 3.6,
  primary: 3.5,
  secondary: 3.4,
  tertiary: 3.3,
  residential: 3.2,
  service: 3.0,
  track: 2.8,
};

/** Default speed limits in km/h (US urban defaults; overridden by maxspeed). */
const DEFAULT_SPEED_KMH: Record<RoadClass, number> = {
  motorway: 105,
  trunk: 80,
  primary: 56,
  secondary: 56,
  tertiary: 48,
  residential: 40,
  service: 24,
  track: 30,
};

const SURFACE: Record<string, Surface> = {
  asphalt: 'asphalt',
  paved: 'asphalt',
  chipseal: 'asphalt',
  concrete: 'concrete',
  'concrete:plates': 'concrete',
  paving_stones: 'cobblestone',
  sett: 'cobblestone',
  cobblestone: 'cobblestone',
  unpaved: 'gravel',
  gravel: 'gravel',
  fine_gravel: 'gravel',
  compacted: 'gravel',
  dirt: 'dirt',
  earth: 'dirt',
  ground: 'dirt',
  mud: 'dirt',
  grass: 'grass',
  sand: 'sand',
};

export function roadClassOf(tags: Record<string, string> | undefined): RoadClass | undefined {
  const hw = tags?.highway;
  if (!hw) return undefined;
  if (tags.area === 'yes') return undefined;
  return ROAD_CLASS[hw];
}

export function footClassOf(tags: Record<string, string> | undefined): FootClass | undefined {
  const hw = tags?.highway;
  return hw ? FOOT_CLASS[hw] : undefined;
}

/** Parses an OSM maxspeed value ("35 mph", "50", "none") into m/s. */
export function parseMaxspeed(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const m = /^\s*(\d+(?:\.\d+)?)\s*(mph|km\/h|kmh)?\s*$/i.exec(value);
  if (!m) return undefined;
  const n = Number(m[1]);
  const kmh = m[2]?.toLowerCase() === 'mph' ? n * 1.609344 : n;
  return kmh / 3.6;
}

function int(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

export function roadAttributes(tags: Record<string, string>, roadClass: RoadClass): RoadAttributes {
  const oneway =
    tags.oneway === 'yes' ||
    tags.oneway === '1' ||
    tags.oneway === '-1' ||
    tags.junction === 'roundabout' ||
    (roadClass === 'motorway' && tags.oneway !== 'no');
  const reversed = tags.oneway === '-1';

  const total = int(tags.lanes);
  let fwd = int(tags['lanes:forward']);
  let bwd = int(tags['lanes:backward']);
  if (oneway) {
    fwd = fwd ?? total ?? DEFAULT_LANES[roadClass];
    bwd = 0;
  } else if (fwd === undefined || bwd === undefined) {
    if (total !== undefined) {
      if (fwd !== undefined) bwd = Math.max(total - fwd, 1);
      else if (bwd !== undefined) fwd = Math.max(total - bwd, 1);
      else {
        fwd = Math.max(Math.ceil(total / 2), 1);
        bwd = Math.max(total - fwd, 1);
      }
    } else {
      fwd = fwd ?? DEFAULT_LANES[roadClass];
      bwd = bwd ?? DEFAULT_LANES[roadClass];
    }
  }

  const layer = int(tags.layer?.replace('-', '')) ?? 0;
  return {
    roadClass,
    lanesForward: Math.max(fwd, 1),
    lanesBackward: bwd,
    laneWidth: LANE_WIDTH[roadClass],
    speedLimit: parseMaxspeed(tags.maxspeed) ?? DEFAULT_SPEED_KMH[roadClass] / 3.6,
    surface: SURFACE[tags.surface ?? ''] ?? (roadClass === 'track' ? 'dirt' : 'asphalt'),
    bridge: tags.bridge !== undefined && tags.bridge !== 'no',
    tunnel: tags.tunnel !== undefined && tags.tunnel !== 'no',
    layer: tags.layer?.startsWith('-') ? -layer : layer,
    name: tags.name,
    reversed,
  };
}

/** Building height in metres from height, building:levels, or a default by building type. */
export function buildingHeight(tags: Record<string, string>): number {
  const h = Number.parseFloat(tags.height ?? '');
  if (Number.isFinite(h) && h > 0) return h;
  const levels = Number.parseFloat(tags['building:levels'] ?? '');
  if (Number.isFinite(levels) && levels > 0) return levels * 3.2 + 1;
  switch (tags.building) {
    case 'house':
    case 'garage':
    case 'shed':
      return 5;
    case 'apartments':
    case 'residential':
      return 14;
    case 'commercial':
    case 'office':
      return 20;
    default:
      return 9;
  }
}

export type AreaKind = 'park' | 'grass' | 'water' | 'parking' | 'plaza' | 'forest' | 'sports';

export function areaKindOf(tags: Record<string, string> | undefined): AreaKind | undefined {
  if (!tags) return undefined;
  if (tags.natural === 'water' || tags.waterway === 'riverbank' || tags.water) return 'water';
  if (tags.landuse === 'forest' || tags.natural === 'wood') return 'forest';
  if (tags.leisure === 'park' || tags.leisure === 'garden') return 'park';
  if (tags.leisure === 'pitch' || tags.leisure === 'sports_centre' || tags.leisure === 'playground') return 'sports';
  if (tags.landuse === 'grass' || tags.landuse === 'meadow' || tags.natural === 'grassland') return 'grass';
  if (tags.amenity === 'parking') return 'parking';
  if (tags.highway === 'pedestrian' && tags.area === 'yes') return 'plaza';
  return undefined;
}
