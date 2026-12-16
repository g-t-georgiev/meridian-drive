//! Terrain as Rapier heightfields, one per importer tile, streamed around the cars.
//!
//! The world importer writes each 256 m tile's ground as `HEIGHT_RES` × `HEIGHT_RES` heights
//! (65 × 65, 4 m cells), row-major from the tile's −x, −z corner, with border samples shared
//! by neighbouring tiles. Each tile becomes one static heightfield collider. Because
//! neighbours share their border samples, two full-resolution tiles meet with no step and no
//! gap; every vertical ray over the streamed area hits exactly one tile.
//!
//! [`TerrainRings`] decides which tiles a set of cars needs: full resolution within `near`
//! tiles of any car (Chebyshev distance), and a coarse copy (every `COARSE_STEP`-th sample,
//! 17 × 17) out to `far`. Coarse tiles share their border vertices with full ones, so the
//! only mismatch at a full/coarse seam is the coarse grid's interpolation error between
//! those vertices, and no car is ever on a coarse tile (it is at least `near` tiles away).
//! [`Simulation::stream_terrain`](crate::Simulation::stream_terrain) applies the plan,
//! inserting and removing colliders in key order so the world stays deterministic.

use std::collections::BTreeMap;

use vehicle::Surface;

/// Tile edge length, m (the importer's `TILE_SIZE`).
pub const TILE_SIZE: f32 = 256.0;
/// Height samples per tile side (the importer's `HEIGHT_RES`).
pub const HEIGHT_RES: usize = 65;
/// The coarse ring keeps every `COARSE_STEP`-th sample: 17 × 17, 16 m cells.
pub const COARSE_STEP: usize = 4;

/// A tile's grid coordinates: it covers `[tx, tx + 1) × [tz, tz + 1)` times `TILE_SIZE`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct TileKey {
    /// Ordered z first, so iteration goes row by row like the importer's output.
    pub tz: i32,
    pub tx: i32,
}

impl TileKey {
    pub fn new(tx: i32, tz: i32) -> Self {
        Self { tz, tx }
    }

    /// The tile under world point (x, z).
    pub fn at(x: f32, z: f32) -> Self {
        Self::new(libm::floorf(x / TILE_SIZE) as i32, libm::floorf(z / TILE_SIZE) as i32)
    }
}

/// Level of detail for a loaded tile.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Lod {
    Full,
    Coarse,
}

/// A tile's ground: `HEIGHT_RES`² heights in metres, row-major from the −x, −z corner (row
/// = z, column = x), and the surface the terrain gives the wheels.
#[derive(Clone, Debug)]
pub struct TileHeights {
    pub heights: Vec<f32>,
    pub surface: Surface,
}

impl TileHeights {
    /// The heights for `lod`, with their samples per side.
    pub fn grid(&self, lod: Lod) -> (Vec<f32>, usize) {
        match lod {
            Lod::Full => (self.heights.clone(), HEIGHT_RES),
            Lod::Coarse => {
                let n = (HEIGHT_RES - 1) / COARSE_STEP + 1;
                let mut out = Vec::with_capacity(n * n);
                for row in 0..n {
                    for col in 0..n {
                        out.push(self.heights[row * COARSE_STEP * HEIGHT_RES + col * COARSE_STEP]);
                    }
                }
                (out, n)
            }
        }
    }
}

/// Where tiles come from: the importer's files on the server, fetched tiles in the browser,
/// generated ground in tests. `None` means there is no ground there (outside the world).
pub trait TileSource {
    fn tile(&mut self, key: TileKey) -> Option<TileHeights>;
}

/// How far around each car terrain is loaded, in tiles (Chebyshev distance).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TerrainRings {
    /// Full resolution out to this many tiles from a car's tile (1: the 3 × 3 around it).
    pub near: i32,
    /// Coarse out to this many tiles.
    pub far: i32,
}

impl Default for TerrainRings {
    fn default() -> Self {
        Self { near: 1, far: 3 }
    }
}

impl TerrainRings {
    /// The tiles `positions` (world x, z) need, each at the finest level any car asks for.
    pub fn wanted(&self, positions: &[[f32; 2]]) -> BTreeMap<TileKey, Lod> {
        let mut out = BTreeMap::new();
        let far = self.far.max(self.near);
        for p in positions {
            let c = TileKey::at(p[0], p[1]);
            for dz in -far..=far {
                for dx in -far..=far {
                    let key = TileKey::new(c.tx + dx, c.tz + dz);
                    let lod = if dx.abs().max(dz.abs()) <= self.near { Lod::Full } else { Lod::Coarse };
                    let e = out.entry(key).or_insert(lod);
                    if lod == Lod::Full {
                        *e = Lod::Full;
                    }
                }
            }
        }
        out
    }
}

/// What one streaming update did.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct StreamReport {
    pub loaded: u32,
    pub unloaded: u32,
    /// Tiles switched between full and coarse.
    pub changed: u32,
    /// Wanted tiles the source had no ground for.
    pub missing: u32,
}
