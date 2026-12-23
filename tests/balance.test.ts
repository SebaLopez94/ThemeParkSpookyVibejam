import { afterEach, describe, expect, it, vi } from 'vitest';
import { getAllCatalogItems } from '../src/data/buildings';
import { INITIAL_CHALLENGES, RESEARCH_NODES } from '../src/data/progression';
import { MAX_VISITORS_MOBILE, STARTING_MONEY } from '../src/data/simulation';
import { RideOperationsSystem } from '../src/systems/RideOperationsSystem';
import { RideType } from '../src/types';
import { buildFullPark, buildStarterPark, useDesktopViewport, useMobileViewport } from './helpers/layouts';
import { averageOver, build, createPark, extendAvenue, minutes, read, seedRandom, TestPark } from './helpers/park';
import { playThrough } from './helpers/player';

/**
 * Balance tests: whole parks simulated headless for tens of park minutes.
 * They pin the shape of the game (what pays, what grows, what completes on its
 * own) rather than exact numbers, so every bound has room around the value the
 * simulation produces today. Each check runs on several seeds.
 */
const SEEDS = [11, 23, 47];

/** Challenges a park may earn just by being built and left open: build goals and head counts. */
const PASSIVE_CHALLENGES = new Set([
  'challenge_first_ride',
  'challenge_first_shop',
  'challenge_first_restroom',
  'challenge_visitors_15',
  'challenge_visitors_30',
  'challenge_visitors_60',
]);

const EVERYTHING_COSTS =
  getAllCatalogItems().reduce((sum, item) => sum + item.cost, 0) +
  RESEARCH_NODES.reduce((sum, node) => sum + node.cost, 0);

afterEach(() => {
  vi.restoreAllMocks();
  useDesktopViewport();
});

function starterPark(seed: number): TestPark {
  seedRandom(seed);
  const park = createPark();
  buildStarterPark(park);
  return park;
}

function fullPark(seed: number): TestPark {
  seedRandom(seed);
  const park = createPark();
  buildFullPark(park);
  return park;
}

describe('an empty park', () => {
  it.each(SEEDS)('earns next to nothing and completes no challenge (seed %i)', seed => {
    seedRandom(seed);
    const park = createPark();
    park.sim.advance(minutes(20));

    expect(park.completed).toEqual([]);
    expect(read(park).money).toBeLessThan(STARTING_MONEY + 150);
    // One stray guest is the most an empty park sees; the crowd gate keeps the rating low.
    expect(read(park).rating).toBeLessThanOrEqual(30);
  });

  it('cannot be milked with an expensive ticket', () => {
    seedRandom(SEEDS[0]);
    const park = createPark();
    park.sim.economy.setTicketPrice(50);
    park.sim.advance(minutes(20));

    expect(park.completed).toEqual([]);
    expect(read(park).money).toBeLessThan(STARTING_MONEY + 150);
  });
});

describe('the starter park, built and left alone', () => {
  it('fits in the starting money', () => {
    const park = starterPark(SEEDS[0]);
    expect(read(park).money).toBeGreaterThan(0);
    expect(read(park).money).toBeLessThan(STARTING_MONEY / 2);
  });

  it.each(SEEDS)('makes a modest profit with content guests (seed %i)', seed => {
    const park = starterPark(seed);
    park.sim.advance(minutes(8));
    const steady = averageOver(park, 22);

    expect(steady.profitPerMinute).toBeGreaterThan(120);
    expect(steady.profitPerMinute).toBeLessThan(420);
    expect(steady.happiness).toBeGreaterThan(55);
    expect(steady.happiness).toBeLessThan(78);
    expect(steady.visitors).toBeGreaterThan(10);
    expect(steady.visitors).toBeLessThan(40);
  });

  it.each(SEEDS)('does not play the game for you (seed %i)', seed => {
    const park = starterPark(seed);
    park.sim.advance(minutes(30));

    const earnedWithoutPlaying = park.completed.filter(id => !PASSIVE_CHALLENGES.has(id));
    expect(earnedWithoutPlaying).toEqual([]);
    // Half an hour of waiting buys a fraction of the game, not all of it.
    expect(read(park).money).toBeLessThan(EVERYTHING_COSTS / 2);
  });

  it('empties out when the ticket costs far more than the park is worth', () => {
    const fair = starterPark(SEEDS[0]);
    const greedy = starterPark(SEEDS[0]);
    greedy.sim.economy.setTicketPrice(25);

    fair.sim.advance(minutes(5));
    greedy.sim.advance(minutes(5));
    const fairReading = averageOver(fair, 10);
    const greedyReading = averageOver(greedy, 10);

    expect(greedyReading.visitors).toBeLessThan(fairReading.visitors / 3);
    expect(greedyReading.profitPerMinute).toBeLessThan(0);
    expect(fairReading.profitPerMinute).toBeGreaterThan(0);
  });
});

describe('growing the park', () => {
  it.each(SEEDS)('draws more guests and earns more with more rides (seed %i)', seed => {
    const small = starterPark(seed);
    seedRandom(seed);
    const grown = createPark();
    extendAvenue(grown, 14);
    buildStarterPark(grown);
    build(grown, RideType.FERRIS_WHEEL, { x: 14, z: 15 }, true);
    build(grown, RideType.KRAKEN_RIDE, { x: 9, z: 15 }, true);

    small.sim.advance(minutes(8));
    grown.sim.advance(minutes(8));
    const smallReading = averageOver(small, 15);
    const grownReading = averageOver(grown, 15);

    expect(grownReading.visitors).toBeGreaterThan(smallReading.visitors * 1.4);
    expect(grownReading.profitPerMinute).toBeGreaterThan(smallReading.profitPerMinute * 1.25);
    expect(grownReading.rating).toBeGreaterThan(smallReading.rating);
  });

  it('runs rides full and makes guests wait, never past a ride\'s limits', () => {
    const park = fullPark(SEEDS[0]);
    park.sim.advance(minutes(5));

    const rides = park.sim.buildings.getRides();
    let fullCycles = 0;
    let longestLine = 0;
    for (let second = 0; second < 600; second++) {
      park.sim.advance(1);
      for (const ride of rides) {
        expect(ride.data.ridersCount).toBeLessThanOrEqual(ride.data.capacity);
        expect(ride.data.queue.length).toBeLessThanOrEqual(RideOperationsSystem.maxQueueLength(ride.data));
        if (ride.data.ridersCount === ride.data.capacity) fullCycles++;
        longestLine = Math.max(longestLine, ride.data.queue.length);
      }
    }
    expect(fullCycles).toBeGreaterThan(0);
    expect(longestLine).toBeGreaterThanOrEqual(6);
  });
});

describe('a finished park', () => {
  it.each(SEEDS)('is busy, happy, highly rated and profitable (seed %i)', seed => {
    const park = fullPark(seed);
    park.sim.advance(minutes(10));
    const steady = averageOver(park, 20);

    expect(steady.visitors).toBeGreaterThan(75);
    expect(steady.happiness).toBeGreaterThan(64);
    expect(steady.rating).toBeGreaterThan(80);
    expect(steady.profitPerMinute).toBeGreaterThan(500);
  });

  it.each(SEEDS)('stays profitable under the phone visitor cap (seed %i)', seed => {
    useMobileViewport();
    const park = fullPark(seed);
    expect(park.sim.visitors.getMaxVisitors()).toBe(MAX_VISITORS_MOBILE);

    park.sim.advance(minutes(10));
    const steady = averageOver(park, 20);

    expect(steady.visitors).toBeLessThanOrEqual(MAX_VISITORS_MOBILE);
    expect(steady.profitPerMinute).toBeGreaterThan(200);
    expect(steady.happiness).toBeGreaterThan(64);
  });

  it('lets a phone player complete every challenge', () => {
    useMobileViewport();
    const park = fullPark(SEEDS[0]);
    park.sim.advance(minutes(75));

    const missing = INITIAL_CHALLENGES.map(challenge => challenge.id).filter(id => !park.completed.includes(id));
    expect(missing).toEqual([]);
  });
});

describe('a whole playthrough', () => {
  it.each(SEEDS)('takes a real session to buy everything, without going broke (seed %i)', seed => {
    seedRandom(seed);
    const park = createPark();
    const run = playThrough(park, 150);

    expect(run.minutesToFinish).not.toBeNull();
    expect(run.minutesToFinish!).toBeGreaterThan(30);
    expect(run.minutesToFinish!).toBeLessThan(110);
    expect(run.lowestMoney).toBeGreaterThan(0);
    // The last ride arrives well after the first: the park grows step by step.
    expect(run.rideMinutes[run.rideMinutes.length - 1] - run.rideMinutes[0]).toBeGreaterThan(15);
    console.log(`seed ${seed}: finished in ${run.minutesToFinish} min, rides at ${run.rideMinutes.map(m => m.toFixed(0)).join(', ')} min, `
      + `${park.completed.length}/${INITIAL_CHALLENGES.length} challenges, joy ${read(park).happiness}, rating ${read(park).rating}`);
  });
});
