export interface GridPosition {
  x: number;
  z: number;
}

export interface WorldPosition {
  x: number;
  y: number;
  z: number;
}

export enum BuildingType {
  PATH = 'path',
  RIDE = 'ride',
  SHOP = 'shop',
  SERVICE = 'service',
  DECORATION = 'decoration',
  DELETE = 'delete'
}

export enum RideType {
  CAROUSEL = 'carousel',
  FERRIS_WHEEL = 'ferrisWheel',
  ROLLER_COASTER = 'rollerCoaster',
  HAUNTED_HOUSE = 'hauntedHouse',
  PIRATE_SHIP = 'pirateShip',
  KRAKEN_RIDE = 'krakenRide',
  INFERNAL_TOWER = 'infernalTower'
}

export const RIDE_SIZES: Record<RideType, { width: number; height: number }> = {
  [RideType.CAROUSEL]: { width: 2, height: 2 },
  [RideType.FERRIS_WHEEL]: { width: 3, height: 3 },
  [RideType.ROLLER_COASTER]: { width: 4, height: 4 },
  [RideType.HAUNTED_HOUSE]: { width: 3, height: 3 },
  [RideType.PIRATE_SHIP]: { width: 3, height: 3 },
  [RideType.KRAKEN_RIDE]: { width: 3, height: 3 },
  [RideType.INFERNAL_TOWER]: { width: 3, height: 3 }
};

export enum ShopType {
  FOOD_STALL = 'foodStall',
  DRINK_STAND = 'drinkStand',
  GIFT_SHOP = 'giftShop'
}

export enum ServiceType {
  RESTROOM = 'restroom'
}

export enum DecorationType {
  SPOOKY_TREE = 'spookyTree',
  JACK_O_LANTERN = 'jackOLantern',
  STONE = 'stone',
  PUMPKIN = 'pumpkin',
  SKELETON_DECORATION = 'skeletonDecoration',
  FRANKENSTEIN_DECORATION = 'frankensteinDecoration',
  LANTERN = 'lantern',
  TRASH_CUBE = 'trashCube'
}

export type PlaceableBuildingKind = RideType | ShopType | ServiceType | DecorationType;

export interface BuildingDisplay {
  name: string;
  icon: string;
  description: string;
}

export const BUILDING_DISPLAY: Record<PlaceableBuildingKind, BuildingDisplay> = {
  [RideType.CAROUSEL]: { name: 'Cursed Carousel', icon: '🎠', description: 'Spins visitors into gleeful dread' },
  [RideType.FERRIS_WHEEL]: { name: 'Eye of Doom', icon: '👁️', description: 'A towering view over the haunted grounds' },
  [RideType.ROLLER_COASTER]: { name: 'Terror Coaster', icon: '🎢', description: 'High thrill route through the underworld' },
  [RideType.HAUNTED_HOUSE]: { name: 'Haunted House', icon: '👻', description: 'A walk-through horror experience that leaves guests screaming' },
  [RideType.PIRATE_SHIP]: { name: 'Pirate', icon: '⛵', description: 'A swinging deck ride that mixes thrills with spooky pirate chaos' },
  [RideType.KRAKEN_RIDE]: { name: 'Kraken Ride', icon: '🐙', description: 'A massive sea-monster ride built for top-tier terror' },
  [RideType.INFERNAL_TOWER]: { name: 'Infernal Tower', icon: '🔥', description: 'A fiery drop tower for guests chasing pure panic' },
  [ShopType.FOOD_STALL]: { name: 'Graveyard Burger', icon: '🍲', description: 'A cursed burger stand that fights off hunger' },
  [ShopType.DRINK_STAND]: { name: 'Potion Drink', icon: '🧪', description: 'Toxic-looking drinks for thirsty guests' },
  [ShopType.GIFT_SHOP]: { name: 'Voodoo Shop', icon: '🔮', description: 'Souvenirs for guests who still have cash' },
  [ServiceType.RESTROOM]: { name: 'Haunted WC', icon: '🚻', description: 'Essential hygiene relief for brave souls' },
  [DecorationType.SPOOKY_TREE]: { name: 'Spooky Tree', icon: '🌲', description: 'Boosts appeal around nearby paths' },
  [DecorationType.JACK_O_LANTERN]: { name: 'Jack-o-Lantern', icon: '🎃', description: 'Cheap ambience with a tiny local charm bonus' },
  [DecorationType.STONE]: { name: 'Gravestone', icon: '🪦', description: 'A weathered gravestone that adds dark atmosphere' },
  [DecorationType.PUMPKIN]: { name: 'Pumpkin', icon: '🎃', description: 'A carved pumpkin that glows with spooky charm' },
  [DecorationType.SKELETON_DECORATION]: { name: 'Skeleton', icon: '💀', description: 'A creepy skeleton prop that boosts spooky appeal' },
  [DecorationType.FRANKENSTEIN_DECORATION]: { name: 'Frankenstein', icon: '🧠', description: 'A stitched-up horror prop that deepens the park mood' },
  [DecorationType.LANTERN]: { name: 'Lantern', icon: '🏮', description: 'A warm lantern that lights up dark paths and props' },
  [DecorationType.TRASH_CUBE]: { name: 'Trash Cube', icon: '🗑️', description: 'A spooky bin that helps keep the nearby area cleaner' }
};

export interface SelectedBuildingInfo {
  id: string;
  buildingType: BuildingType;
  subType: PlaceableBuildingKind;
  name: string;
  icon: string;
  position: GridPosition;
  currentPrice: number | null;
  buildCost: number;
  rotationY: number;
  quality: number;
  valueScore: number;
  maintenancePerMinute: number;
  effectSummary: string;
  /** Visual-only stat bars for the tooltip (each filled 0-10). */
  statBars?: Array<{ label: string; filled: number }>;
  capacity?: number;
  /** Current number of visitors actively riding (rides only). */
  activeRiders?: number;
  /** Guests waiting at the gate (rides only). */
  queueLength?: number;
  /** What the ride is doing right now (rides only). */
  ridePhase?: RidePhase;
  /** Seconds one ride cycle lasts (rides only). */
  rideDuration?: number;
}

export interface BuildingData {
  id: string;
  type: BuildingType;
  position: GridPosition;
  cost: number;
  quality: number;
  valueScore: number;
  unlockRequirement?: string;
}

/**
 * A ride runs in cycles: it waits (`idle`), loads the front of its queue
 * (`boarding`), runs (`running`), and occasionally stops for repairs (`broken`).
 */
export type RidePhase = 'idle' | 'boarding' | 'running' | 'broken';

export interface RideData extends BuildingData {
  rideType: RideType;
  capacity: number;
  price: number;
  duration: number;
  funFactor: number;
  intensity: number;
  reliability: number;
  /** Visitor ids waiting to board, front of the line first. */
  queue: string[];
  accessCell: GridPosition;
  /** Visitors on the current cycle (maintained by RideOperationsSystem). */
  ridersCount: number;
  phase: RidePhase;
  /** Seconds left in the current phase. */
  phaseTimer: number;
}

export interface ShopData extends BuildingData {
  shopType: ShopType;
  price: number;
  satisfactionEffects: Partial<Record<VisitorNeedType, number>>;
  accessCell: GridPosition;
  /** Guests that can be served at the same time. */
  capacity: number;
  /** Guests being served right now (maintained by VisitorSystem). */
  customersCount: number;
}

export interface ServiceData extends BuildingData {
  serviceType: ServiceType;
  price: number;
  satisfactionEffects: Partial<Record<VisitorNeedType, number>>;
  accessCell: GridPosition;
  /** Guests that can be served at the same time. */
  capacity: number;
  /** Guests being served right now (maintained by VisitorSystem). */
  customersCount: number;
}

export interface DecorationData extends BuildingData {
  decorationType: DecorationType;
  appealRadius: number;
  appealBonus: number;
  hygieneRadius?: number;
  hygieneBonus?: number;
}

export interface PathData extends BuildingData {
  connections: GridPosition[];
}

export type VisitorNeedType = 'fun' | 'hunger' | 'thirst' | 'hygiene';

/**
 * Personality archetype assigned at spawn.
 * Drives individual decay rates, scoring biases, and crowd tolerance.
 */
export type VisitorPersonality = 'thrill_seeker' | 'foodie' | 'relaxer';

export interface VisitorNeeds {
  fun: number;
  hunger: number;
  thirst: number;
  hygiene: number;
  money: number;
  happiness: number;
}

export type VisitorMoodKind = 'hunger' | 'thirst' | 'bored' | 'happy' | 'sad' | 'sick' | 'crowded' | 'price' | 'shopping' | 'excited' | 'broke' | 'waiting';

export interface VisitorThought {
  kind: VisitorMoodKind;
  emoji: string;
  message: string;
  duration: number;
}

export interface FeedMessage {
  id: string;
  emoji: string;
  faceImage?: string;
  text: string;
  timestamp: number;
  kind: VisitorMoodKind | 'park_event';
  personality?: VisitorPersonality;
  /** Set when multiple consecutive messages of the same kind are grouped. */
  count?: number;
}

export interface VisitorData {
  id: string;
  position: WorldPosition;
  targetPosition: WorldPosition | null;
  path: GridPosition[];
  needs: VisitorNeeds;
  currentActivity: string | null;
  activityTimer: number;
  lastThought: VisitorThought | null;

  /** Assigned at spawn; drives decay rates and scoring biases. */
  personality: VisitorPersonality;

  /**
   * Emotional history: [-1, +1].
   * Accumulates from positive/negative events; decays toward 0 over time.
   * Boosts price tolerance when positive, lowers leave threshold when negative.
   */
  moodMomentum: number;

  /**
   * Lasting happiness offset from events (overpaying, giving up on a queue, a
   * fair ride). Added on top of the needs-based score and fades toward 0.
   */
  happinessModifier: number;

  /** Total seconds spent inside the park. */
  timeInPark: number;

  /**
   * Randomised visit budget in seconds (see NATURAL_STAY_SECONDS).
   * After this, the visitor gradually raises their own leave threshold.
   */
  naturalLeaveDuration: number;

  /** How many times each ride has been used (by ride id). Drives variety bonus. */
  rideUseCounts: Record<string, number>;
}

export interface EconomyState {
  money: number;
  ticketPrice: number;
  totalVisitors: number;
  activeVisitors: number;
  parkRating: number;
  averageHappiness: number;
  /** Lifetime operating income (tickets and sales). */
  dailyIncome: number;
  /** Lifetime operating expenses (upkeep and repairs). */
  dailyExpenses: number;
  maintenancePerMinute: number;
  /** Entry price guests currently consider fair for this park. */
  fairTicketPrice: number;
  /** Operating income over the last 60 seconds of park time. */
  incomePerMinute: number;
  /** Operating expenses over the last 60 seconds of park time. */
  expensesPerMinute: number;
  /** `incomePerMinute - expensesPerMinute`: what the park earns per minute right now. */
  netProfit: number;
  isOpen: boolean;
}

export interface BuildingDefinition {
  type: BuildingType;
  subType?: PlaceableBuildingKind;
  name: string;
  description: string;
  cost: number;
  icon: string;
  unlockRequirement?: string;
}

export interface BuildingCatalogItem extends BuildingDefinition {
  quality: number;
  valueScore: number;
  /** Pre-computed visual stat bars shown in the BuildMenu selection card. */
  statBars?: Array<{ label: string; filled: number }>;
}

export interface ResearchNode {
  id: string;
  name: string;
  description: string;
  cost: number;
  duration: number;
  unlocks: PlaceableBuildingKind[];
  dependencies: string[];
  dependenciesAny?: string[];
}

export interface ResearchState {
  unlocked: PlaceableBuildingKind[];
  completed: string[];
  activeResearchId: string | null;
  remainingTime: number;
}

export type ChallengeType =
  | 'visitor_count'
  | 'active_visitors'
  | 'happiness_streak'
  | 'profit_streak'
  | 'build_count'
  | 'ride_count'
  | 'shop_count'
  | 'service_count'
  | 'decoration_count'
  | 'rating_threshold';

export type ChallengeTier = 1 | 2 | 3 | 4 | 5;

export interface ChallengeReward {
  money: number;
  rating: number;
}

export interface ChallengeDefinition {
  /** For streak challenges: guests that must be inside for the streak to count. */
  minVisitors?: number;
  id: string;
  title: string;
  description: string;
  type: ChallengeType;
  target: number;
  duration?: number;
  reward: ChallengeReward;
  tier: ChallengeTier;
}

export interface ChallengeState extends ChallengeDefinition {
  progress: number;
  completed: boolean;
  claimed: boolean;
}

export interface SavedEconomyData {
  money: number;
  ticketPrice: number;
  totalVisitors: number;
  activeVisitors: number;
  dailyIncome: number;
  dailyExpenses: number;
  netProfit: number;
  isOpen: boolean;
}

export interface SavedPathEntry {
  position: GridPosition;
}

export interface SavedRideEntry {
  position: GridPosition;
  subType: RideType;
  price: number;
  rotationY?: number;
}

export interface SavedShopEntry {
  position: GridPosition;
  subType: ShopType;
  price: number;
  rotationY?: number;
}

export interface SavedServiceEntry {
  position: GridPosition;
  subType: ServiceType;
  rotationY?: number;
}

export interface SavedDecorationEntry {
  position: GridPosition;
  subType: DecorationType;
  rotationY?: number;
}

export interface SavedBuildingsData {
  paths: SavedPathEntry[];
  rides: SavedRideEntry[];
  shops: SavedShopEntry[];
  services: SavedServiceEntry[];
  decorations: SavedDecorationEntry[];
}

export interface SaveGameData {
  version: 1;
  savedAt: string;
  economy: SavedEconomyData;
  research: ResearchState;
  challenges: ChallengeState[];
  buildings: SavedBuildingsData;
}

export interface SimulationSnapshot {
  totalVisitors: number;
  activeVisitors: number;
  averageHappiness: number;
  netProfit: number;
  parkRating: number;
  buildingCounts: Record<BuildingType, number>;
  serviceAndDecorationCount: number;
  rideCount: number;
  shopCount: number;
  serviceCount: number;
  decorationCount: number;
}



