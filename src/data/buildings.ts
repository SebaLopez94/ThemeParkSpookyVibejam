import {
  BuildingCatalogItem,
  BuildingDefinition,
  BuildingType,
  BUILDING_DISPLAY,
  DecorationType,
  PlaceableBuildingKind,
  RideType,
  ServiceType,
  ShopType
} from '../types';

const PATH_DEFINITION: BuildingCatalogItem = {
  type: BuildingType.PATH,
  name: 'Cobbled Path',
  description: 'Directs visitor flow through the park',
  cost: 0,
  icon: '🛤️',
  quality: 0,
  valueScore: 0
};

// Ride tiers. `quality` and `valueScore` set the price guests find fair
// (see getRecommendedPrice) and `quality` scales the fun a ride delivers:
// funBoost = funFactor (data/rides.ts) x quality / 60.
const BUILDING_CATALOG: Partial<Record<PlaceableBuildingKind, BuildingCatalogItem>> = {
  [RideType.CAROUSEL]: {
    type: BuildingType.RIDE,
    subType: RideType.CAROUSEL,
    ...BUILDING_DISPLAY[RideType.CAROUSEL],
    cost: 450,
    quality: 52,   // funBoost ~14, fair price $6
    valueScore: 3
  },
  [RideType.PIRATE_SHIP]: {
    type: BuildingType.RIDE,
    subType: RideType.PIRATE_SHIP,
    ...BUILDING_DISPLAY[RideType.PIRATE_SHIP],
    cost: 900,
    quality: 62,   // funBoost ~27, fair price $9
    valueScore: 6
  },
  [RideType.FERRIS_WHEEL]: {
    type: BuildingType.RIDE,
    subType: RideType.FERRIS_WHEEL,
    ...BUILDING_DISPLAY[RideType.FERRIS_WHEEL],
    cost: 1400,
    quality: 64,   // funBoost ~30, fair price $9
    valueScore: 6,
    unlockRequirement: 'research_eye_of_doom'
  },
  [RideType.KRAKEN_RIDE]: {
    type: BuildingType.RIDE,
    subType: RideType.KRAKEN_RIDE,
    ...BUILDING_DISPLAY[RideType.KRAKEN_RIDE],
    cost: 2200,
    quality: 68,   // funBoost ~41, fair price $11
    valueScore: 9,
    unlockRequirement: 'research_kraken'
  },
  [RideType.HAUNTED_HOUSE]: {
    type: BuildingType.RIDE,
    subType: RideType.HAUNTED_HOUSE,
    ...BUILDING_DISPLAY[RideType.HAUNTED_HOUSE],
    cost: 3000,
    quality: 72,   // funBoost ~48, fair price $12
    valueScore: 10,
    unlockRequirement: 'research_haunted_house'
  },
  [RideType.INFERNAL_TOWER]: {
    type: BuildingType.RIDE,
    subType: RideType.INFERNAL_TOWER,
    ...BUILDING_DISPLAY[RideType.INFERNAL_TOWER],
    cost: 4000,
    quality: 76,   // funBoost ~61, fair price $14
    valueScore: 12,
    unlockRequirement: 'research_infernal_tower'
  },
  [RideType.ROLLER_COASTER]: {
    type: BuildingType.RIDE,
    subType: RideType.ROLLER_COASTER,
    ...BUILDING_DISPLAY[RideType.ROLLER_COASTER],
    cost: 6500,
    quality: 86,   // funBoost ~89, fair price $17
    valueScore: 16,
    unlockRequirement: 'research_terror_coaster'
  },
  [ShopType.FOOD_STALL]: {
    type: BuildingType.SHOP,
    subType: ShopType.FOOD_STALL,
    ...BUILDING_DISPLAY[ShopType.FOOD_STALL],
    cost: 240,
    quality: 55,
    valueScore: 7,
    statBars: [{ label: 'HUNGER', filled: 6 }]
  },
  [ShopType.DRINK_STAND]: {
    type: BuildingType.SHOP,
    subType: ShopType.DRINK_STAND,
    ...BUILDING_DISPLAY[ShopType.DRINK_STAND],
    cost: 180,
    quality: 50,
    valueScore: 5,
    statBars: [{ label: 'THIRST', filled: 7 }]
  },
  [ShopType.GIFT_SHOP]: {
    type: BuildingType.SHOP,
    subType: ShopType.GIFT_SHOP,
    ...BUILDING_DISPLAY[ShopType.GIFT_SHOP],
    cost: 360,
    quality: 60,
    valueScore: 10,
    statBars: [{ label: 'FUN', filled: 5 }],
    unlockRequirement: 'research_voodoo_trinkets'
  },
  [ServiceType.RESTROOM]: {
    type: BuildingType.SERVICE,
    subType: ServiceType.RESTROOM,
    ...BUILDING_DISPLAY[ServiceType.RESTROOM],
    cost: 180,
    quality: 52,
    valueScore: 4,
    statBars: [{ label: 'HYGIENE', filled: 7 }]
  },
  [DecorationType.LANTERN]: {
    type: BuildingType.DECORATION,
    subType: DecorationType.LANTERN,
    ...BUILDING_DISPLAY[DecorationType.LANTERN],
    cost: 45,
    quality: 58,
    valueScore: 0,
    statBars: [{ label: 'APPEAL', filled: 6 }]
  },
  [DecorationType.TRASH_CUBE]: {
    type: BuildingType.DECORATION,
    subType: DecorationType.TRASH_CUBE,
    ...BUILDING_DISPLAY[DecorationType.TRASH_CUBE],
    cost: 70,
    quality: 57,
    valueScore: 0,
    statBars: [{ label: 'APPEAL', filled: 3 }, { label: 'HYGIENE', filled: 8 }]
  },
  [DecorationType.SPOOKY_TREE]: {
    type: BuildingType.DECORATION,
    subType: DecorationType.SPOOKY_TREE,
    ...BUILDING_DISPLAY[DecorationType.SPOOKY_TREE],
    cost: 35,
    quality: 45,
    valueScore: 0,
    statBars: [{ label: 'APPEAL', filled: 6 }]
  },
  [DecorationType.PUMPKIN]: {
    type: BuildingType.DECORATION,
    subType: DecorationType.PUMPKIN,
    ...BUILDING_DISPLAY[DecorationType.PUMPKIN],
    cost: 30,
    quality: 52,
    valueScore: 0,
    statBars: [{ label: 'APPEAL', filled: 8 }]
  },
  [DecorationType.SKELETON_DECORATION]: {
    type: BuildingType.DECORATION,
    subType: DecorationType.SKELETON_DECORATION,
    ...BUILDING_DISPLAY[DecorationType.SKELETON_DECORATION],
    cost: 65,
    quality: 54,
    valueScore: 0,
    statBars: [{ label: 'APPEAL', filled: 6 }],
    unlockRequirement: 'research_macabre_props'
  },
  [DecorationType.FRANKENSTEIN_DECORATION]: {
    type: BuildingType.DECORATION,
    subType: DecorationType.FRANKENSTEIN_DECORATION,
    ...BUILDING_DISPLAY[DecorationType.FRANKENSTEIN_DECORATION],
    cost: 80,
    quality: 56,
    valueScore: 0,
    statBars: [{ label: 'APPEAL', filled: 8 }],
    unlockRequirement: 'research_macabre_props'
  }
};

/** What a new park can build before any research. Everything else has an `unlockRequirement`. */
export const INITIAL_UNLOCKED_BUILDINGS: PlaceableBuildingKind[] = [
  RideType.CAROUSEL,
  RideType.PIRATE_SHIP,
  ShopType.FOOD_STALL,
  ShopType.DRINK_STAND,
  ServiceType.RESTROOM,
  DecorationType.SPOOKY_TREE,
  DecorationType.PUMPKIN,
  DecorationType.LANTERN,
  DecorationType.TRASH_CUBE
];

export function getPathDefinition(): BuildingDefinition {
  return { ...PATH_DEFINITION };
}

export function getBuildingCatalogItem(kind: PlaceableBuildingKind): BuildingCatalogItem {
  const item = BUILDING_CATALOG[kind];
  if (!item) {
    throw new Error(`Missing building catalog entry for ${kind}`);
  }
  return { ...item };
}

/** Whether this version of the game can still build `kind`. */
export function isInCatalog(kind: PlaceableBuildingKind): boolean {
  return Boolean(BUILDING_CATALOG[kind]);
}

export function getAllCatalogItems(): BuildingCatalogItem[] {
  return Object.values(BUILDING_CATALOG)
    .filter((item): item is BuildingCatalogItem => Boolean(item))
    .map(item => ({ ...item }));
}
