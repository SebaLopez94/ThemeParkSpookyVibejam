import { getBuildingCatalogItem } from '../../src/data/buildings';
import { RESEARCH_NODES } from '../../src/data/progression';
import { DecorationType, GridPosition, PlaceableBuildingKind, RideType, ServiceType, ShopType } from '../../src/types';
import { build, extendAvenue, read, TestPark } from './park';
import { buildStarterPark } from './layouts';

type Step =
  | { research: string }
  | { build: PlaceableBuildingKind; at: GridPosition };

/**
 * A sensible order to grow the starter park into a finished one: research a
 * ride, build it, keep food, drink, restrooms and scenery in step.
 */
const GROWTH_PLAN: Step[] = [
  { research: 'research_eye_of_doom' },
  { build: RideType.FERRIS_WHEEL, at: { x: 14, z: 15 } },
  { research: 'research_macabre_props' },
  { build: DecorationType.FRANKENSTEIN_DECORATION, at: { x: 11, z: 24 } },
  { build: DecorationType.SKELETON_DECORATION, at: { x: 14, z: 24 } },
  { build: DecorationType.SKELETON_DECORATION, at: { x: 14, z: 18 } },
  { research: 'research_kraken' },
  { build: RideType.KRAKEN_RIDE, at: { x: 9, z: 15 } },
  { build: ShopType.FOOD_STALL, at: { x: 11, z: 14 } },
  { build: ShopType.DRINK_STAND, at: { x: 14, z: 14 } },
  { research: 'research_voodoo_trinkets' },
  { build: ShopType.GIFT_SHOP, at: { x: 11, z: 10 } },
  { research: 'research_haunted_house' },
  { build: RideType.HAUNTED_HOUSE, at: { x: 14, z: 11 } },
  { build: ServiceType.RESTROOM, at: { x: 14, z: 10 } },
  { build: DecorationType.FRANKENSTEIN_DECORATION, at: { x: 10, z: 14 } },
  { build: DecorationType.FRANKENSTEIN_DECORATION, at: { x: 15, z: 14 } },
  { build: DecorationType.SKELETON_DECORATION, at: { x: 10, z: 10 } },
  { build: DecorationType.SKELETON_DECORATION, at: { x: 15, z: 10 } },
  { research: 'research_infernal_tower' },
  { build: RideType.INFERNAL_TOWER, at: { x: 9, z: 11 } },
  { build: ShopType.FOOD_STALL, at: { x: 11, z: 5 } },
  { build: ShopType.DRINK_STAND, at: { x: 14, z: 9 } },
  { build: ServiceType.RESTROOM, at: { x: 11, z: 9 } },
  { research: 'research_terror_coaster' },
  { build: RideType.ROLLER_COASTER, at: { x: 14, z: 5 } },
  { build: DecorationType.FRANKENSTEIN_DECORATION, at: { x: 11, z: 4 } },
  { build: DecorationType.FRANKENSTEIN_DECORATION, at: { x: 14, z: 4 } },
  { build: DecorationType.SKELETON_DECORATION, at: { x: 11, z: 3 } },
  { build: DecorationType.SKELETON_DECORATION, at: { x: 14, z: 3 } },
  { build: DecorationType.FRANKENSTEIN_DECORATION, at: { x: 10, z: 9 } },
  { build: DecorationType.FRANKENSTEIN_DECORATION, at: { x: 15, z: 9 } },
  { build: DecorationType.SKELETON_DECORATION, at: { x: 10, z: 18 } },
  { build: DecorationType.SKELETON_DECORATION, at: { x: 15, z: 18 } },
];

/** Cash the player keeps back so upkeep and a repair bill never push the park into debt. */
const SAFETY_CUSHION = 700;
const DECISION_INTERVAL_SECONDS = 5;

export interface Playthrough {
  /** Park minutes until the last step of the plan was bought, or null if it never was. */
  minutesToFinish: number | null;
  /** Park minute at which each ride was built, in order. */
  rideMinutes: number[];
  lowestMoney: number;
}

function stepCost(step: Step): number {
  if ('research' in step) return RESEARCH_NODES.find(node => node.id === step.research)!.cost;
  return getBuildingCatalogItem(step.build).cost;
}

/**
 * Plays a park from the first click: builds the starter park, then buys the
 * growth plan in order, each step as soon as it is affordable. It never touches
 * a price. Stops when the plan is done or `maxMinutes` have passed.
 */
export function playThrough(park: TestPark, maxMinutes: number): Playthrough {
  const { sim } = park;
  extendAvenue(park, 2);
  buildStarterPark(park);

  const result: Playthrough = { minutesToFinish: null, rideMinutes: [], lowestMoney: read(park).money };
  let next = 0;
  const totalSteps = (maxMinutes * 60) / DECISION_INTERVAL_SECONDS;

  for (let tick = 1; tick <= totalSteps; tick++) {
    sim.advance(DECISION_INTERVAL_SECONDS);
    const minute = (tick * DECISION_INTERVAL_SECONDS) / 60;
    result.lowestMoney = Math.min(result.lowestMoney, read(park).money);

    // Buy as much of the plan as the cash allows this turn.
    while (next < GROWTH_PLAN.length) {
      const step = GROWTH_PLAN[next];
      if (read(park).money < stepCost(step) + SAFETY_CUSHION) break;

      if ('research' in step) {
        if (!sim.research.canStartResearch(step.research)) break; // another project is still running
        sim.economy.spendMoney(stepCost(step));
        sim.research.startResearch(step.research);
      } else {
        if (!sim.research.isUnlocked(step.build)) break; // its research has not finished yet
        build(park, step.build, step.at);
        if ((Object.values(RideType) as string[]).includes(step.build)) result.rideMinutes.push(minute);
      }
      next++;
    }

    if (next >= GROWTH_PLAN.length) {
      result.minutesToFinish = minute;
      break;
    }
  }
  return result;
}
