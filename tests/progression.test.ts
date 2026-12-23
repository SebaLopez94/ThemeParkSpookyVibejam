import { describe, expect, it } from 'vitest';
import { INITIAL_UNLOCKED_BUILDINGS, getAllCatalogItems, getBuildingCatalogItem } from '../src/data/buildings';
import { INITIAL_CHALLENGES, RESEARCH_NODES } from '../src/data/progression';
import { RIDE_STATS } from '../src/data/rides';
import { MAX_VISITORS_MOBILE, PRESTIGE_MAX, STARTING_MONEY } from '../src/data/simulation';
import { getRecommendedPrice } from '../src/data/buildingEconomy';
import { ChallengeSystem } from '../src/systems/ChallengeSystem';
import { ResearchSystem } from '../src/systems/ResearchSystem';
import { BuildingType, ChallengeState, RideType, SimulationSnapshot } from '../src/types';

const RIDE_TYPES = Object.values(RideType);

function snapshot(overrides: Partial<SimulationSnapshot> = {}): SimulationSnapshot {
  return {
    totalVisitors: 0,
    activeVisitors: 0,
    averageHappiness: 50,
    netProfit: 0,
    parkRating: 0,
    buildingCounts: {
      [BuildingType.PATH]: 0,
      [BuildingType.RIDE]: 0,
      [BuildingType.SHOP]: 0,
      [BuildingType.SERVICE]: 0,
      [BuildingType.DECORATION]: 0,
      [BuildingType.DELETE]: 0,
    },
    serviceAndDecorationCount: 0,
    rideCount: 0,
    shopCount: 0,
    serviceCount: 0,
    decorationCount: 0,
    ...overrides,
  } as SimulationSnapshot;
}

describe('research tree', () => {
  it('lets every node be researched, respecting its prerequisites', () => {
    const research = new ResearchSystem();
    const pending = new Set(RESEARCH_NODES.map(node => node.id));
    while (pending.size > 0) {
      const next = [...pending].find(id => research.canStartResearch(id));
      expect(next, `stuck with ${[...pending].join(', ')} unreachable`).toBeDefined();
      research.startResearch(next!);
      research.update(10_000);
      pending.delete(next!);
    }
  });

  it('only depends on nodes that exist', () => {
    const ids = new Set(RESEARCH_NODES.map(node => node.id));
    for (const node of RESEARCH_NODES) {
      for (const dep of [...node.dependencies, ...(node.dependenciesAny ?? [])]) {
        expect(ids.has(dep), `${node.id} depends on unknown ${dep}`).toBe(true);
      }
    }
  });

  it('makes every building reachable: unlocked at the start or by exactly one node', () => {
    for (const item of getAllCatalogItems()) {
      const kind = item.subType;
      if (!kind) continue;
      const unlockingNodes = RESEARCH_NODES.filter(node => node.unlocks.includes(kind));
      const startsUnlocked = INITIAL_UNLOCKED_BUILDINGS.includes(kind);
      expect(unlockingNodes.length + (startsUnlocked ? 1 : 0), `${kind} must have exactly one way in`).toBe(1);
      if (!startsUnlocked) {
        expect(getBuildingCatalogItem(kind)?.unlockRequirement).toBe(unlockingNodes[0].id);
      }
    }
  });

  it('makes each researched ride better than the cheapest one already owned', () => {
    const starterFun = Math.max(RIDE_STATS[RideType.CAROUSEL].funFactor, RIDE_STATS[RideType.PIRATE_SHIP].funFactor);
    for (const node of RESEARCH_NODES) {
      for (const kind of node.unlocks) {
        if (!RIDE_TYPES.includes(kind as RideType)) continue;
        expect(RIDE_STATS[kind as RideType].funFactor, `${kind} is not worth researching`).toBeGreaterThan(starterFun);
      }
    }
  });

  it('prices rides so that a dearer ride is more fun and earns more per guest', () => {
    const byCost = [...RIDE_TYPES].sort((a, b) => getBuildingCatalogItem(a)!.cost - getBuildingCatalogItem(b)!.cost);
    for (let i = 1; i < byCost.length; i++) {
      const cheaper = getBuildingCatalogItem(byCost[i - 1])!;
      const dearer = getBuildingCatalogItem(byCost[i])!;
      expect(RIDE_STATS[byCost[i]].funFactor).toBeGreaterThan(RIDE_STATS[byCost[i - 1]].funFactor);
      expect(getRecommendedPrice(dearer.valueScore, dearer.quality))
        .toBeGreaterThanOrEqual(getRecommendedPrice(cheaper.valueScore, cheaper.quality));
    }
  });

  it('starts a new park able to afford a first ride, a shop and a restroom', () => {
    const starters = INITIAL_UNLOCKED_BUILDINGS.map(kind => getBuildingCatalogItem(kind)!);
    const cheapest = (type: BuildingType) => Math.min(...starters.filter(item => item.type === type).map(item => item.cost));
    const minimum = cheapest(BuildingType.RIDE) + cheapest(BuildingType.SHOP) + cheapest(BuildingType.SERVICE);
    expect(minimum).toBeLessThan(STARTING_MONEY / 2);
  });
});

describe('challenges', () => {
  it('have unique ids', () => {
    const ids = INITIAL_CHALLENGES.map(challenge => challenge.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('can all be reached under the phone visitor cap', () => {
    for (const challenge of INITIAL_CHALLENGES) {
      if (challenge.type === 'active_visitors') {
        expect(challenge.target, challenge.id).toBeLessThanOrEqual(MAX_VISITORS_MOBILE);
      }
      if (challenge.minVisitors !== undefined) {
        expect(challenge.minVisitors, challenge.id).toBeLessThan(MAX_VISITORS_MOBILE);
      }
    }
  });

  it('never complete in a park where nothing happens', () => {
    const challenges = new ChallengeSystem();
    for (let second = 0; second < 600; second++) {
      expect(challenges.update(1, snapshot())).toEqual([]);
    }
  });

  it('do not count a profit streak below the target rate', () => {
    const challenges = new ChallengeSystem();
    const target = INITIAL_CHALLENGES.find(challenge => challenge.id === 'challenge_profit_1')!;
    const completed: ChallengeState[] = [];
    for (let second = 0; second < 300; second++) {
      completed.push(...challenges.update(1, snapshot({ netProfit: target.target - 1 })));
    }
    expect(completed.map(challenge => challenge.id)).not.toContain(target.id);

    for (let second = 0; second < (target.duration ?? 0) + 1; second++) {
      completed.push(...challenges.update(1, snapshot({ netProfit: target.target })));
    }
    expect(completed.map(challenge => challenge.id)).toContain(target.id);
  });

  it('do not count a happiness streak without enough guests', () => {
    const challenges = new ChallengeSystem();
    const target = INITIAL_CHALLENGES.find(challenge => challenge.id === 'challenge_happiness_1')!;
    const completed: ChallengeState[] = [];
    for (let second = 0; second < 300; second++) {
      completed.push(...challenges.update(1, snapshot({ averageHappiness: 100, activeVisitors: target.minVisitors! - 1 })));
    }
    expect(completed.map(challenge => challenge.id)).not.toContain(target.id);

    for (let second = 0; second < (target.duration ?? 0) + 1; second++) {
      completed.push(...challenges.update(1, snapshot({ averageHappiness: 100, activeVisitors: target.minVisitors! })));
    }
    expect(completed.map(challenge => challenge.id)).toContain(target.id);
  });

  it('turn claimed reward stars into capped prestige', () => {
    const challenges = new ChallengeSystem();
    expect(challenges.getPrestige()).toBe(0);
    challenges.update(1, snapshot({ rideCount: 1 }));
    expect(challenges.getPrestige()).toBe(0); // completed, not yet claimed
    challenges.claimReward('challenge_first_ride');
    expect(challenges.getPrestige()).toBeGreaterThan(0);

    const everything = new ChallengeSystem();
    everything.restoreSaveData(everything.getState().map(challenge => ({ ...challenge, completed: true, claimed: true })));
    expect(everything.getPrestige()).toBeLessThanOrEqual(PRESTIGE_MAX);
    expect(everything.getPrestige()).toBeGreaterThan(PRESTIGE_MAX * 0.8);
  });

  it('keep saved progress by id and add challenges a save does not know', () => {
    const challenges = new ChallengeSystem();
    const saved = challenges.getState()
      .filter(challenge => challenge.id !== 'challenge_profit_1')
      .map(challenge => challenge.id === 'challenge_first_ride'
        ? { ...challenge, progress: 1, completed: true, claimed: true, target: 999, description: 'stale text from an old save' }
        : challenge);

    challenges.restoreSaveData(saved);
    const restored = challenges.getState();

    expect(restored).toHaveLength(INITIAL_CHALLENGES.length);
    const firstRide = restored.find(challenge => challenge.id === 'challenge_first_ride')!;
    expect(firstRide.claimed).toBe(true);
    expect(firstRide.target).toBe(1);
    expect(restored.find(challenge => challenge.id === 'challenge_profit_1')?.completed).toBe(false);
  });
});
