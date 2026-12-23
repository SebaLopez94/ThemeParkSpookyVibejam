import { describe, expect, it } from 'vitest';
import { INITIAL_UNLOCKED_BUILDINGS, isInCatalog } from '../src/data/buildings';
import { INITIAL_CHALLENGES, RESEARCH_NODES } from '../src/data/progression';
import { SAVE_VERSION, validateSaveData } from '../src/save/SaveValidator';
import { ChallengeSystem } from '../src/systems/ChallengeSystem';
import { ResearchSystem } from '../src/systems/ResearchSystem';
import { BuildingType, RideType, SaveGameData, ShopType } from '../src/types';
import sampleSave from '../docs/perfect-park-save.json';
import { createPark, minutes, read, seedRandom } from './helpers/park';

/** A real save written by an earlier version of the game, kept as a sample in docs/. */
function loadSampleSave(): unknown {
  return structuredClone(sampleSave);
}

function minimalSave(): SaveGameData {
  return {
    version: SAVE_VERSION,
    savedAt: '2026-01-01T00:00:00.000Z',
    economy: {
      money: 1200, ticketPrice: 6, totalVisitors: 40, activeVisitors: 12,
      dailyIncome: 900, dailyExpenses: 300, netProfit: 600, isOpen: true,
    },
    research: { unlocked: [...INITIAL_UNLOCKED_BUILDINGS], completed: [], activeResearchId: null, remainingTime: 0 },
    challenges: [],
    buildings: {
      paths: [{ position: { x: 12, z: 24 } }, { position: { x: 12, z: 23 } }],
      rides: [{ position: { x: 13, z: 22 }, subType: RideType.CAROUSEL, price: 6, rotationY: 0 }],
      shops: [{ position: { x: 11, z: 23 }, subType: ShopType.FOOD_STALL, price: 8, rotationY: 0 }],
      services: [],
      decorations: [],
    },
  };
}

describe('save files', () => {
  it('accepts a well-formed save and returns it clean', () => {
    const save = validateSaveData(minimalSave());
    expect(save.buildings.rides).toHaveLength(1);
    expect(save.economy.money).toBe(1200);
  });

  it('still loads a save written by an older version', () => {
    const save = validateSaveData(loadSampleSave());

    expect(save.buildings.rides.length).toBeGreaterThan(0);
    // Ids this version no longer knows are dropped, not fatal.
    const researchIds = new Set(RESEARCH_NODES.map(node => node.id));
    const challengeIds = new Set(INITIAL_CHALLENGES.map(challenge => challenge.id));
    expect(save.research.completed.every(id => researchIds.has(id))).toBe(true);
    expect(save.challenges.every(challenge => challengeIds.has(challenge.id))).toBe(true);
  });

  it('restores an old save into a park that then runs', () => {
    seedRandom(7);
    const save = validateSaveData(loadSampleSave());
    const park = createPark();

    park.sim.restoreSaveData(save);

    const counts = park.sim.buildings.getBuildingCounts();
    expect(counts[BuildingType.RIDE]).toBe(save.buildings.rides.length);
    expect(counts[BuildingType.SHOP]).toBe(save.buildings.shops.length);
    expect(counts[BuildingType.DECORATION]).toBe(save.buildings.decorations.length);
    expect(park.sim.economy.getState().money).toBe(save.economy.money);
    // Everything the save had claimed stays claimed: loading pays no reward twice.
    expect(park.completed).toEqual([]);

    park.sim.advance(minutes(3));
    expect(read(park).visitors).toBeGreaterThan(10);
    expect(park.completed).toEqual([]);
  });

  it('leaves out a decoration this version retired instead of failing', () => {
    const raw = loadSampleSave() as SaveGameData;
    const retired = raw.buildings.decorations.filter(entry => !isInCatalog(entry.subType));
    expect(retired.length).toBeGreaterThan(0);

    const save = validateSaveData(raw);
    expect(save.buildings.decorations).toHaveLength(raw.buildings.decorations.length - retired.length);
    expect(save.research.unlocked.every(isInCatalog)).toBe(true);
  });

  it('gives an old save the current challenge list without losing its progress', () => {
    const save = validateSaveData(loadSampleSave());
    const challenges = new ChallengeSystem();
    challenges.restoreSaveData(save.challenges);

    const restored = challenges.getState();
    expect(restored.map(challenge => challenge.id)).toEqual(INITIAL_CHALLENGES.map(challenge => challenge.id));
    for (const saved of save.challenges) {
      expect(restored.find(challenge => challenge.id === saved.id)?.claimed).toBe(saved.claimed);
    }
  });

  it('never asks an old save to research what it already owns', () => {
    const save = validateSaveData(loadSampleSave());
    const research = new ResearchSystem();
    research.restoreSaveData(save.research);
    const state = research.getState();

    for (const kind of INITIAL_UNLOCKED_BUILDINGS) expect(state.unlocked).toContain(kind);
    for (const node of RESEARCH_NODES) {
      const ownsEverything = node.unlocks.every(kind => state.unlocked.includes(kind));
      if (ownsEverything) expect(state.completed, node.id).toContain(node.id);
      if (state.completed.includes(node.id)) expect(research.canStartResearch(node.id)).toBe(false);
    }
    expect(research.isUnlocked(RideType.ROLLER_COASTER)).toBe(true);
  });

  it.each([
    ['a different version', (save: SaveGameData) => { (save as { version: number }).version = SAVE_VERSION + 1; }],
    ['a missing section', (save: SaveGameData) => { delete (save as Partial<SaveGameData>).economy; }],
    ['money that is not a number', (save: SaveGameData) => { (save.economy as { money: unknown }).money = 'lots'; }],
    ['an unknown ride', (save: SaveGameData) => { (save.buildings.rides[0] as { subType: string }).subType = 'teleporter'; }],
    ['a building outside the map', (save: SaveGameData) => { save.buildings.shops[0].position = { x: 400, z: 2 }; }],
    ['a building on top of a path', (save: SaveGameData) => { save.buildings.shops[0].position = { x: 12, z: 24 }; }],
    ['two buildings on one cell', (save: SaveGameData) => { save.buildings.shops[0].position = { x: 13, z: 22 }; }],
    ['a shop with no path next to it', (save: SaveGameData) => { save.buildings.shops[0].position = { x: 2, z: 2 }; }],
    ['a duplicate path', (save: SaveGameData) => { save.buildings.paths.push({ position: { x: 12, z: 24 } }); }],
  ])('rejects %s', (_label, corrupt) => {
    const save = minimalSave();
    corrupt(save);
    expect(() => validateSaveData(save)).toThrow();
  });

  it('rejects things that are not saves at all', () => {
    expect(() => validateSaveData(null)).toThrow();
    expect(() => validateSaveData('save')).toThrow();
    expect(() => validateSaveData([])).toThrow();
  });
});
