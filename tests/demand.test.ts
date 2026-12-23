import { describe, expect, it } from 'vitest';
import { FAIR_TICKET_BASE, MAX_SPAWN_INTERVAL_SECONDS, MIN_SPAWN_INTERVAL_SECONDS } from '../src/data/simulation';
import {
  getArrivalsPerMinute,
  getAttractionPull,
  getFairTicketPrice,
  getSpawnIntervalSeconds,
  getTicketDemandFactor,
  getTicketHappinessPenalty,
} from '../src/systems/ParkDemand';

const ride = (funFactor: number, phase = 'idle') => ({ data: { funFactor, phase } });

describe('ParkDemand', () => {
  it('draws more guests the more there is to do', () => {
    const small = getAttractionPull([ride(16)], 1, 0);
    const large = getAttractionPull([ride(16), ride(62), ride(40)], 3, 1);
    expect(large).toBeGreaterThan(small);
    expect(getArrivalsPerMinute(60, large, 5)).toBeGreaterThan(getArrivalsPerMinute(60, small, 5));
  });

  it('does not count a broken ride as an attraction', () => {
    expect(getAttractionPull([ride(62, 'broken')], 0, 0)).toBe(0);
    expect(getAttractionPull([ride(62, 'running')], 0, 0)).toBe(62);
  });

  it('draws more guests to a better rated park', () => {
    expect(getArrivalsPerMinute(90, 100, 5)).toBeGreaterThan(getArrivalsPerMinute(30, 100, 5));
  });

  it('values an empty park at the base ticket and a big one at much more', () => {
    expect(getFairTicketPrice(0, 0)).toBe(FAIR_TICKET_BASE);
    expect(getFairTicketPrice(85, 300)).toBeGreaterThan(FAIR_TICKET_BASE * 3);
  });

  it('keeps the fair price mostly independent of the rating', () => {
    // An overpriced park loses guests and with them rating; the fair price must not collapse too.
    const healthy = getFairTicketPrice(70, 120);
    const deserted = getFairTicketPrice(10, 120);
    expect(deserted).toBeGreaterThan(healthy * 0.65);
  });

  it('loses guests fast once the ticket is overpriced', () => {
    const fair = 10;
    expect(getTicketDemandFactor(10, fair)).toBeCloseTo(1, 5);
    expect(getTicketDemandFactor(5, fair)).toBeGreaterThan(1);
    expect(getTicketDemandFactor(5, fair)).toBeLessThanOrEqual(1.1);
    expect(getTicketDemandFactor(15, fair)).toBeLessThan(0.5);
    expect(getTicketDemandFactor(30, fair)).toBeLessThan(0.1);
  });

  it('makes the best ticket price a real choice, not always the maximum', () => {
    const pull = 120;
    const rating = 65;
    const revenue = (price: number) => price * getArrivalsPerMinute(rating, pull, price);
    const fair = Math.round(getFairTicketPrice(rating, pull));
    expect(revenue(fair)).toBeGreaterThan(revenue(50));
    expect(revenue(fair)).toBeGreaterThan(revenue(1));
  });

  it('sours guests at the gate only when they are overcharged', () => {
    expect(getTicketHappinessPenalty(8, 10)).toBe(0);
    expect(getTicketHappinessPenalty(10, 10)).toBe(0);
    const mild = getTicketHappinessPenalty(12, 10);
    const steep = getTicketHappinessPenalty(40, 10);
    expect(mild).toBeGreaterThan(0);
    expect(steep).toBeGreaterThan(mild);
    expect(steep).toBeLessThanOrEqual(22);
  });

  it('turns arrivals into a bounded spawn interval', () => {
    expect(getSpawnIntervalSeconds(0, 0.5)).toBe(MAX_SPAWN_INTERVAL_SECONDS);
    expect(getSpawnIntervalSeconds(10_000, 0.5)).toBe(MIN_SPAWN_INTERVAL_SECONDS);
    expect(getSpawnIntervalSeconds(6, 0.5)).toBeCloseTo(10, 5);
  });
});
