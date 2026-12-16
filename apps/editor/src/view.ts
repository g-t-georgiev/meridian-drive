/**
 * The map's camera: a centre in world metres (x east, z south) and a scale in metres per
 * pixel. North is up on screen, so screen y grows with world z.
 */
export interface Rect {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

export const MIN_MPP = 0.05;
export const MAX_MPP = 200;

export class MapView {
  cx = 0;
  cz = 0;
  /** Metres per CSS pixel. */
  mpp = 4;
  width = 800;
  height = 600;

  toScreen(x: number, z: number): [number, number] {
    return [(x - this.cx) / this.mpp + this.width / 2, (z - this.cz) / this.mpp + this.height / 2];
  }

  toWorld(sx: number, sy: number): [number, number] {
    return [(sx - this.width / 2) * this.mpp + this.cx, (sy - this.height / 2) * this.mpp + this.cz];
  }

  /** The world rectangle on screen. */
  bounds(): Rect {
    const [minX, minZ] = this.toWorld(0, 0);
    const [maxX, maxZ] = this.toWorld(this.width, this.height);
    return { minX, minZ, maxX, maxZ };
  }

  /** Pans by a screen-space drag. */
  pan(dx: number, dy: number): void {
    this.cx -= dx * this.mpp;
    this.cz -= dy * this.mpp;
  }

  /** Zooms by `factor` (> 1 zooms in) keeping the world point under (sx, sy) fixed. */
  zoomAt(sx: number, sy: number, factor: number): void {
    const [wx, wz] = this.toWorld(sx, sy);
    this.mpp = Math.min(MAX_MPP, Math.max(MIN_MPP, this.mpp / factor));
    const [nx, nz] = this.toWorld(sx, sy);
    this.cx += wx - nx;
    this.cz += wz - nz;
  }

  /** Frames a world rectangle with a margin. */
  fit(r: Rect, margin = 0.05): void {
    this.cx = (r.minX + r.maxX) / 2;
    this.cz = (r.minZ + r.maxZ) / 2;
    const mpp = Math.max((r.maxX - r.minX) / this.width, (r.maxZ - r.minZ) / this.height) * (1 + 2 * margin);
    this.mpp = Math.min(MAX_MPP, Math.max(MIN_MPP, mpp));
  }
}
