import { GridPosition } from '../types';

/**
 * Tunable simulation constants. Everything here is gameplay balance: changing a
 * value changes how the park plays, so `docs/game-logic.md` must follow.
 */

/** Name shown wherever the game refers to itself. */
export const GAME_TITLE = 'Theme Park Vibes';

// ── Time ────────────────────────────────────────────────────────────────────

/** Selectable simulation speeds. `0` pauses the park; building stays available. */
export const GAME_SPEEDS = [0, 1, 2, 3] as const;
export type GameSpeed = (typeof GAME_SPEEDS)[number];

/** Largest simulation step. Faster speeds run several steps instead of a longer one. */
export const MAX_SIMULATION_STEP_SECONDS = 0.1;

// ── Visitors ────────────────────────────────────────────────────────────────

export const MAX_VISITORS_DESKTOP = 200;
/** Kept low enough for phones; every challenge must be reachable under it. */
export const MAX_VISITORS_MOBILE = 80;

/** Need lost per second, before personality multipliers. */
export const NEED_DECAY_PER_SECOND = {
  fun: 0.32,
  hunger: 0.26,
  thirst: 0.3,
  hygiene: 0.18,
} as const;

/** Seconds a visitor plans to stay before growing harder to keep. */
export const NATURAL_STAY_SECONDS = { min: 240, max: 420 } as const;

export const VISITOR_WALLET = { min: 45, max: 120 } as const;

/**
 * Lasting happiness changes (overpaying, queue rage, a fair ride) are kept in a
 * modifier that fades with this half-life, instead of being overwritten by the
 * next needs update.
 */
export const HAPPINESS_MODIFIER_HALF_LIFE_SECONDS = 35;
/** Share of each need in a guest's happiness. Fun weighs most: it is what they came for. */
export const HAPPINESS_WEIGHTS = { fun: 0.46, hunger: 0.18, thirst: 0.18, hygiene: 0.18 } as const;
/** Lasting happiness from a fairly priced ride: a flat thank-you plus a share of the thrill. */
export const RIDE_HAPPINESS_BASE = 2;
export const RIDE_HAPPINESS_PER_FUN = 0.08;
/** Lasting happiness lost by riding something that felt like a rip-off. */
export const RIDE_OVERPRICED_HAPPINESS_PENALTY = 6;
export const HAPPINESS_MODIFIER_LIMIT = 30;

// ── Queues ──────────────────────────────────────────────────────────────────

/** Seconds a ride waits for more riders once the first guest is at the gate. */
export const RIDE_BOARDING_SECONDS = 3.5;
/** A full train does not wait out the boarding window. */
export const RIDE_FULL_BOARDING_SECONDS = 1;
/** Longest queue a ride accepts, in multiples of its capacity. */
export const RIDE_QUEUE_CAPACITY_MULTIPLIER = 2.5;
export const RIDE_MIN_QUEUE_LENGTH = 8;

/** Seconds a guest is willing to stand in a queue, before personality. */
export const QUEUE_PATIENCE_SECONDS = { min: 50, max: 85 } as const;
/** Happiness lost when a guest gives up on a queue. */
export const QUEUE_ABANDON_HAPPINESS_PENALTY = 9;

// ── Breakdowns ──────────────────────────────────────────────────────────────

/** Chance per finished ride cycle = (100 - reliability) / 100 * this factor. */
export const BREAKDOWN_CHANCE_FACTOR = 0.11;
export const BREAKDOWN_REPAIR_SECONDS = { min: 18, max: 32 } as const;
/** Repair bill as a share of the ride's build cost. */
export const BREAKDOWN_REPAIR_COST_RATIO = 0.06;

// ── Counters (shops and services) ───────────────────────────────────────────

export const SHOP_SERVICE_SECONDS = 8;
export const RESTROOM_SERVICE_SECONDS = 7;

// ── Demand ──────────────────────────────────────────────────────────────────

/** Guests per minute a park draws before attractions, rating and ticket price. */
export const BASE_ARRIVALS_PER_MINUTE = 1.5;
/** Extra guests per minute for each point of attraction pull. */
export const ARRIVALS_PER_PULL_POINT = 0.045;
/** Attraction pull added by each shop and each service building. */
export const SHOP_PULL = 4;
export const SERVICE_PULL = 2;
export const MIN_SPAWN_INTERVAL_SECONDS = 1.2;
export const MAX_SPAWN_INTERVAL_SECONDS = 600;
/**
 * Fair entry price = base + attraction pull x per-point (pull capped) + rating bonus.
 * An empty park is worth the base; a complete, well rated one about $22.
 */
export const FAIR_TICKET_BASE = 5;
export const FAIR_TICKET_PER_PULL_POINT = 0.04;
export const FAIR_TICKET_PULL_CAP = 320;
export const FAIR_TICKET_RATING_BONUS = 5;
/** How sharply demand falls once the ticket costs more than guests think is fair. */
export const TICKET_OVERPRICE_EXPONENT = 2.2;
/** Happiness lost at the gate per 100 % of overcharge, and its cap. */
export const TICKET_OVERPRICE_HAPPINESS_PENALTY = 14;
export const TICKET_OVERPRICE_HAPPINESS_PENALTY_MAX = 22;
export const MAX_TICKET_PRICE = 50;

// ── Rating ──────────────────────────────────────────────────────────────────

export const RATING_HAPPINESS_WEIGHT = 0.6;
export const RATING_VARIETY_MAX = 25;
export const RATING_SCENERY_MAX = 15;
/** Rating points granted per challenge reward star, and the cap on that bonus. */
export const PRESTIGE_PER_REWARD_STAR = 0.2;
export const PRESTIGE_MAX = 10;

// ── Economy ─────────────────────────────────────────────────────────────────

/**
 * The avenue every park starts with, from the gate into the grounds. Guests
 * appear and leave at the gate, so a park whose gate has no path gets nobody.
 */
export const ENTRANCE_GATE: Readonly<GridPosition> = { x: 12, z: 24 };
export const ENTRANCE_AVENUE = { minX: 12, maxX: 13, minZ: 18, maxZ: 24 } as const;

export const STARTING_MONEY = 3500;
export const DEFAULT_TICKET_PRICE = 5;
/** Share of the build cost refunded when a building is sold. */
export const SELL_REFUND_RATIO = 0.5;
