import { BuildingType, DecorationType, PlaceableBuildingKind, RideType, ServiceType, ShopType } from '../types';
import { RIDE_STATS } from './rides';

export const MAINTENANCE_CHARGE_INTERVAL_SECONDS = 20;
const INTERVALS_PER_MINUTE = 60 / MAINTENANCE_CHARGE_INTERVAL_SECONDS;

/** Upkeep in dollars per minute. Rides read theirs from `RIDE_STATS`. */
export const SHOP_UPKEEP_PER_MINUTE: Record<ShopType, number> = {
  [ShopType.FOOD_STALL]:  12,
  [ShopType.DRINK_STAND]:  9,
  [ShopType.GIFT_SHOP]:   15,
};

export const SERVICE_UPKEEP_PER_MINUTE: Record<ServiceType, number> = {
  [ServiceType.RESTROOM]: 12,
};

/** Only decorations that do work (light, cleaning) cost upkeep. */
export const DECORATION_UPKEEP_PER_MINUTE: Partial<Record<DecorationType, number>> = {
  [DecorationType.LANTERN]:    3,
  [DecorationType.TRASH_CUBE]: 3,
};

/** Guests a shop or service can serve at the same time. */
export const SHOP_CAPACITY: Record<ShopType, number> = {
  [ShopType.FOOD_STALL]:  6,
  [ShopType.DRINK_STAND]: 6,
  [ShopType.GIFT_SHOP]:   4,
};

export const SERVICE_CAPACITY: Record<ServiceType, number> = {
  [ServiceType.RESTROOM]: 5,
};

export function getMaintenancePerMinute(type: BuildingType, subType: PlaceableBuildingKind): number {
  switch (type) {
    case BuildingType.RIDE:
      return RIDE_STATS[subType as RideType]?.upkeepPerMinute ?? 0;
    case BuildingType.SHOP:
      return SHOP_UPKEEP_PER_MINUTE[subType as ShopType] ?? 0;
    case BuildingType.SERVICE:
      return SERVICE_UPKEEP_PER_MINUTE[subType as ServiceType] ?? 0;
    case BuildingType.DECORATION:
      return DECORATION_UPKEEP_PER_MINUTE[subType as DecorationType] ?? 0;
    default:
      return 0;
  }
}

export function getMaintenanceChargePerInterval(type: BuildingType, subType: PlaceableBuildingKind): number {
  return getMaintenancePerMinute(type, subType) / INTERVALS_PER_MINUTE;
}

/** The price guests consider fair for something of this value and quality. */
export function getRecommendedPrice(valueScore: number, quality: number): number {
  return Math.max(1, Math.round(1.5 + valueScore * 0.75 + quality * 0.045));
}
