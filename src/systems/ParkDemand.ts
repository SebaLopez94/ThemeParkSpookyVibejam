import {
  ARRIVALS_PER_PULL_POINT,
  BASE_ARRIVALS_PER_MINUTE,
  FAIR_TICKET_BASE,
  FAIR_TICKET_PER_PULL_POINT,
  FAIR_TICKET_PULL_CAP,
  FAIR_TICKET_RATING_BONUS,
  MAX_SPAWN_INTERVAL_SECONDS,
  MIN_SPAWN_INTERVAL_SECONDS,
  SERVICE_PULL,
  SHOP_PULL,
  TICKET_OVERPRICE_EXPONENT,
  TICKET_OVERPRICE_HAPPINESS_PENALTY,
  TICKET_OVERPRICE_HAPPINESS_PENALTY_MAX,
} from '../data/simulation';

/**
 * How many guests a park draws, and what they think the gate is worth.
 * Pure functions: the visitor system asks them, the UI can show them, and tests
 * can pin them down without a scene.
 */

/** What there is to do in the park. A broken ride pulls nobody. */
export function getAttractionPull(
  rides: ReadonlyArray<{ data: { funFactor: number; phase: string } }>,
  shopCount: number,
  serviceCount: number
): number {
  let pull = shopCount * SHOP_PULL + serviceCount * SERVICE_PULL;
  for (let i = 0; i < rides.length; i++) {
    if (rides[i].data.phase !== 'broken') pull += rides[i].data.funFactor;
  }
  return pull;
}

/**
 * The entry price guests consider fair. It follows what the park offers far
 * more than its rating: the rating falls when guests stay away, and a fair
 * price that fell with it would lock an overpriced park into a spiral.
 */
export function getFairTicketPrice(parkRating: number, attractionPull: number): number {
  const ratingFactor = Math.max(0, Math.min(1, parkRating / 100));
  return FAIR_TICKET_BASE
    + Math.min(attractionPull, FAIR_TICKET_PULL_CAP) * FAIR_TICKET_PER_PULL_POINT
    + ratingFactor * FAIR_TICKET_RATING_BONUS;
}

/** 1 at or below the fair price (slightly above when cheap), falling fast above it. */
export function getTicketDemandFactor(ticketPrice: number, fairPrice: number): number {
  if (ticketPrice <= fairPrice) return 1 + 0.1 * (1 - ticketPrice / fairPrice);
  return Math.pow(fairPrice / ticketPrice, TICKET_OVERPRICE_EXPONENT);
}

export function getArrivalsPerMinute(parkRating: number, attractionPull: number, ticketPrice: number): number {
  const ratingFactor = Math.max(0, Math.min(1, parkRating / 100));
  const base = BASE_ARRIVALS_PER_MINUTE + attractionPull * ARRIVALS_PER_PULL_POINT;
  const ratingMultiplier = 0.35 + ratingFactor * 1.3;
  const fairPrice = getFairTicketPrice(parkRating, attractionPull);
  return base * ratingMultiplier * getTicketDemandFactor(ticketPrice, fairPrice);
}

/** Seconds until the next guest. `jitter` is a 0-1 random number. */
export function getSpawnIntervalSeconds(arrivalsPerMinute: number, jitter: number): number {
  if (arrivalsPerMinute <= 0) return MAX_SPAWN_INTERVAL_SECONDS;
  const interval = (60 / arrivalsPerMinute) * (0.75 + jitter * 0.5);
  return Math.max(MIN_SPAWN_INTERVAL_SECONDS, Math.min(MAX_SPAWN_INTERVAL_SECONDS, interval));
}

/** Happiness a guest loses at the gate for paying more than the park is worth. */
export function getTicketHappinessPenalty(ticketPrice: number, fairPrice: number): number {
  if (ticketPrice <= fairPrice) return 0;
  const overcharge = ticketPrice / fairPrice - 1;
  return Math.min(TICKET_OVERPRICE_HAPPINESS_PENALTY_MAX, overcharge * TICKET_OVERPRICE_HAPPINESS_PENALTY);
}
