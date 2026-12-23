import * as THREE from 'three';
import { vi } from 'vitest';
import { getBuildingCatalogItem } from '../../src/data/buildings';
import { ParkSimulation, ParkSimulationHooks } from '../../src/systems/ParkSimulation';
import {
  BuildingType,
  ChallengeState,
  DecorationType,
  GridPosition,
  PlaceableBuildingKind,
  RideType,
  ServiceType,
  ShopType,
} from '../../src/types';

/** Deterministic Math.random (mulberry32) so a simulated park plays out the same every run. */
export function seedRandom(seed: number): void {
  let state = seed >>> 0;
  vi.spyOn(Math, 'random').mockImplementation(() => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  });
}

export interface TestPark {
  sim: ParkSimulation;
  /** Ids of the challenges completed so far, in order. Rewards are claimed at once. */
  completed: string[];
  breakdowns: number;
}

/**
 * A new park exactly as the game starts one: the entrance avenue and nothing
 * else. Completed challenges are claimed immediately, as the game does.
 */
export function createPark(hooks: ParkSimulationHooks = {}): TestPark {
  const park: TestPark = { sim: null as unknown as ParkSimulation, completed: [], breakdowns: 0 };
  park.sim = new ParkSimulation(new THREE.Scene(), {
    ...hooks,
    onChallengeCompleted: (challenge: ChallengeState) => {
      park.completed.push(challenge.id);
      park.sim.claimChallenge(challenge.id);
      hooks.onChallengeCompleted?.(challenge);
    },
    onRideBreakdown: (ride, cost) => {
      park.breakdowns += 1;
      hooks.onRideBreakdown?.(ride, cost);
    },
  });
  park.sim.layEntranceAvenue();
  return park;
}

/** Extends the double avenue north from the entrance down to row `toZ`. */
export function extendAvenue(park: TestPark, toZ: number): void {
  for (let z = 17; z >= toZ; z--) {
    park.sim.buildings.placePath({ x: 12, z });
    park.sim.buildings.placePath({ x: 13, z });
  }
}

const RIDE_TYPES = new Set<string>(Object.values(RideType));
const SHOP_TYPES = new Set<string>(Object.values(ShopType));
const SERVICE_TYPES = new Set<string>(Object.values(ServiceType));

/**
 * Buys and places a building the way the player does: it must be affordable
 * and the spot must be valid. Throws otherwise, so a test never silently runs
 * on a park that is not the one it describes. Pass `free` to skip the purchase.
 */
export function build(park: TestPark, kind: PlaceableBuildingKind, position: GridPosition, free = false): void {
  const item = getBuildingCatalogItem(kind);
  if (!item) throw new Error(`Unknown building ${kind}`);
  const { buildings, economy } = park.sim;
  if (!buildings.canPlaceBuilding(position, item.type, kind)) {
    throw new Error(`Cannot place ${kind} at ${position.x},${position.z}`);
  }
  if (!free && !economy.spendMoney(item.cost)) {
    throw new Error(`Cannot afford ${kind} ($${item.cost}, have $${economy.getState().money})`);
  }
  const placed = RIDE_TYPES.has(kind) ? buildings.placeRide(position, kind as RideType)
    : SHOP_TYPES.has(kind) ? buildings.placeShop(position, kind as ShopType)
    : SERVICE_TYPES.has(kind) ? buildings.placeService(position, kind as ServiceType)
    : buildings.placeDecoration(position, kind as DecorationType);
  if (!placed) throw new Error(`Placing ${kind} failed`);
}

export function minutes(count: number): number {
  return count * 60;
}

export interface ParkReading {
  money: number;
  visitors: number;
  happiness: number;
  rating: number;
  incomePerMinute: number;
  profitPerMinute: number;
  totalVisitors: number;
}

export function read(park: TestPark): ParkReading {
  const state = park.sim.economy.getState();
  return {
    money: state.money,
    visitors: state.activeVisitors,
    happiness: state.averageHappiness,
    rating: state.parkRating,
    incomePerMinute: Math.round(state.incomePerMinute),
    profitPerMinute: Math.round(state.netProfit),
    totalVisitors: state.totalVisitors,
  };
}

/** Averages the readings taken once per park minute over `count` minutes. */
export function averageOver(park: TestPark, count: number): ParkReading {
  const sum: ParkReading = { money: 0, visitors: 0, happiness: 0, rating: 0, incomePerMinute: 0, profitPerMinute: 0, totalVisitors: 0 };
  for (let i = 0; i < count; i++) {
    park.sim.advance(minutes(1));
    const reading = read(park);
    (Object.keys(sum) as Array<keyof ParkReading>).forEach(key => { sum[key] += reading[key]; });
  }
  (Object.keys(sum) as Array<keyof ParkReading>).forEach(key => { sum[key] = Math.round(sum[key] / count); });
  sum.money = read(park).money;
  sum.totalVisitors = read(park).totalVisitors;
  return sum;
}

export { BuildingType };
