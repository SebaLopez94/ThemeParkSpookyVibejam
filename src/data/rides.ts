import { RideType } from '../types';

/**
 * Operating numbers for one ride type. One table instead of a private lookup
 * per stat, so a ride can be balanced by reading a single row.
 */
export interface RideStats {
  /** Riders taken per cycle. */
  capacity: number;
  /** Seconds one cycle lasts once it starts. */
  duration: number;
  /** Raw fun delivered; scaled by the catalog `quality` when a guest rides. */
  funFactor: number;
  /** 0-100. Thrill seekers want it high, relaxers want it low. */
  intensity: number;
  /** 0-100. Lower means more breakdowns. */
  reliability: number;
  /** Upkeep in dollars per minute. */
  upkeepPerMinute: number;
}

export const RIDE_STATS: Record<RideType, RideStats> = {
  [RideType.CAROUSEL]:       { capacity: 6,  duration: 14, funFactor: 16, intensity: 30, reliability: 93, upkeepPerMinute: 21 },
  [RideType.PIRATE_SHIP]:    { capacity: 8,  duration: 16, funFactor: 26, intensity: 62, reliability: 86, upkeepPerMinute: 42 },
  [RideType.FERRIS_WHEEL]:   { capacity: 8,  duration: 22, funFactor: 28, intensity: 34, reliability: 90, upkeepPerMinute: 54 },
  [RideType.KRAKEN_RIDE]:    { capacity: 10, duration: 18, funFactor: 36, intensity: 76, reliability: 80, upkeepPerMinute: 84 },
  [RideType.HAUNTED_HOUSE]:  { capacity: 6,  duration: 24, funFactor: 40, intensity: 55, reliability: 88, upkeepPerMinute: 105 },
  [RideType.INFERNAL_TOWER]: { capacity: 8,  duration: 14, funFactor: 48, intensity: 90, reliability: 76, upkeepPerMinute: 135 },
  [RideType.ROLLER_COASTER]: { capacity: 12, duration: 20, funFactor: 62, intensity: 96, reliability: 70, upkeepPerMinute: 210 },
};

/** Highest fun factor in the table; the tooltip stat bar is scaled against it. */
export const MAX_RIDE_FUN_FACTOR = Math.max(...Object.values(RIDE_STATS).map(stats => stats.funFactor));
