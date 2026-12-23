import * as THREE from 'three';
import { GridPosition, ShopData, BuildingType, ShopType } from '../types';
import { GridHelper, GRID_SIZE } from '../utils/GridHelper';
import { getBuildingCatalogItem } from '../data/buildings';
import { SHOP_CAPACITY } from '../data/buildingEconomy';
import { loadBuildingGLTF } from '../core/AssetLoader';

// Shared fallback primitive geometries & materials (only used when GLB fails to load)
const sharedFallbackGeo = {
  base: new THREE.BoxGeometry(GRID_SIZE * 0.9, 2, GRID_SIZE * 0.9),
  roof: new THREE.ConeGeometry(GRID_SIZE * 0.7, 1, 4),
  counter: new THREE.BoxGeometry(GRID_SIZE * 0.6, 0.8, 0.3),
  plate: new THREE.CylinderGeometry(0.2, 0.2, 0.05, 16),
  cup: new THREE.CylinderGeometry(0.15, 0.1, 0.4, 16),
  giftBox: new THREE.BoxGeometry(0.3, 0.3, 0.3),
};
const sharedFallbackMat = {
  food: new THREE.MeshLambertMaterial({ color: 0xff8c42 }),
  drink: new THREE.MeshLambertMaterial({ color: 0x42d4ff }),
  gift: new THREE.MeshLambertMaterial({ color: 0xff42d4 }),
  roof: new THREE.MeshLambertMaterial({ color: 0x8b4513 }),
  counter: new THREE.MeshLambertMaterial({ color: 0xa0522d }),
  plate: new THREE.MeshLambertMaterial({ color: 0xffffff }),
  cup: new THREE.MeshLambertMaterial({ color: 0xff0000 }),
  giftBoxAccent: new THREE.MeshLambertMaterial({ color: 0xffd700 }),
};

export class Shop {
  public mesh: THREE.Group;
  public data: ShopData;

  constructor(position: GridPosition, shopType: ShopType, id: string, accessCell: GridPosition, createVisual = true) {
    const config = getBuildingCatalogItem(shopType);

    this.data = {
      id,
      type: BuildingType.SHOP,
      position,
      shopType,
      cost: config.cost,
      price: this.getShopPrice(shopType),
      quality: config.quality,
      valueScore: config.valueScore,
      satisfactionEffects: this.getSatisfactionEffects(shopType),
      accessCell,
      capacity: SHOP_CAPACITY[shopType],
      customersCount: 0,
      unlockRequirement: config.unlockRequirement
    };

    this.mesh = new THREE.Group();

    const worldPos = GridHelper.gridToWorld(position);
    this.mesh.position.set(worldPos.x, 0, worldPos.z);

    if (createVisual) {
      this.createShopMesh(shopType);
    }
  }

  private getShopPrice(type: ShopType): number {
    const prices: Record<ShopType, number> = {
      [ShopType.FOOD_STALL]: 7,
      [ShopType.DRINK_STAND]: 5,
      [ShopType.GIFT_SHOP]: 11
    };
    return prices[type];
  }

  private getSatisfactionEffects(type: ShopType): ShopData['satisfactionEffects'] {
    switch (type) {
      case ShopType.FOOD_STALL:
        return { hunger: 28 };
      case ShopType.DRINK_STAND:
        return { thirst: 34 };
      case ShopType.GIFT_SHOP:
        return { fun: 8 };
    }
  }

  private loadGlbShop(path: string, sizeMultiplier = 1): void {
    loadBuildingGLTF(path, (model) => {

      const box = new THREE.Box3().setFromObject(model);
      const size = box.getSize(new THREE.Vector3());
      const maxDim = Math.max(size.x, size.z);
      const targetSize = GRID_SIZE * 0.9 * sizeMultiplier;
      const scale = maxDim > 0 ? targetSize / maxDim : 1;
      model.scale.setScalar(scale);

      const scaledBox = new THREE.Box3().setFromObject(model);
      const center = scaledBox.getCenter(new THREE.Vector3());
      model.position.x -= center.x;
      model.position.z -= center.z;
      model.position.y -= scaledBox.min.y;

      const _hsl = { h: 0, s: 0, l: 0 };
      model.traverse(child => {
        if (!(child instanceof THREE.Mesh)) return;
        child.castShadow = false;
        child.receiveShadow = false;
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        mats.forEach(mat => {
          if (!(mat instanceof THREE.MeshStandardMaterial) && !(mat instanceof THREE.MeshPhysicalMaterial)) return;
          mat.side = THREE.FrontSide;
          mat.color.getHSL(_hsl);
          mat.color.setHSL(_hsl.h, Math.min(_hsl.s * 1.08, 1.0), Math.min(_hsl.l + 0.05, 0.78));
          mat.roughness = Math.min((mat.roughness ?? 0.5) + 0.03, 1.0);
          mat.emissiveMap = null;
          mat.emissive.setHex(0x000000);
          mat.emissiveIntensity = 0;
          mat.envMapIntensity = 0.42;
          mat.needsUpdate = true;
        });
      });

      this.mesh.add(model);
    });
  }

  private createShopMesh(type: ShopType): void {
    if (type === ShopType.FOOD_STALL) {
      this.loadGlbShop('/models/food.glb');
      return;
    }
    if (type === ShopType.DRINK_STAND) {
      this.loadGlbShop('/models/drinks.glb', 1.12);
      return;
    }
    if (type === ShopType.GIFT_SHOP) {
      this.loadGlbShop('/models/gift.glb', 1.14);
      return;
    }
    const baseMat = type === ShopType.FOOD_STALL ? sharedFallbackMat.food
      : type === ShopType.DRINK_STAND ? sharedFallbackMat.drink
      : sharedFallbackMat.gift;
    const base = new THREE.Mesh(sharedFallbackGeo.base, baseMat);
    base.position.y = 1;
    base.castShadow = false;
    this.mesh.add(base);

    const roof = new THREE.Mesh(sharedFallbackGeo.roof, sharedFallbackMat.roof);
    roof.position.y = 2.5;
    roof.rotation.y = Math.PI / 4;
    roof.castShadow = false;
    this.mesh.add(roof);

    const counter = new THREE.Mesh(sharedFallbackGeo.counter, sharedFallbackMat.counter);
    counter.position.set(0, 0.4, GRID_SIZE * 0.3);
    counter.castShadow = false;
    this.mesh.add(counter);

    this.addShopSpecificDetails(type);
  }

  private addShopSpecificDetails(type: ShopType): void {
    switch (type) {
      case ShopType.FOOD_STALL: {
        const plate = new THREE.Mesh(sharedFallbackGeo.plate, sharedFallbackMat.plate);
        plate.position.set(0.3, 0.8, GRID_SIZE * 0.3);
        this.mesh.add(plate);
        break;
      }
      case ShopType.DRINK_STAND: {
        const cup = new THREE.Mesh(sharedFallbackGeo.cup, sharedFallbackMat.cup);
        cup.position.set(-0.3, 0.6, GRID_SIZE * 0.3);
        this.mesh.add(cup);
        break;
      }
      case ShopType.GIFT_SHOP: {
        const box = new THREE.Mesh(sharedFallbackGeo.giftBox, sharedFallbackMat.giftBoxAccent);
        box.position.set(0, 0.95, GRID_SIZE * 0.3);
        box.rotation.y = Math.PI / 4;
        this.mesh.add(box);
        break;
      }
    }
  }

  public dispose(): void {
    // GLB geometry is shared via loadBuildingGLTF cache — must NOT dispose.
    // Fallback primitive geometry is shared via module-level constants — must NOT dispose.
    // Each GLB clone has its own material copy (material.clone()) — safe to dispose.
    // Fallback primitive materials are shared module-level — must NOT dispose.
    const sharedGeos = new Set<THREE.BufferGeometry>(Object.values(sharedFallbackGeo));
    const sharedMats = new Set<THREE.Material>(Object.values(sharedFallbackMat));
    this.mesh.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return;
      if (sharedGeos.has(child.geometry)) return; // skip shared fallback
      const mats = Array.isArray(child.material) ? child.material : [child.material as THREE.Material];
      mats.forEach(m => { if (!sharedMats.has(m)) m.dispose(); });
    });
  }
}
