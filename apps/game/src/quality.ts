/**
 * Quality tiers for the game, matching the performance budgets' device tiers
 * (docs/perf-budgets.md): what each one renders, and how the game picks one.
 *
 * - `?quality=high|medium|low` chooses one outright.
 * - Otherwise a phone or tablet (a coarse pointer, no fine one) gets `low`, and anything
 *   else `medium`. `high` only on request until device data says who can hold it.
 */
import { PERF_BUDGETS, type PerfBudget, type PerfTier } from '@meridian/perf';
import type { ShadowSettings } from '@meridian/render';

export interface QualitySettings {
  tier: PerfTier;
  budget: PerfBudget;
  /** MSAA samples (1 or 4). */
  msaa: 1 | 4;
  /** Highest device pixel ratio the canvas renders at. */
  maxPixelRatio: number;
  /** Frame rate cap (0 = the display's). */
  fpsCap: number;
  /** Coarse terrain out to this many tiles from the car. */
  terrainFar: number;
  shadows: Partial<ShadowSettings>;
  /** Multiplies the car's level-of-detail distances. */
  carLodScale: number;
  /** The nearest level of detail a modelled car is drawn at (phones skip the 250k LOD0). */
  carTopLod: 0 | 1;
  /** Temporal anti-aliasing (steadier edges and fine detail; the desktop tiers). */
  taa: boolean;
  /** Screen-space ambient occlusion and contact shadows (needs TAA to smooth its noise). */
  ao: boolean;
  /** A live reflection probe at the player's car (one cube face a frame). */
  liveReflections: boolean;
  /** Bloom: bright lamps and highlights glow (the desktop tiers). */
  bloom: boolean;
}

export const QUALITY: Record<PerfTier, Omit<QualitySettings, 'tier' | 'budget'>> = {
  high: {
    msaa: 4,
    maxPixelRatio: 2,
    fpsCap: 0,
    terrainFar: 3,
    shadows: {},
    carLodScale: 1.5,
    carTopLod: 0,
    taa: true,
    ao: true,
    liveReflections: true,
    bloom: true,
  },
  medium: {
    msaa: 4,
    maxPixelRatio: 1.5,
    fpsCap: 0,
    terrainFar: 3,
    shadows: {},
    carLodScale: 1,
    carTopLod: 0,
    taa: true,
    ao: true,
    liveReflections: true,
    bloom: true,
  },
  low: {
    msaa: 1,
    maxPixelRatio: 1,
    fpsCap: 30,
    terrainFar: 2,
    shadows: { cascades: 2, resolution: 1024, distance: 90 },
    carLodScale: 0.5,
    carTopLod: 1,
    taa: false,
    ao: false,
    liveReflections: false,
    bloom: false,
  },
};

const isTier = (v: string | null): v is PerfTier => v === 'high' || v === 'medium' || v === 'low';

/** What the tier choice looks at (the browser's, or a test's). */
export interface DeviceHints {
  /** `?quality=` */
  requested: string | null;
  /** A touch screen is the main pointer (`(pointer: coarse)` without `(any-pointer: fine)`). */
  touchOnly: boolean;
}

export function pickQuality(hints: DeviceHints): QualitySettings {
  const tier: PerfTier = isTier(hints.requested) ? hints.requested : hints.touchOnly ? 'low' : 'medium';
  return { tier, budget: PERF_BUDGETS[tier], ...QUALITY[tier] };
}

export function browserHints(params: URLSearchParams): DeviceHints {
  const media = (q: string) => typeof matchMedia === 'function' && matchMedia(q).matches;
  return {
    requested: params.get('quality'),
    touchOnly: media('(pointer: coarse)') && !media('(any-pointer: fine)'),
  };
}

/**
 * The render scale that keeps the drawing buffer within the tier's resolution (its pixel
 * count), for a canvas of `width` × `height` device pixels.
 */
export function resolutionCap(budget: PerfBudget, width: number, height: number): number {
  const target = budget.resolution[0] * budget.resolution[1];
  return Math.min(1, Math.sqrt(target / Math.max(1, width * height)));
}
