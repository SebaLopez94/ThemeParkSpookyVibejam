import { isInCatalog } from '../data/buildings';
import { INITIAL_CHALLENGES, RESEARCH_NODES } from '../data/progression';
import {
  ChallengeState,
  DecorationType,
  GridPosition,
  PlaceableBuildingKind,
  ResearchState,
  RIDE_SIZES,
  RideType,
  SavedBuildingsData,
  SavedDecorationEntry,
  SavedEconomyData,
  SavedPathEntry,
  SavedRideEntry,
  SavedServiceEntry,
  SavedShopEntry,
  SaveGameData,
  ServiceType,
  ShopType
} from '../types';
import { GridHelper } from '../utils/GridHelper';

/** Format version written to and accepted from save files. */
export const SAVE_VERSION = 1;

/**
 * Checks a parsed save file and returns a clean copy of it, or throws an Error
 * whose message can be shown to the player. Nothing is trusted: every number,
 * id, position and overlap is verified before the game touches its own state.
 */
export function validateSaveData(raw: unknown): SaveGameData {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Save file is invalid.');
  }

  const save = raw as Partial<SaveGameData>;
  if (save.version !== SAVE_VERSION) {
    throw new Error('Unsupported save version.');
  }
  if (typeof save.savedAt !== 'string' || !save.savedAt) {
    throw new Error('Save file is missing a valid timestamp.');
  }
  if (!save.economy || !save.research || !save.challenges || !save.buildings) {
    throw new Error('Save file is incomplete.');
  }

  const economy = validateEconomySave(save.economy);
  const research = validateResearchSave(save.research);
  const challenges = validateChallengesSave(save.challenges);
  const buildings = validateBuildingsSave(save.buildings);

  return {
    version: SAVE_VERSION,
    savedAt: save.savedAt,
    economy,
    research,
    challenges,
    buildings
  };
}

function validateEconomySave(raw: unknown): SavedEconomyData {
  const value = raw as Partial<SavedEconomyData>;
  const requiredNumbers: Array<keyof SavedEconomyData> = [
    'money',
    'ticketPrice',
    'totalVisitors',
    'activeVisitors',
    'dailyIncome',
    'dailyExpenses',
    'netProfit'
  ];

  requiredNumbers.forEach(key => {
    if (typeof value[key] !== 'number' || !Number.isFinite(value[key] as number)) {
      throw new Error('Save economy data is invalid.');
    }
  });
  if (typeof value.isOpen !== 'boolean') {
    throw new Error('Save economy data is invalid.');
  }

  return {
    money: value.money!,
    ticketPrice: value.ticketPrice!,
    totalVisitors: value.totalVisitors!,
    activeVisitors: value.activeVisitors!,
    dailyIncome: value.dailyIncome!,
    dailyExpenses: value.dailyExpenses!,
    netProfit: value.netProfit!,
    isOpen: value.isOpen!
  };
}

function validateResearchSave(raw: unknown): ResearchState {
  const value = raw as Partial<ResearchState>;
  if (!Array.isArray(value.unlocked) || !Array.isArray(value.completed)) {
    throw new Error('Save research data is invalid.');
  }
  if (!(typeof value.activeResearchId === 'string' || value.activeResearchId === null)) {
    throw new Error('Save research data is invalid.');
  }
  if (typeof value.remainingTime !== 'number' || !Number.isFinite(value.remainingTime)) {
    throw new Error('Save research data is invalid.');
  }

  const knownKinds = new Set<PlaceableBuildingKind>([
    ...Object.values(RideType),
    ...Object.values(ShopType),
    ...Object.values(ServiceType),
    ...Object.values(DecorationType)
  ]);
  const knownResearchIds = new Set(RESEARCH_NODES.map(node => node.id));

  // Buildings and research projects come and go between versions. A save that
  // names one this version no longer has keeps everything else it earned.
  const unlocked = value.unlocked.filter(
    (kind): kind is PlaceableBuildingKind => knownKinds.has(kind) && isInCatalog(kind)
  );
  const completed = value.completed.filter(id => typeof id === 'string' && knownResearchIds.has(id));
  const activeResearchId = value.activeResearchId !== null && knownResearchIds.has(value.activeResearchId)
    ? value.activeResearchId
    : null;

  return {
    unlocked,
    completed,
    activeResearchId,
    remainingTime: activeResearchId ? Math.max(0, value.remainingTime) : 0
  };
}

function validateChallengesSave(raw: unknown): ChallengeState[] {
  if (!Array.isArray(raw)) {
    throw new Error('Save challenge data is invalid.');
  }

  const templateById = new Map(INITIAL_CHALLENGES.map(challenge => [challenge.id, challenge]));
  const restored: ChallengeState[] = [];
  for (const entry of raw) {
    const challenge = entry as Partial<ChallengeState>;
    const template = challenge?.id ? templateById.get(challenge.id) : undefined;
    // A challenge this version no longer has is dropped; the rest of the save still loads.
    if (!template) continue;
    if (
      typeof challenge.progress !== 'number' ||
      !Number.isFinite(challenge.progress) ||
      typeof challenge.completed !== 'boolean' ||
      typeof challenge.claimed !== 'boolean'
    ) {
      throw new Error('Save challenge data is invalid.');
    }

    restored.push({
      ...template,
      reward: { ...template.reward },
      progress: challenge.progress,
      completed: challenge.completed,
      claimed: challenge.claimed
    });
  }
  return restored;
}

function validateBuildingsSave(raw: unknown): SavedBuildingsData {
  const value = raw as Partial<SavedBuildingsData>;
  if (
    !Array.isArray(value.paths) ||
    !Array.isArray(value.rides) ||
    !Array.isArray(value.shops) ||
    !Array.isArray(value.services) ||
    !Array.isArray(value.decorations)
  ) {
    throw new Error('Save buildings data is invalid.');
  }

  const pathSet = new Set<number>();
  const occupied = new Set<number>();

  const paths = value.paths.map(entry => validatePathEntry(entry, pathSet));
  const rides = value.rides.map(entry => validateRideEntry(entry, occupied, pathSet));
  const shops = value.shops.map(entry => validateShopEntry(entry, occupied, pathSet));
  const services = value.services.map(entry => validateServiceEntry(entry, occupied, pathSet));
  // A retired decoration is scenery the park can live without: it is left out
  // and the rest of the save loads. A retired ride or shop is rejected above,
  // because dropping one would silently change the park's income.
  const decorations = value.decorations
    .filter(entry => !isRetiredDecoration(entry))
    .map(entry => validateDecorationEntry(entry, occupied, pathSet));

  return { paths, rides, shops, services, decorations };
}

function validatePosition(raw: unknown, label: string): GridPosition {
  const position = raw as Partial<GridPosition>;
  if (
    typeof position?.x !== 'number' ||
    typeof position?.z !== 'number' ||
    !Number.isInteger(position.x) ||
    !Number.isInteger(position.z)
  ) {
    throw new Error(`${label} has an invalid position.`);
  }
  const validated = { x: position.x, z: position.z };
  if (!GridHelper.isValidGridPosition(validated)) {
    throw new Error(`${label} is outside the map.`);
  }
  return validated;
}

function validatePathEntry(raw: unknown, pathSet: Set<number>): SavedPathEntry {
  const entry = raw as Partial<SavedPathEntry>;
  const position = validatePosition(entry.position, 'Path');
  const key = GridHelper.getGridKey(position);
  if (pathSet.has(key)) throw new Error('Save contains duplicate paths.');
  pathSet.add(key);
  return { position };
}

function validateRotation(raw: unknown, label: string): number {
  if (raw === undefined) return 0;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    throw new Error(`${label} has an invalid rotation.`);
  }
  const quarterTurn = Math.PI / 2;
  return Math.round(raw / quarterTurn) * quarterTurn;
}

function validateRideEntry(raw: unknown, occupied: Set<number>, pathSet: Set<number>): SavedRideEntry {
  const entry = raw as Partial<SavedRideEntry>;
  if (!Object.values(RideType).includes(entry.subType as RideType) || !isInCatalog(entry.subType as RideType)) {
    throw new Error('Save contains an unknown ride.');
  }
  if (typeof entry.price !== 'number' || !Number.isFinite(entry.price)) {
    throw new Error('Save ride price is invalid.');
  }
  const position = validatePosition(entry.position, 'Ride');
  const cells: GridPosition[] = [];
  const size = RIDE_SIZES[entry.subType as RideType];
  for (let dx = 0; dx < size.width; dx++) {
    for (let dz = 0; dz < size.height; dz++) {
      const cell = { x: position.x + dx, z: position.z + dz };
      if (!GridHelper.isValidGridPosition(cell)) {
        throw new Error('Save contains a ride outside the map.');
      }
      const key = GridHelper.getGridKey(cell);
      if (occupied.has(key) || pathSet.has(key)) {
        throw new Error('Save contains overlapping buildings.');
      }
      occupied.add(key);
      cells.push(cell);
    }
  }
  const hasPathAccess = cells.some(cell =>
    GridHelper.getAdjacentPositions(cell).some(neighbor => pathSet.has(GridHelper.getGridKey(neighbor)))
  );
  if (!hasPathAccess) throw new Error('Save contains a ride without path access.');

  return {
    position,
    subType: entry.subType as RideType,
    price: Math.round(entry.price),
    rotationY: validateRotation(entry.rotationY, 'Ride')
  };
}

function validateShopEntry(raw: unknown, occupied: Set<number>, pathSet: Set<number>): SavedShopEntry {
  const entry = raw as Partial<SavedShopEntry>;
  if (!Object.values(ShopType).includes(entry.subType as ShopType) || !isInCatalog(entry.subType as ShopType)) {
    throw new Error('Save contains an unknown shop.');
  }
  if (typeof entry.price !== 'number' || !Number.isFinite(entry.price)) {
    throw new Error('Save shop price is invalid.');
  }
  const position = validateSingleCellBuilding(entry.position, occupied, pathSet, 'Shop');
  assertPathAdjacent(position, pathSet, 'Shop');
  return {
    position,
    subType: entry.subType as ShopType,
    price: Math.round(entry.price),
    rotationY: validateRotation(entry.rotationY, 'Shop')
  };
}

function validateServiceEntry(raw: unknown, occupied: Set<number>, pathSet: Set<number>): SavedServiceEntry {
  const entry = raw as Partial<SavedServiceEntry>;
  if (!Object.values(ServiceType).includes(entry.subType as ServiceType) || !isInCatalog(entry.subType as ServiceType)) {
    throw new Error('Save contains an unknown service.');
  }
  const position = validateSingleCellBuilding(entry.position, occupied, pathSet, 'Service');
  assertPathAdjacent(position, pathSet, 'Service');
  return {
    position,
    subType: entry.subType as ServiceType,
    rotationY: validateRotation(entry.rotationY, 'Service')
  };
}

function isRetiredDecoration(raw: unknown): boolean {
  const subType = (raw as Partial<SavedDecorationEntry> | null)?.subType;
  return Object.values(DecorationType).includes(subType as DecorationType) && !isInCatalog(subType as DecorationType);
}

function validateDecorationEntry(raw: unknown, occupied: Set<number>, pathSet: Set<number>): SavedDecorationEntry {
  const entry = raw as Partial<SavedDecorationEntry>;
  if (!Object.values(DecorationType).includes(entry.subType as DecorationType)) {
    throw new Error('Save contains an unknown decoration.');
  }
  const position = validateSingleCellBuilding(entry.position, occupied, pathSet, 'Decoration');
  return {
    position,
    subType: entry.subType as DecorationType,
    rotationY: validateRotation(entry.rotationY, 'Decoration')
  };
}

function validateSingleCellBuilding(raw: unknown, occupied: Set<number>, pathSet: Set<number>, label: string): GridPosition {
  const position = validatePosition(raw, label);
  const key = GridHelper.getGridKey(position);
  if (occupied.has(key) || pathSet.has(key)) {
    throw new Error('Save contains overlapping buildings.');
  }
  occupied.add(key);
  return position;
}

function assertPathAdjacent(position: GridPosition, pathSet: Set<number>, label: string): void {
  const hasAdjacentPath = GridHelper
    .getAdjacentPositions(position)
    .some(neighbor => pathSet.has(GridHelper.getGridKey(neighbor)));
  if (!hasAdjacentPath) {
    throw new Error(`Save contains a ${label.toLowerCase()} without path access.`);
  }
}
