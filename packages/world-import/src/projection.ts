import type { LatLon } from './osm.ts';

/** WGS84 ellipsoid. */
const A = 6378137.0;
const F = 1 / 298.257223563;
const E2 = F * (2 - F);
const DEG = Math.PI / 180;

export interface Vec2 {
  x: number;
  /** North is +z, matching a Y-up 3D world where the ground is the XZ plane. */
  z: number;
}

/**
 * Local East-North-Up projection around an origin. x = east metres, z = -north metres
 * (so a right-handed Y-up world sees north as -z, the usual 3D convention).
 * Accurate to centimetres within tens of kilometres, which covers one region.
 */
export class LocalProjection {
  readonly origin: LatLon;
  private readonly ox: number;
  private readonly oy: number;
  private readonly oz: number;
  private readonly sinLat: number;
  private readonly cosLat: number;
  private readonly sinLon: number;
  private readonly cosLon: number;

  constructor(origin: LatLon) {
    this.origin = origin;
    const [x, y, z] = toEcef(origin.lat, origin.lon);
    this.ox = x;
    this.oy = y;
    this.oz = z;
    this.sinLat = Math.sin(origin.lat * DEG);
    this.cosLat = Math.cos(origin.lat * DEG);
    this.sinLon = Math.sin(origin.lon * DEG);
    this.cosLon = Math.cos(origin.lon * DEG);
  }

  project(p: LatLon): Vec2 {
    const [x, y, z] = toEcef(p.lat, p.lon);
    const dx = x - this.ox;
    const dy = y - this.oy;
    const dz = z - this.oz;
    const east = -this.sinLon * dx + this.cosLon * dy;
    const north = -this.sinLat * this.cosLon * dx - this.sinLat * this.sinLon * dy + this.cosLat * dz;
    return { x: east, z: -north };
  }

  /** Inverse of `project`, by Newton steps from a spherical first guess (sub-millimetre). */
  unproject(v: Vec2): LatLon {
    const r = 6371008.8;
    let lat = this.origin.lat + (-v.z / r) / DEG;
    let lon = this.origin.lon + (v.x / (r * this.cosLat)) / DEG;
    for (let i = 0; i < 3; i++) {
      const p = this.project({ lat, lon });
      lat += (-(v.z - p.z) / r) / DEG;
      lon += ((v.x - p.x) / (r * Math.cos(lat * DEG))) / DEG;
    }
    return { lat, lon };
  }
}

function toEcef(latDeg: number, lonDeg: number): [number, number, number] {
  const lat = latDeg * DEG;
  const lon = lonDeg * DEG;
  const s = Math.sin(lat);
  const n = A / Math.sqrt(1 - E2 * s * s);
  const c = Math.cos(lat);
  return [n * c * Math.cos(lon), n * c * Math.sin(lon), n * (1 - E2) * s];
}
