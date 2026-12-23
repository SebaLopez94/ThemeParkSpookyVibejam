import { describe, expect, it } from 'vitest';
import { MAX_TICKET_PRICE, PRESTIGE_MAX, STARTING_MONEY } from '../src/data/simulation';
import { EconomySystem } from '../src/systems/EconomySystem';

/** Advances park time in the game's own 0.1 s steps. */
function pass(economy: EconomySystem, seconds: number): void {
  for (let t = 0; t < seconds * 10; t++) economy.tick(0.1);
}

describe('EconomySystem finances', () => {
  it('reports profit as a per-minute rate, not a lifetime total', () => {
    const economy = new EconomySystem();
    economy.addIncome(600);
    economy.chargeExpense(100);
    expect(economy.getState().netProfit).toBe(500);

    // A minute later with nothing earned, the park is earning nothing.
    pass(economy, 61);
    const state = economy.getState();
    expect(state.incomePerMinute).toBe(0);
    expect(state.expensesPerMinute).toBe(0);
    expect(state.netProfit).toBe(0);
    expect(state.money).toBe(STARTING_MONEY + 500);
  });

  it('sums the last sixty seconds of steady income', () => {
    const economy = new EconomySystem();
    for (let second = 0; second < 180; second++) {
      economy.addIncome(5);
      pass(economy, 1);
    }
    const rate = economy.getState().incomePerMinute;
    expect(rate).toBeGreaterThanOrEqual(295);
    expect(rate).toBeLessThanOrEqual(300);
  });

  it('keeps construction, refunds and rewards out of the profit rate', () => {
    const economy = new EconomySystem();
    expect(economy.spendMoney(1000)).toBe(true);
    economy.addFunds(450);
    const state = economy.getState();
    expect(state.money).toBe(STARTING_MONEY - 1000 + 450);
    expect(state.netProfit).toBe(0);
    expect(state.incomePerMinute).toBe(0);
    expect(state.expensesPerMinute).toBe(0);
  });

  it('refuses a purchase it cannot afford but always pays upkeep', () => {
    const economy = new EconomySystem();
    expect(economy.spendMoney(STARTING_MONEY + 1)).toBe(false);
    expect(economy.getState().money).toBe(STARTING_MONEY);

    economy.chargeExpense(STARTING_MONEY + 200);
    expect(economy.getState().money).toBe(-200);
  });

  it('counts the ticket as income when a guest enters', () => {
    const economy = new EconomySystem();
    economy.setTicketPrice(8);
    economy.addVisitor();
    const state = economy.getState();
    expect(state.money).toBe(STARTING_MONEY + 8);
    expect(state.incomePerMinute).toBe(8);
    expect(state.totalVisitors).toBe(1);
    expect(state.activeVisitors).toBe(1);
  });

  it('clamps the ticket price', () => {
    const economy = new EconomySystem();
    economy.setTicketPrice(999);
    expect(economy.ticketPrice).toBe(MAX_TICKET_PRICE);
    economy.setTicketPrice(-5);
    expect(economy.ticketPrice).toBe(0);
  });
});

describe('EconomySystem rating', () => {
  it('cannot rate an empty park highly, whatever it contains', () => {
    const economy = new EconomySystem();
    economy.updateParkRating(100, 25, 15, 0, PRESTIGE_MAX);
    expect(economy.parkRating).toBeLessThanOrEqual(15);
  });

  it('needs happy guests, variety and scenery together for a top rating', () => {
    const rate = (happiness: number, variety: number, scenery: number, prestige: number): number => {
      const economy = new EconomySystem();
      economy.updateParkRating(happiness, variety, scenery, 60, prestige);
      return economy.parkRating;
    };
    const everything = rate(80, 25, 15, PRESTIGE_MAX);
    expect(everything).toBeGreaterThanOrEqual(90);
    expect(rate(80, 5, 0, 0)).toBeLessThan(60);
    expect(rate(40, 25, 15, PRESTIGE_MAX)).toBeLessThan(everything - 20);
  });

  it('counts challenge prestige as lasting rating', () => {
    const withPrestige = new EconomySystem();
    const without = new EconomySystem();
    withPrestige.updateParkRating(60, 10, 5, 30, 8);
    without.updateParkRating(60, 10, 5, 30, 0);
    expect(withPrestige.parkRating - without.parkRating).toBe(8);
  });

  it('limits the rating a thin crowd can prove', () => {
    const economy = new EconomySystem();
    economy.updateParkRating(100, 25, 15, 4, PRESTIGE_MAX);
    expect(economy.parkRating).toBeLessThanOrEqual(30);
  });
});
