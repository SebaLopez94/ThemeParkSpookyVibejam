import * as THREE from 'three';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { sharedGLTFLoader } from '../core/AssetLoader';
import type { Visitor } from '../entities/Visitor';

// ─── Visitor crowd renderer ──────────────────────────────────────────────────
//
//  Problem: every visitor used to be its own SkinnedMesh + AnimationMixer. With
//  150 guests that is 150 draw calls, 150 skeleton updates (each one re-uploads
//  a bone texture) and 150 mixers per frame — the single largest per-frame cost
//  once the park fills up.
//
//  Solution: bake the walk cycle of each kid model into a vertex animation
//  texture (VAT) once, then draw all visitors of that model with one
//  InstancedMesh. The vertex shader reads the animated position/normal for its
//  vertex from the texture; a per-instance attribute selects the frame.
//  Result: 3 draw calls for the whole crowd and zero per-visitor CPU skinning.
//
//  The Visitor entity keeps owning its transform (position / facing / the ride
//  enter-exit scale animation) — this class only mirrors it into the instances.
//
// ─────────────────────────────────────────────────────────────────────────────

const VISITOR_MODEL_PATHS = ['/models/kid1.glb', '/models/kid2.glb', '/models/kid3.glb'] as const;

/** Walk-cycle samples baked per model. The shader interpolates between them. */
const WALK_FRAME_COUNT = 32;
/** Texture width in texels; a pose wraps onto as many rows as its vertex count needs. */
const VAT_WIDTH = 1024;
/** Frame value that selects the rest pose (pose 0) instead of the walk cycle. */
const REST_FRAME = -1;

const VAT_PROGRAM_KEY = 'visitor-vat-v1';

const VAT_PARS_VERTEX = /* glsl */`
uniform highp sampler2D uVatTexture;
// x: texture width · y: texel rows per pose · z: walk frame count
uniform ivec3 uVatLayout;
attribute float aVatFrame;

// kind 0 = position, 1 = normal
vec3 vatFetch(int pose, int kind) {
  int row = (pose * 2 + kind) * uVatLayout.y + gl_VertexID / uVatLayout.x;
  return texelFetch(uVatTexture, ivec2(gl_VertexID % uVatLayout.x, row), 0).xyz;
}
`;

const VAT_BEGINNORMAL_VERTEX = /* glsl */`
#include <beginnormal_vertex>
vec3 vatPosition;
if (aVatFrame < 0.0 || uVatLayout.z == 0) {
  vatPosition = vatFetch(0, 0);
  objectNormal = vatFetch(0, 1);
} else {
  float vatBase = floor(aVatFrame);
  int vatPoseA = 1 + int(vatBase);
  int vatPoseB = 1 + (int(vatBase) + 1) % uVatLayout.z;
  float vatBlend = aVatFrame - vatBase;
  vatPosition = mix(vatFetch(vatPoseA, 0), vatFetch(vatPoseB, 0), vatBlend);
  objectNormal = normalize(mix(vatFetch(vatPoseA, 1), vatFetch(vatPoseB, 1), vatBlend));
}
`;

/** One drawable piece of a kid model (most models are a single mesh). */
interface CrowdPart {
  mesh: THREE.InstancedMesh;
  frames: THREE.InstancedBufferAttribute;
  texture: THREE.DataTexture;
  materials: THREE.Material[];
}

interface CrowdLayer {
  state: 'loading' | 'ready' | 'failed';
  parts: CrowdPart[];
  /** Seconds per walk loop; 0 when the model has no animation clip. */
  walkDuration: number;
  /** Instances written so far in the current sync() pass. */
  cursor: number;
  /** Settles once the model is baked (or has failed); never rejects. */
  settled: Promise<void>;
}

/** Per-vertex data that does not change between poses — read once per mesh. */
interface BakeSource {
  mesh: THREE.Mesh;
  vertexCount: number;
  rowsPerPose: number;
  data: Float32Array;
  positions: Float32Array;
  normals: Float32Array;
  skinIndices: Uint16Array | null;
  skinWeights: Float32Array | null;
}

const _matrix = new THREE.Matrix4();
const _boneMatrix = new THREE.Matrix4();
const _normalMatrix = new THREE.Matrix3();
const _vec = new THREE.Vector3();

/**
 * Scales/grounds the raw kid scene and applies the visitor material look.
 * Runs once per model; every instance shares the resulting materials.
 */
function prepareVisitorModel(scene: THREE.Object3D, modelPath: string): void {
  scene.updateMatrixWorld(true);

  const box = new THREE.Box3().setFromObject(scene);
  const height = box.getSize(new THREE.Vector3()).y;
  const scale = height > 0.01 ? 0.9 / height : 0.5;
  const yNudge = modelPath.includes('kid2') ? 0.12 : modelPath.includes('kid3') ? 0.08 : 0.05;
  const isKid3 = modelPath.includes('kid3');

  scene.scale.setScalar(scale);
  scene.position.y = -box.min.y * scale + yNudge;

  scene.traverse(child => {
    if (!(child instanceof THREE.Mesh)) return;
    const mats = Array.isArray(child.material) ? child.material : [child.material];
    mats.forEach(mat => {
      if (!mat) return;
      const colorMat = mat as THREE.Material & {
        color?: THREE.Color;
        emissive?: THREE.Color;
        emissiveIntensity?: number;
        roughness?: number;
        metalness?: number;
        envMapIntensity?: number;
      };

      if (colorMat.color) {
        colorMat.color.multiplyScalar(1.48);
        colorMat.color.offsetHSL(0, -0.01, 0.17);
      }
      if (typeof colorMat.roughness === 'number') colorMat.roughness = Math.max(colorMat.roughness, 0.66);
      if (typeof colorMat.metalness === 'number') colorMat.metalness = 0;
      if (typeof colorMat.envMapIntensity === 'number') colorMat.envMapIntensity = 0.18;
      if (colorMat.emissive) colorMat.emissive.setRGB(0, 0, 0);
      if (typeof colorMat.emissiveIntensity === 'number') colorMat.emissiveIntensity = 0;

      if (mat.alphaTest > 0) {
        // Keep cutout materials in alpha-test mode so faces/hair cards
        // don't sort like translucent glass and appear sliced.
        mat.transparent = false;
        mat.depthWrite = true;
      } else if (mat.transparent) {
        mat.depthWrite = false;
      }
      // kid3 uses facial card layering that breaks with global polygon offset.
      mat.polygonOffset = !isKid3;
      mat.polygonOffsetFactor = isKid3 ? 0 : -1;
      mat.polygonOffsetUnits = isKid3 ? 0 : -1;
    });
  });
}

function readBakeSource(mesh: THREE.Mesh, poseCount: number): BakeSource {
  const geometry = mesh.geometry;
  const position = geometry.getAttribute('position');
  if (!geometry.getAttribute('normal')) geometry.computeVertexNormals();
  const normal = geometry.getAttribute('normal');
  const vertexCount = position.count;
  const rowsPerPose = Math.ceil(vertexCount / VAT_WIDTH);

  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const skinned = mesh instanceof THREE.SkinnedMesh;
  const skinIndex = skinned ? geometry.getAttribute('skinIndex') : null;
  const skinWeight = skinned ? geometry.getAttribute('skinWeight') : null;
  const skinIndices = skinIndex ? new Uint16Array(vertexCount * 4) : null;
  const skinWeights = skinWeight ? new Float32Array(vertexCount * 4) : null;

  // A skinned vertex is first moved into bind space; rigid meshes use it as is.
  const bindMatrix = skinned ? (mesh as THREE.SkinnedMesh).bindMatrix : null;
  if (bindMatrix) _normalMatrix.setFromMatrix4(bindMatrix);

  for (let i = 0; i < vertexCount; i++) {
    _vec.fromBufferAttribute(position, i);
    if (bindMatrix) _vec.applyMatrix4(bindMatrix);
    positions[i * 3] = _vec.x; positions[i * 3 + 1] = _vec.y; positions[i * 3 + 2] = _vec.z;

    _vec.fromBufferAttribute(normal, i);
    if (bindMatrix) _vec.applyMatrix3(_normalMatrix);
    normals[i * 3] = _vec.x; normals[i * 3 + 1] = _vec.y; normals[i * 3 + 2] = _vec.z;

    if (skinIndices && skinWeights && skinIndex && skinWeight) {
      for (let k = 0; k < 4; k++) {
        skinIndices[i * 4 + k] = skinIndex.getComponent(i, k);
        skinWeights[i * 4 + k] = skinWeight.getComponent(i, k);
      }
    }
  }

  return {
    mesh,
    vertexCount,
    rowsPerPose,
    data: new Float32Array(VAT_WIDTH * rowsPerPose * poseCount * 2 * 4),
    positions,
    normals,
    skinIndices,
    skinWeights,
  };
}

/**
 * Writes the mesh's current pose (root-relative positions + normals) into its
 * VAT block. Mirrors what three's skinning vertex shader computes, on the CPU.
 */
function writePose(source: BakeSource, pose: number): void {
  const { mesh, vertexCount, rowsPerPose, data, positions, normals, skinIndices, skinWeights } = source;
  const positionBase = pose * 2 * rowsPerPose * VAT_WIDTH * 4;
  const normalBase = (pose * 2 + 1) * rowsPerPose * VAT_WIDTH * 4;

  let boneElements: Float32Array | null = null;
  if (mesh instanceof THREE.SkinnedMesh && skinIndices && skinWeights) {
    const { bones, boneInverses } = mesh.skeleton;
    // world = meshWorld · bindMatrixInverse · Σ w·(boneWorld · boneInverse) · bindPos
    _matrix.multiplyMatrices(mesh.matrixWorld, mesh.bindMatrixInverse);
    boneElements = new Float32Array(bones.length * 16);
    for (let b = 0; b < bones.length; b++) {
      _boneMatrix.multiplyMatrices(bones[b].matrixWorld, boneInverses[b]).premultiply(_matrix);
      boneElements.set(_boneMatrix.elements, b * 16);
    }
  }

  const rigid = mesh.matrixWorld.elements;

  for (let i = 0; i < vertexCount; i++) {
    const px = positions[i * 3], py = positions[i * 3 + 1], pz = positions[i * 3 + 2];
    const nx = normals[i * 3], ny = normals[i * 3 + 1], nz = normals[i * 3 + 2];
    let ox = 0, oy = 0, oz = 0, onx = 0, ony = 0, onz = 0;

    if (boneElements && skinIndices && skinWeights) {
      for (let k = 0; k < 4; k++) {
        const weight = skinWeights[i * 4 + k];
        if (weight === 0) continue;
        const m = skinIndices[i * 4 + k] * 16;
        const e = boneElements;
        ox += weight * (e[m] * px + e[m + 4] * py + e[m + 8] * pz + e[m + 12]);
        oy += weight * (e[m + 1] * px + e[m + 5] * py + e[m + 9] * pz + e[m + 13]);
        oz += weight * (e[m + 2] * px + e[m + 6] * py + e[m + 10] * pz + e[m + 14]);
        onx += weight * (e[m] * nx + e[m + 4] * ny + e[m + 8] * nz);
        ony += weight * (e[m + 1] * nx + e[m + 5] * ny + e[m + 9] * nz);
        onz += weight * (e[m + 2] * nx + e[m + 6] * ny + e[m + 10] * nz);
      }
    } else {
      const e = rigid;
      ox = e[0] * px + e[4] * py + e[8] * pz + e[12];
      oy = e[1] * px + e[5] * py + e[9] * pz + e[13];
      oz = e[2] * px + e[6] * py + e[10] * pz + e[14];
      onx = e[0] * nx + e[4] * ny + e[8] * nz;
      ony = e[1] * nx + e[5] * ny + e[9] * nz;
      onz = e[2] * nx + e[6] * ny + e[10] * nz;
    }

    const length = Math.hypot(onx, ony, onz) || 1;
    const p = positionBase + i * 4;
    data[p] = ox; data[p + 1] = oy; data[p + 2] = oz;
    const n = normalBase + i * 4;
    data[n] = onx / length; data[n + 1] = ony / length; data[n + 2] = onz / length;
  }
}

function patchVatMaterial(material: THREE.Material, texture: THREE.DataTexture, layout: THREE.Vector3): void {
  material.onBeforeCompile = shader => {
    shader.uniforms.uVatTexture = { value: texture };
    shader.uniforms.uVatLayout = { value: layout };
    shader.vertexShader = VAT_PARS_VERTEX + shader.vertexShader
      .replace('#include <beginnormal_vertex>', VAT_BEGINNORMAL_VERTEX)
      .replace('#include <begin_vertex>', 'vec3 transformed = vatPosition;');
  };
  // All VAT materials can share one compiled program — only uniforms differ.
  material.customProgramCacheKey = () => VAT_PROGRAM_KEY;
  material.needsUpdate = true;
}

export class VisitorCrowdRenderer {
  private readonly layers: Array<CrowdLayer | null> = VISITOR_MODEL_PATHS.map(() => null);
  private disposed = false;

  constructor(
    private readonly scene: THREE.Scene,
    /** Max visitors alive at once — every model allocates this many instances. */
    private readonly capacity: number
  ) {}

  /**
   * Mirrors every visitor's transform + walk phase into the instanced meshes.
   * Call once per frame after the visitors have been updated.
   */
  public sync(visitors: Iterable<Visitor>): void {
    for (const layer of this.layers) {
      if (layer) layer.cursor = 0;
    }

    for (const visitor of visitors) {
      const layer = this.getLayer(visitor.kidNumber - 1);
      if (layer.state !== 'ready') continue; // visitor keeps its fallback body meanwhile
      if (!visitor.hasBodyModel) visitor.onBodyModelReady();

      const group = visitor.mesh;
      if (!group.visible || layer.cursor >= this.capacity) continue;

      const index = layer.cursor++;
      group.updateMatrix();
      const frame = visitor.isWalking && layer.walkDuration > 0
        ? ((visitor.walkTime / layer.walkDuration) % 1) * WALK_FRAME_COUNT
        : REST_FRAME;
      for (const part of layer.parts) {
        part.mesh.setMatrixAt(index, group.matrix);
        part.frames.array[index] = frame;
      }
    }

    for (const layer of this.layers) {
      if (!layer || layer.state !== 'ready') continue;
      for (const part of layer.parts) {
        part.mesh.count = layer.cursor;
        part.mesh.visible = layer.cursor > 0;
        if (layer.cursor === 0) continue;
        part.mesh.instanceMatrix.needsUpdate = true;
        part.frames.needsUpdate = true;
      }
    }
  }

  /**
   * Loads and bakes every visitor model up front. Without this the bake and
   * the shader/texture setup happen on the frame the first visitor walks in.
   */
  public preload(): Promise<void> {
    return Promise.all(VISITOR_MODEL_PATHS.map((_, index) => this.getLayer(index).settled)).then(() => undefined);
  }

  /** Animation textures of the models baked so far, for renderer warm-up. */
  public getTextures(): THREE.Texture[] {
    const textures: THREE.Texture[] = [];
    for (const layer of this.layers) {
      layer?.parts.forEach(part => textures.push(part.texture));
    }
    return textures;
  }

  /** Hides every instance — used when all visitors are removed at once. */
  public reset(): void {
    for (const layer of this.layers) {
      if (!layer) continue;
      layer.cursor = 0;
      for (const part of layer.parts) {
        part.mesh.count = 0;
        part.mesh.visible = false;
      }
    }
  }

  public dispose(): void {
    this.disposed = true;
    for (const layer of this.layers) {
      if (layer) this.disposeLayer(layer);
    }
    this.layers.fill(null);
  }

  /** Lazily starts loading a model the first time one of its visitors shows up. */
  private getLayer(modelIndex: number): CrowdLayer {
    const existing = this.layers[modelIndex];
    if (existing) return existing;

    let settle: () => void = () => undefined;
    const layer: CrowdLayer = {
      state: 'loading',
      parts: [],
      walkDuration: 0,
      cursor: 0,
      settled: new Promise<void>(resolve => { settle = resolve; }),
    };
    this.layers[modelIndex] = layer;
    const modelPath = VISITOR_MODEL_PATHS[modelIndex];

    sharedGLTFLoader.load(modelPath, gltf => {
      if (!this.disposed && this.layers[modelIndex] === layer) {
        try {
          this.buildLayer(layer, gltf, modelPath);
          layer.state = 'ready';
        } catch {
          // Visitors of this model keep the lightweight fallback body.
          this.disposeLayer(layer);
          layer.state = 'failed';
        }
      }
      settle();
    }, undefined, () => {
      layer.state = 'failed';
      settle();
    });

    return layer;
  }

  private buildLayer(layer: CrowdLayer, gltf: GLTF, modelPath: string): void {
    const root = gltf.scene;
    prepareVisitorModel(root, modelPath);

    const clip = gltf.animations.find(c => c.name.toLowerCase().includes('walk')) ?? gltf.animations[0] ?? null;
    const frameCount = clip ? WALK_FRAME_COUNT : 0;
    const poseCount = 1 + frameCount; // pose 0 = rest pose

    const meshes: THREE.Mesh[] = [];
    root.traverse(child => {
      if (child instanceof THREE.Mesh) meshes.push(child);
    });

    root.updateMatrixWorld(true);
    const sources = meshes.map(mesh => readBakeSource(mesh, poseCount));

    // Pose 0: the model exactly as authored, before any animation is applied.
    sources.forEach(source => writePose(source, 0));

    if (clip) {
      const mixer = new THREE.AnimationMixer(root);
      mixer.clipAction(clip).play();
      for (let frame = 0; frame < frameCount; frame++) {
        mixer.setTime((frame / frameCount) * clip.duration);
        root.updateMatrixWorld(true);
        sources.forEach(source => writePose(source, 1 + frame));
      }
      mixer.stopAllAction();
      mixer.uncacheRoot(root);
      layer.walkDuration = clip.duration;
    }

    for (const source of sources) {
      const texture = new THREE.DataTexture(
        source.data,
        VAT_WIDTH,
        source.rowsPerPose * poseCount * 2,
        THREE.RGBAFormat,
        THREE.FloatType
      );
      texture.minFilter = THREE.NearestFilter;
      texture.magFilter = THREE.NearestFilter;
      texture.generateMipmaps = false;
      texture.needsUpdate = true;

      const layout = new THREE.Vector3(VAT_WIDTH, source.rowsPerPose, frameCount);
      const original = source.mesh.material;
      const materials = (Array.isArray(original) ? original : [original]).map(material => {
        patchVatMaterial(material, texture, layout);
        return material;
      });

      // Skinning now happens through the texture — drop the per-vertex skin data.
      const geometry = source.mesh.geometry;
      geometry.deleteAttribute('skinIndex');
      geometry.deleteAttribute('skinWeight');
      const frames = new THREE.InstancedBufferAttribute(new Float32Array(this.capacity).fill(REST_FRAME), 1);
      frames.setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute('aVatFrame', frames);

      const mesh = new THREE.InstancedMesh(
        geometry,
        Array.isArray(original) ? materials : materials[0],
        this.capacity
      );
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.count = 0;
      mesh.visible = false;
      // Instances roam the whole park, so a static bounding sphere would be wrong;
      // three draw calls are cheaper than recomputing bounds every frame.
      mesh.frustumCulled = false;
      // Visitors never cast shadows — from the isometric view they are too small
      // to notice, and it keeps the shadow pass static (shadowMap.autoUpdate = false).
      mesh.castShadow = false;
      mesh.receiveShadow = false;

      this.scene.add(mesh);
      layer.parts.push({ mesh, frames, texture, materials });
    }
  }

  private disposeLayer(layer: CrowdLayer): void {
    const disposedTextures = new Set<THREE.Texture>();
    for (const part of layer.parts) {
      this.scene.remove(part.mesh);
      part.mesh.geometry.dispose();
      part.texture.dispose();
      part.materials.forEach(material => {
        Object.values(material).forEach(value => {
          if (value instanceof THREE.Texture && !disposedTextures.has(value)) {
            (value.source.data as { close?: () => void } | null)?.close?.();
            value.dispose();
            disposedTextures.add(value);
          }
        });
        material.dispose();
      });
      part.mesh.dispose();
    }
    layer.parts.length = 0;
  }
}
