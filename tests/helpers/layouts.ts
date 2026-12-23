import { DecorationType, RideType, ServiceType, ShopType } from '../../src/types';
import { build, extendAvenue, TestPark } from './park';

/**
 * What a new player can build with the starting money and no research:
 * two rides, food, drink, a restroom and a few decorations by the entrance.
 */
export function buildStarterPark(park: TestPark, free = false): void {
  build(park, RideType.PIRATE_SHIP, { x: 14, z: 19 }, free);
  build(park, RideType.CAROUSEL, { x: 10, z: 20 }, free);
  build(park, ShopType.FOOD_STALL, { x: 11, z: 23 }, free);
  build(park, ShopType.DRINK_STAND, { x: 14, z: 23 }, free);
  build(park, ServiceType.RESTROOM, { x: 11, z: 18 }, free);
  build(park, DecorationType.PUMPKIN, { x: 11, z: 22 }, free);
  build(park, DecorationType.PUMPKIN, { x: 14, z: 22 }, free);
  build(park, DecorationType.SPOOKY_TREE, { x: 11, z: 19 }, free);
}

/**
 * A finished park: every ride type along one long avenue, with shops,
 * restrooms and decoration spread between them. Built for free: it stands for
 * the end of a playthrough, not for a purchase order.
 */
export function buildFullPark(park: TestPark): void {
  const free = true;
  extendAvenue(park, 2);
  buildStarterPark(park, free);
  build(park, RideType.FERRIS_WHEEL, { x: 14, z: 15 }, free);
  build(park, RideType.KRAKEN_RIDE, { x: 9, z: 15 }, free);
  build(park, RideType.HAUNTED_HOUSE, { x: 14, z: 11 }, free);
  build(park, RideType.INFERNAL_TOWER, { x: 9, z: 11 }, free);
  build(park, RideType.ROLLER_COASTER, { x: 14, z: 5 }, free);
  build(park, RideType.PIRATE_SHIP, { x: 9, z: 6 }, free);
  build(park, ShopType.FOOD_STALL, { x: 11, z: 14 }, free);
  build(park, ShopType.DRINK_STAND, { x: 14, z: 14 }, free);
  build(park, ShopType.GIFT_SHOP, { x: 11, z: 10 }, free);
  build(park, ServiceType.RESTROOM, { x: 14, z: 10 }, free);
  build(park, ShopType.FOOD_STALL, { x: 11, z: 5 }, free);
  build(park, ShopType.DRINK_STAND, { x: 14, z: 9 }, free);
  build(park, ServiceType.RESTROOM, { x: 11, z: 9 }, free);
  for (const z of [2, 3, 4]) {
    build(park, DecorationType.FRANKENSTEIN_DECORATION, { x: 11, z }, free);
    build(park, DecorationType.SKELETON_DECORATION, { x: 14, z }, free);
  }
  // A second row of scenery behind the shops, within reach of the rides' gates.
  for (const z of [2, 3, 4, 9, 10, 14, 18, 22, 23, 24]) {
    build(park, DecorationType.SKELETON_DECORATION, { x: 10, z }, free);
    build(park, DecorationType.FRANKENSTEIN_DECORATION, { x: 15, z }, free);
  }
  build(park, DecorationType.LANTERN, { x: 11, z: 24 }, free);
  build(park, DecorationType.LANTERN, { x: 14, z: 24 }, free);
  build(park, DecorationType.TRASH_CUBE, { x: 14, z: 18 }, free);
}

/** Simulates the visitor cap of a phone. Call before createPark(). */
export function useMobileViewport(): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
}

export function useDesktopViewport(): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
}
