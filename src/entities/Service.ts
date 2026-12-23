import * as THREE from 'three';
import { GridPosition, ServiceData, ServiceType, BuildingType } from '../types';
import { GridHelper, GRID_SIZE } from '../utils/GridHelper';
import { getBuildingCatalogItem } from '../data/buildings';
import { SERVICE_CAPACITY } from '../data/buildingEconomy';
import { loadBuildingGLTF } from '../core/AssetLoader';

export class Service {
  public mesh: THREE.Group;
  public data: ServiceData;

  constructor(position: GridPosition, serviceType: ServiceType, id: string, accessCell: GridPosition, createVisual = true) {
    const config = getBuildingCatalogItem(serviceType);

    this.data = {
      id,
      type: BuildingType.SERVICE,
      position,
      serviceType,
      cost: config.cost,
      price: 0,
      quality: config.quality,
      valueScore: config.valueScore,
      satisfactionEffects: { hygiene: 40 },
      accessCell,
      capacity: SERVICE_CAPACITY[serviceType],
      customersCount: 0,
      unlockRequirement: config.unlockRequirement
    };

    this.mesh = new THREE.Group();

    const worldPos = GridHelper.gridToWorld(position);
    this.mesh.position.set(worldPos.x, 0, worldPos.z);

    if (createVisual) {
      this.loadGlb('/models/wc.glb');
    }
  }

  private loadGlb(path: string): void {
    loadBuildingGLTF(path, (model) => {
      const box = new THREE.Box3().setFromObject(model);
      const size = box.getSize(new THREE.Vector3());
      const maxDim = Math.max(size.x, size.z);
      const targetSize = GRID_SIZE * 0.9;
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

  public dispose(): void {
    // Geometry is shared via loadBuildingGLTF cache — must NOT dispose.
    // Each clone has its own material copy (material.clone()) — safe to dispose.
    this.mesh.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return;
      if (Array.isArray(child.material)) {
        child.material.forEach(m => m.dispose());
      } else {
        (child.material as THREE.Material).dispose();
      }
    });
  }
}
