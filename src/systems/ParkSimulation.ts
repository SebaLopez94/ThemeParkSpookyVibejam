import * as THREE from 'three';
import { BuildingSystem } from './BuildingSystem';
import { ChallengeSystem } from './ChallengeSystem';
import { EconomySystem } from './EconomySystem';
import { PathfindingSystem } from './PathfindingSystem';
import { ResearchSystem } from './ResearchSystem';
import { VisitorSystem } from './VisitorSystem';
import { MAINTENANCE_CHARGE_INTERVAL_SECONDS } from '../data/buildingEconomy';
import { SAVE_VERSION } from '../save/SaveValidator';
import { ENTRANCE_AVENUE, ENTRANCE_GATE, MAX_SIMULATION_STEP_SECONDS } from '../data/simulation';
import { getAttractionPull, getFairTicketPrice } from './ParkDemand';
import {
  BuildingType,
  ChallengeState,
  FeedMessage,
  GridPosition,
  PlaceableBuildingKind,
  RideData,
  SavedBuildingsData,
  SaveGameData,
} from '../types';

/** What the simulation reports to whoever presents it (the game, or a test). */
export interface ParkSimulationHooks {
  onFeedMessage?(message: FeedMessage): void;
  onResearchComplete?(unlocked: PlaceableBuildingKind[]): void;
  /** A challenge's goal was met. Its reward is granted by `claimChallenge`. */
  onChallengeCompleted?(challenge: ChallengeState): void;
  onRideBreakdown?(ride: RideData, repairCost: number): void;
}

const RATING_UPDATE_INTERVAL_SECONDS = 1;
/** Rating ticks kept for the "happiness is plummeting" warning (~10 s). */
const HAPPINESS_HISTORY_SIZE = 10;
const HAPPINESS_CRASH_DELTA = 12;
const HAPPINESS_CRASH_COOLDOWN_SECONDS = 60;

function feedId(): string {
  return Math.random().toString(36).substring(2, 9);
}

/**
 * The park as a simulation: buildings, guests, money, research and challenges,
 * and the one place that advances them through time.
 *
 * It knows nothing about cameras, input, audio or the DOM. `Game` renders it and
 * feeds it player actions; tests drive it directly to check the balance.
 * All of it runs on park time: `advance()` is the only clock.
 */
export class ParkSimulation {
  public readonly pathfinding: PathfindingSystem;
  public readonly buildings: BuildingSystem;
  public readonly economy: EconomySystem;
  public readonly visitors: VisitorSystem;
  public readonly research: ResearchSystem;
  public readonly challenges: ChallengeSystem;

  private ratingTimer = 0;
  private maintenanceTimer = 0;
  private readonly happinessHistory: number[] = [];
  private happinessCrashCooldown = 0;

  /** Reused every step — avoids allocating a new object literal per update. */
  private readonly entities = {
    rides: [] as ReturnType<BuildingSystem['getRides']>,
    shops: [] as ReturnType<BuildingSystem['getShops']>,
    services: [] as ReturnType<BuildingSystem['getServices']>,
    decorations: [] as ReturnType<BuildingSystem['getDecorations']>,
    getLocalDecorationBonus: (pos: GridPosition): number => this.buildings.getLocalDecorationBonus(pos),
    getLocalHygieneBonus: (pos: GridPosition): number => this.buildings.getLocalHygieneBonus(pos),
    isOpen: false,
    ticketPrice: 0,
    parkRating: 0,
  };

  constructor(scene: THREE.Scene, private readonly hooks: ParkSimulationHooks = {}) {
    this.pathfinding = new PathfindingSystem();
    this.buildings = new BuildingSystem(scene, this.pathfinding);
    this.economy = new EconomySystem();
    this.visitors = new VisitorSystem(scene, this.pathfinding);
    this.research = new ResearchSystem();
    this.challenges = new ChallengeSystem();

    this.visitors.onVisitorSpawn = () => this.economy.addVisitor();
    this.visitors.onVisitorRestoreSpawn = () => this.economy.addRestoredVisitor();
    this.visitors.onVisitorLeave = () => this.economy.removeVisitor();
    this.visitors.onVisitorSpend = amount => this.economy.addIncome(amount);
    this.visitors.onVisitorThought = thought => this.hooks.onFeedMessage?.(thought);
    this.visitors.onParkWideEvent = event => this.hooks.onFeedMessage?.(event);
    this.visitors.onRideBreakdown = (ride, repairCost) => {
      this.economy.chargeExpense(repairCost);
      this.hooks.onRideBreakdown?.(ride, repairCost);
    };
    this.visitors.setEntrancePosition({ ...ENTRANCE_GATE });
  }

  /**
   * Paves every free cell of the entrance avenue. A new park starts with it;
   * a loaded one gets it back only if its gate was left without a path.
   */
  public layEntranceAvenue(): void {
    const { minX, maxX, minZ, maxZ } = ENTRANCE_AVENUE;
    for (let z = minZ; z <= maxZ; z++) {
      for (let x = minX; x <= maxX; x++) {
        // placePath refuses an occupied cell, so buildings on the avenue stay.
        this.buildings.placePath({ x, z });
      }
    }
  }

  /** Whether `position` is the gate cell, the one path a park cannot lose. */
  public isGate(position: GridPosition): boolean {
    return position.x === ENTRANCE_GATE.x && position.z === ENTRANCE_GATE.z;
  }

  /**
   * Advances the park by `seconds` of park time, in steps no longer than
   * MAX_SIMULATION_STEP_SECONDS. Fast-forward passes more seconds per frame and
   * so runs more steps, never a longer one, which keeps movement and timers
   * stable at every speed.
   */
  public advance(seconds: number): void {
    let remaining = seconds;
    while (remaining > 1e-6) {
      const step = Math.min(remaining, MAX_SIMULATION_STEP_SECONDS);
      this.step(step);
      remaining -= step;
    }
  }

  private step(deltaTime: number): void {
    const entities = this.entities;
    entities.rides = this.buildings.getRides();
    entities.shops = this.buildings.getShops();
    entities.services = this.buildings.getServices();
    entities.decorations = this.buildings.getDecorations();
    entities.isOpen = this.economy.isOpen;
    entities.ticketPrice = this.economy.ticketPrice;
    entities.parkRating = this.economy.parkRating;

    // One batch per step: every mutation below collapses into a single notification.
    this.economy.beginBatch();
    this.economy.tick(deltaTime);
    this.buildings.update(deltaTime);
    this.visitors.update(deltaTime, entities);

    const unlocked = this.research.update(deltaTime);
    if (unlocked.length > 0) this.hooks.onResearchComplete?.(unlocked);

    this.chargeMaintenance(deltaTime);
    this.updateRatingAndChallenges(deltaTime);
    this.economy.endBatch();
  }

  private chargeMaintenance(deltaTime: number): void {
    const charge = this.buildings.getMaintenanceChargePerInterval();
    this.economy.setMaintenancePerMinute(charge * (60 / MAINTENANCE_CHARGE_INTERVAL_SECONDS));

    this.maintenanceTimer += deltaTime;
    if (this.maintenanceTimer < MAINTENANCE_CHARGE_INTERVAL_SECONDS) return;
    this.maintenanceTimer -= MAINTENANCE_CHARGE_INTERVAL_SECONDS;
    this.economy.chargeExpense(charge);
  }

  private updateRatingAndChallenges(deltaTime: number): void {
    this.ratingTimer += deltaTime;
    this.happinessCrashCooldown -= deltaTime;
    if (this.ratingTimer < RATING_UPDATE_INTERVAL_SECONDS) return;
    this.ratingTimer -= RATING_UPDATE_INTERVAL_SECONDS;

    const averageHappiness = this.visitors.getAverageHappiness();
    this.detectHappinessCrash(averageHappiness);
    this.refreshRating(averageHappiness);

    const pull = getAttractionPull(this.entities.rides, this.entities.shops.length, this.entities.services.length);
    this.economy.setFairTicketPrice(getFairTicketPrice(this.economy.parkRating, pull));

    const counts = this.buildings.getBuildingCounts();
    const economy = this.economy.getState();
    const completed = this.challenges.update(RATING_UPDATE_INTERVAL_SECONDS, {
      totalVisitors: economy.totalVisitors,
      activeVisitors: economy.activeVisitors,
      averageHappiness,
      netProfit: economy.netProfit,
      parkRating: economy.parkRating,
      buildingCounts: counts,
      serviceAndDecorationCount: counts[BuildingType.SERVICE] + counts[BuildingType.DECORATION],
      rideCount: counts[BuildingType.RIDE],
      shopCount: counts[BuildingType.SHOP],
      serviceCount: counts[BuildingType.SERVICE],
      decorationCount: counts[BuildingType.DECORATION]
    });
    for (let i = 0; i < completed.length; i++) this.hooks.onChallengeCompleted?.(completed[i]);
  }

  private refreshRating(averageHappiness: number): void {
    this.economy.updateParkRating(
      averageHappiness,
      this.buildings.getVarietyScore(),
      this.buildings.getSceneryScore(),
      this.visitors.getVisitorCount(),
      this.challenges.getPrestige()
    );
  }

  private detectHappinessCrash(averageHappiness: number): void {
    this.happinessHistory.push(averageHappiness);
    if (this.happinessHistory.length > HAPPINESS_HISTORY_SIZE) this.happinessHistory.shift();
    if (this.happinessHistory.length < HAPPINESS_HISTORY_SIZE || this.happinessCrashCooldown > 0) return;
    if (this.happinessHistory[0] - averageHappiness < HAPPINESS_CRASH_DELTA) return;

    this.happinessCrashCooldown = HAPPINESS_CRASH_COOLDOWN_SECONDS;
    this.hooks.onFeedMessage?.({
      id: feedId(),
      emoji: '⚠️',
      text: 'Guest happiness is plummeting!',
      timestamp: Date.now(),
      kind: 'park_event',
    });
  }

  /**
   * Grants a completed challenge's reward: the money now, and its stars as
   * permanent rating prestige. Returns null if it was not claimable.
   */
  public claimChallenge(id: string): ChallengeState | null {
    const claimed = this.challenges.claimReward(id);
    if (!claimed) return null;
    if (claimed.reward.money > 0) this.economy.addFunds(claimed.reward.money);
    if (claimed.reward.rating > 0) this.refreshRating(this.visitors.getAverageHappiness());
    return claimed;
  }

  public exportSaveData(): SaveGameData {
    return {
      version: SAVE_VERSION,
      savedAt: new Date().toISOString(),
      economy: this.economy.exportSaveData(),
      research: this.research.getState(),
      challenges: this.challenges.getState(),
      buildings: this.buildings.exportSaveData()
    };
  }

  /**
   * Replaces the whole park with a saved one. `save` must come from
   * validateSaveData: nothing is re-checked here, and a save that cannot be
   * placed leaves the park half built.
   */
  public restoreSaveData(save: SaveGameData): void {
    this.resetTimers();
    this.visitors.clear();
    this.buildings.clear();
    this.research.reset();
    this.challenges.reset();
    this.economy.reset();

    this.restoreBuildings(save.buildings);
    // A save whose gate has no path would never see a guest again.
    if (!this.pathfinding.hasPath(ENTRANCE_GATE)) this.layEntranceAvenue();
    this.research.restoreSaveData(save.research);
    this.challenges.restoreSaveData(save.challenges);
    this.economy.restoreSaveData(save.economy);
    this.visitors.scheduleRestoreVisitors(save.economy.activeVisitors);

    const maintenance = this.buildings.getMaintenanceChargePerInterval();
    this.economy.setMaintenancePerMinute(maintenance * (60 / MAINTENANCE_CHARGE_INTERVAL_SECONDS));
    this.economy.notify();
  }

  private restoreBuildings(buildings: SavedBuildingsData): void {
    buildings.paths.forEach(entry => {
      const placed = this.buildings.placePath(entry.position);
      if (!placed) throw new Error(`Failed to restore path at ${entry.position.x},${entry.position.z}.`);
    });

    buildings.rides.forEach(entry => {
      const placed = this.buildings.placeRide(entry.position, entry.subType);
      if (!placed) throw new Error(`Failed to restore ride at ${entry.position.x},${entry.position.z}.`);
      placed.mesh.rotation.y = entry.rotationY ?? 0;
      this.buildings.updateBuildingPrice(entry.position, entry.price);
    });

    buildings.shops.forEach(entry => {
      const placed = this.buildings.placeShop(entry.position, entry.subType);
      if (!placed) throw new Error(`Failed to restore shop at ${entry.position.x},${entry.position.z}.`);
      placed.mesh.rotation.y = entry.rotationY ?? 0;
      this.buildings.refreshStaticBuildingVisual(placed);
      this.buildings.updateBuildingPrice(entry.position, entry.price);
    });

    buildings.services.forEach(entry => {
      const placed = this.buildings.placeService(entry.position, entry.subType);
      if (!placed) throw new Error(`Failed to restore service at ${entry.position.x},${entry.position.z}.`);
      placed.mesh.rotation.y = entry.rotationY ?? 0;
      this.buildings.refreshStaticBuildingVisual(placed);
    });

    buildings.decorations.forEach(entry => {
      const placed = this.buildings.placeDecoration(entry.position, entry.subType);
      if (!placed) throw new Error(`Failed to restore decoration at ${entry.position.x},${entry.position.z}.`);
      placed.mesh.rotation.y = entry.rotationY ?? 0;
      this.buildings.refreshDecorationVisual(placed);
    });
  }

  /** Clears the timers that belong to a park, e.g. before loading a save. */
  private resetTimers(): void {
    this.ratingTimer = 0;
    this.maintenanceTimer = 0;
    this.happinessHistory.length = 0;
    this.happinessCrashCooldown = 0;
  }

  public dispose(): void {
    this.buildings.clear();
    this.visitors.dispose();
  }
}
