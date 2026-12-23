import * as THREE from 'three';
import { BuildingType, GridPosition, PlaceableBuildingKind, RIDE_SIZES, RideType } from '../types';
import { GridHelper, GRID_SIZE } from '../utils/GridHelper';

interface DustParticle {
  offset: THREE.Vector3;
  velocity: THREE.Vector3;
  scale: number;
  spin: THREE.Vector3;
}

interface DustBurst {
  group: THREE.Group;
  dust: THREE.InstancedMesh;
  material: THREE.MeshBasicMaterial;
  particles: DustParticle[];
  elapsed: number;
  duration: number;
}

const DUST_COLOR = 0x9b8066;
const DUST_OPACITY = 0.42;
const DUST_GRAVITY = 2.0;
const DUST_GROWTH = 1.4;
const PATH_BURST = { particles: 8, seconds: 0.55 };
const BUILDING_BURST = { particles: 18, seconds: 0.85 };

/**
 * The puff of dust when something is built. Each burst is one InstancedMesh
 * (one draw call) over a geometry shared by all bursts; it lives well under a
 * second and frees its material when it ends.
 */
export class ConstructionEffects {
  private readonly bursts: DustBurst[] = [];
  private readonly dustGeometry = new THREE.SphereGeometry(1, 6, 4);
  /** Scratch object for composing instance matrices without allocating. */
  private readonly matrixObject = new THREE.Object3D();

  constructor(private readonly scene: THREE.Scene) {}

  public spawn(position: GridPosition, type: BuildingType, subType?: PlaceableBuildingKind): void {
    if (type === BuildingType.DELETE) return;

    const size = type === BuildingType.RIDE && subType
      ? RIDE_SIZES[subType as RideType] ?? { width: 1, height: 1 }
      : { width: 1, height: 1 };
    const worldPos = GridHelper.gridToWorld(position);
    const spread = Math.max(size.width, size.height) * GRID_SIZE * 0.42;
    const { particles: count, seconds } = type === BuildingType.PATH ? PATH_BURST : BUILDING_BURST;

    const material = new THREE.MeshBasicMaterial({
      color: DUST_COLOR,
      transparent: true,
      opacity: DUST_OPACITY,
      depthWrite: false,
    });
    const dust = new THREE.InstancedMesh(this.dustGeometry, material, count);
    dust.frustumCulled = false;

    const particles: DustParticle[] = [];
    for (let i = 0; i < count; i += 1) {
      const angle = Math.random() * Math.PI * 2;
      const radius = Math.random() * spread;
      const outward = 0.35 + Math.random() * 0.75;
      particles.push({
        offset: new THREE.Vector3(Math.cos(angle) * radius, 0.06 + Math.random() * 0.2, Math.sin(angle) * radius),
        velocity: new THREE.Vector3(Math.cos(angle) * outward, 0.45 + Math.random() * 0.85, Math.sin(angle) * outward),
        scale: 0.16 + Math.random() * 0.16,
        spin: new THREE.Vector3(Math.random() * 4, Math.random() * 5, Math.random() * 4),
      });
    }

    const burst: DustBurst = { group: new THREE.Group(), dust, material, particles, elapsed: 0, duration: seconds };
    burst.group.position.set(
      worldPos.x + (size.width - 1) * GRID_SIZE / 2,
      0.06,
      worldPos.z + (size.height - 1) * GRID_SIZE / 2
    );
    burst.group.add(dust);
    this.scene.add(burst.group);
    this.bursts.push(burst);
    this.advance(burst, 0);
  }

  public update(deltaTime: number): void {
    for (let i = this.bursts.length - 1; i >= 0; i -= 1) {
      const burst = this.bursts[i];
      this.advance(burst, deltaTime);
      if (burst.elapsed < burst.duration) continue;

      this.release(burst);
      this.bursts.splice(i, 1);
    }
  }

  private advance(burst: DustBurst, deltaTime: number): void {
    burst.elapsed = Math.min(burst.duration, burst.elapsed + deltaTime);
    const elapsed = burst.elapsed;
    burst.material.opacity = DUST_OPACITY * (1 - elapsed / burst.duration);

    const scratch = this.matrixObject;
    for (let i = 0; i < burst.particles.length; i += 1) {
      const particle = burst.particles[i];
      scratch.position.set(
        particle.offset.x + particle.velocity.x * elapsed,
        particle.offset.y + particle.velocity.y * elapsed - DUST_GRAVITY * elapsed * elapsed,
        particle.offset.z + particle.velocity.z * elapsed
      );
      scratch.rotation.set(particle.spin.x * elapsed, particle.spin.y * elapsed, particle.spin.z * elapsed);
      scratch.scale.setScalar(particle.scale * (1 + elapsed * DUST_GROWTH));
      scratch.updateMatrix();
      burst.dust.setMatrixAt(i, scratch.matrix);
    }
    burst.dust.instanceMatrix.needsUpdate = true;
  }

  /** Frees a burst's own GPU resources; the dust geometry is shared and stays. */
  private release(burst: DustBurst): void {
    this.scene.remove(burst.group);
    burst.dust.dispose();
    burst.material.dispose();
  }

  public dispose(): void {
    for (const burst of this.bursts) this.release(burst);
    this.bursts.length = 0;
    this.dustGeometry.dispose();
  }
}
