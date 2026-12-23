import * as THREE from 'three';
import { isMobile } from '../utils/platform';

const BACKGROUND_FOG_LAYER = 1;

/**
 * Octaves of simplex noise per fog sample (two samples per fragment).
 * The noise only tints the fog by a few percent, so octaves above the second
 * are invisible while each one costs a full 3D simplex evaluation on every
 * fogged pixel. Compile-time constant so the GLSL loop is unrolled.
 */
const FOG_NOISE_OCTAVES = 2;
/** Fog drift speed in noise-time units per second (frame-rate independent). */
const FOG_TIME_SPEED_DESKTOP = 0.432;
const FOG_TIME_SPEED_MOBILE = 0.144;
/** Longest stretch of texture uploads before yielding to the browser during warm-up. */
const WARMUP_SLICE_MS = 8;

function collectSceneTextures(scene: THREE.Scene, into: Set<THREE.Texture>): void {
  scene.traverse(object => {
    const material = (object as THREE.Mesh).material;
    if (!material) return;
    const materials = Array.isArray(material) ? material : [material];
    for (const entry of materials) {
      for (const value of Object.values(entry)) {
        if (value instanceof THREE.Texture) into.add(value);
      }
    }
  });
}

const HEIGHT_FOG_NOISE = `
vec3 mod289(vec3 x){ return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 mod289(vec4 x){ return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 permute(vec4 x){ return mod289(((x*34.0)+1.0)*x); }
vec4 taylorInvSqrt(vec4 r){ return 1.79284291400159 - 0.85373472095314 * r; }

float snoise(vec3 v){
  const vec2 C = vec2(1.0/6.0, 1.0/3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;
  i = mod289(i);
  vec4 p = permute(permute(permute(i.z + vec4(0.0, i1.z, i2.z, 1.0)) + i.y + vec4(0.0, i1.y, i2.y, 1.0)) + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  vec3 ns = C.x * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0)*2.0 + 1.0;
  vec4 s1 = floor(b1)*2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw*sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw*sh.zzww;
  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);
  vec4 norm = taylorInvSqrt(vec4(dot(p0,p0), dot(p1,p1), dot(p2,p2), dot(p3,p3)));
  p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
  vec4 m = max(0.5 - vec4(dot(x0,x0), dot(x1,x1), dot(x2,x2), dot(x3,x3)), 0.0);
  m = m * m;
  return 105.0 * dot(m*m, vec4(dot(p0,x0), dot(p1,x1), dot(p2,x2), dot(p3,x3)));
}

float fbm01(vec3 p) {
  float value = 0.0;
  float amp = 0.5;
  float freq = 1.0;
  for (int i = 0; i < FOG_NOISE_OCTAVES; i++) {
    value += amp * snoise(p * freq);
    freq *= 2.0;
    amp *= 0.5;
  }
  return clamp(value * 0.5 + 0.5, 0.0, 1.0);
}
`;

export class GameRenderer {
  public renderer: THREE.WebGLRenderer;
  private readonly mobile: boolean;
  private readonly fogPatchedMaterials = new WeakSet<THREE.Material>();
  /**
   * One uniform set shared by every fog-patched material: the values are
   * identical for all of them, so updating uTime is a single write per frame
   * instead of a walk over every material.
   */
  private readonly fogUniforms: Record<string, THREE.IUniform>;
  private lastFogTimestamp = 0;

  constructor(container: HTMLElement) {
    const mobile = isMobile();
    this.mobile = mobile;
    this.fogUniforms = {
      uFogRadius: { value: mobile ? 205 : 285 },
      uFogColor: { value: new THREE.Color(0x79819f) },
      uFogTop: { value: mobile ? 7.2 : 8.4 },
      uFogDepth: { value: mobile ? 6.2 : 7.4 },
      uFogOpacity: { value: mobile ? 0.24 : 0.50 },
      uFogExponent: { value: 0.95 },
      uNoiseScale: { value: mobile ? 0.085 : 0.14 },
      uNoiseStrength: { value: mobile ? 0.018 : 0.028 },
      uWindDir: { value: new THREE.Vector2(0.0, 1.0) },
      uWindSpeed: { value: mobile ? 0.16 : 0.23 },
      uVerticalBillow: { value: mobile ? 0.008 : 0.014 },
      uTime: { value: 0 },
    };

    this.renderer = new THREE.WebGLRenderer({
      antialias: !mobile,
      alpha: false,
      powerPreference: 'high-performance',
      stencil: false,
      preserveDrawingBuffer: false,
    });

    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, mobile ? 1.0 : 1.5));
    this.renderer.shadowMap.enabled = !mobile;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = true;
    this.renderer.sortObjects = false;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = mobile ? 1.82 : 1.92;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    container.appendChild(this.renderer.domElement);
  }

  private patchHeightFogMaterial(material: THREE.Material): void {
    if (this.fogPatchedMaterials.has(material)) return;
    if (material instanceof THREE.ShaderMaterial || material instanceof THREE.RawShaderMaterial) return;

    const originalOnBeforeCompile = material.onBeforeCompile;
    const originalCustomProgramCacheKey = material.customProgramCacheKey.bind(material);
    material.onBeforeCompile = (shader, renderer) => {
      originalOnBeforeCompile?.(shader, renderer);

      Object.assign(shader.uniforms, this.fogUniforms);

      shader.vertexShader = `varying vec3 vWorldPos;\n${shader.vertexShader}`;
      shader.vertexShader = shader.vertexShader.replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        #ifdef USE_INSTANCING
          vWorldPos = (modelMatrix * instanceMatrix * vec4(position, 1.0)).xyz;
        #else
          vWorldPos = (modelMatrix * vec4(position, 1.0)).xyz;
        #endif`
      );

      shader.fragmentShader = `
        varying vec3 vWorldPos;
        uniform float uFogRadius;
        uniform vec3 uFogColor;
        uniform float uFogTop;
        uniform float uFogDepth;
        uniform float uFogOpacity;
        uniform float uFogExponent;
        uniform float uNoiseScale;
        uniform float uNoiseStrength;
        uniform vec2 uWindDir;
        uniform float uWindSpeed;
        uniform float uVerticalBillow;
        uniform float uTime;
        #define FOG_NOISE_OCTAVES ${FOG_NOISE_OCTAVES}
        ${HEIGHT_FOG_NOISE}
        ${shader.fragmentShader}
      `;

      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <fog_fragment>',
        `#include <fog_fragment>
        if (vWorldPos.y < uFogTop) {
          vec2 camXZ = cameraPosition.xz;
          vec2 posXZ = vWorldPos.xz;
          float distXZ = distance(camXZ, posXZ);
          if (uFogRadius > 0.0 && distXZ <= uFogRadius) {
            float normalized = clamp((uFogTop - vWorldPos.y) / max(0.0001, uFogDepth), 0.0, 1.0);
              float heightAtten = pow(normalized, uFogExponent);
            if (heightAtten > 0.0) {
              vec3 sampleA = vWorldPos * uNoiseScale;
              vec3 windOffset = vec3(uWindDir.x, 0.0, uWindDir.y) * uWindSpeed * uTime * uNoiseScale;
              windOffset.y += sin(uTime * 0.07 + sampleA.x * 0.45 + sampleA.z * 0.5) * uVerticalBillow;
              sampleA += windOffset;

              vec3 sampleB = vWorldPos * (uNoiseScale * 0.82);
              sampleB += vec3(-uWindDir.y, 0.0, uWindDir.x) * uWindSpeed * 0.6 * uTime * uNoiseScale;
              sampleB.y += sin(uTime * 0.09 + sampleB.x * 0.55 + sampleB.z * 0.62) * (uVerticalBillow * 0.8);

              float noiseMix = mix(fbm01(sampleA), fbm01(sampleB), 0.42);
              float effectiveStrength = uNoiseStrength * 0.025;
              float noiseMod = mix(1.0 - effectiveStrength, 1.0 + effectiveStrength, noiseMix);
              float radiusFactor = 1.0 - smoothstep(uFogRadius * 0.74, uFogRadius, distXZ);
              float distanceBoost = mix(1.0, 1.24, smoothstep(uFogRadius * 0.18, uFogRadius * 0.82, distXZ));
              float groundBoost = mix(1.05, 1.42, pow(normalized, 1.25));
              float fogFactor = clamp(heightAtten * noiseMod * uFogOpacity * radiusFactor * distanceBoost * groundBoost, 0.0, 1.0);
              vec3 fogTint = mix(uFogColor * 0.94, uFogColor * 1.03, smoothstep(0.12, 0.88, noiseMix));
              gl_FragColor.rgb = mix(gl_FragColor.rgb, fogTint, fogFactor);
            }
          }
        }`
      );
    };

    // No per-material component in the key: the patch is identical everywhere,
    // so materials with the same features share one compiled program.
    material.customProgramCacheKey = () => `${originalCustomProgramCacheKey()}|height-fog-v4`;
    material.needsUpdate = true;
    this.fogPatchedMaterials.add(material);
  }

  private patchSceneHeightFog(scene: THREE.Scene): void {
    scene.traverse(object => {
      if (!(object instanceof THREE.Mesh || object instanceof THREE.SkinnedMesh || object instanceof THREE.InstancedMesh)) return;
      if (!object.layers.isEnabled(BACKGROUND_FOG_LAYER)) return;
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      materials.forEach(material => {
        if (material) this.patchHeightFogMaterial(material);
      });
    });
  }

  private updateHeightFog(): void {
    const now = performance.now();
    // Clamp so a background-tab pause doesn't make the fog jump.
    const elapsed = this.lastFogTimestamp === 0 ? 0 : Math.min((now - this.lastFogTimestamp) / 1000, 0.1);
    this.lastFogTimestamp = now;
    const speed = this.mobile ? FOG_TIME_SPEED_MOBILE : FOG_TIME_SPEED_DESKTOP;
    (this.fogUniforms.uTime.value as number) += elapsed * speed;
  }

  public initPostProcessing(): void {
    // Post-processing is intentionally disabled: keep the game render direct.
  }

  public invalidateShadowMap(): void {
    this.renderer.shadowMap.needsUpdate = true;
  }

  public render(scene: THREE.Scene, camera: THREE.Camera): void {
    // Every frame, so a model is patched before its first draw: patching it
    // later would compile its shaders twice (once plain, once with fog).
    // Already-patched materials are skipped, so this is a plain scene walk.
    this.patchSceneHeightFog(scene);
    this.updateHeightFog();
    this.renderer.render(scene, camera);
  }

  /**
   * Compiles every shader the scene needs and uploads its textures ahead of
   * the first visible frame, so none of that lands on a frame the player sees.
   * Shaders compile off the main thread where the driver supports it.
   */
  public async warmUp(
    scene: THREE.Scene,
    camera: THREE.Camera,
    extraTextures: readonly THREE.Texture[] = []
  ): Promise<void> {
    this.patchSceneHeightFog(scene);
    try {
      await this.renderer.compileAsync(scene, camera);
    } catch {
      // Warm-up is opportunistic: anything missed compiles on first use.
    }

    const textures = new Set<THREE.Texture>(extraTextures);
    collectSceneTextures(scene, textures);
    let sliceStart = performance.now();
    for (const texture of textures) {
      if (texture.isRenderTargetTexture || !texture.image) continue;
      this.renderer.initTexture(texture);
      if (performance.now() - sliceStart < WARMUP_SLICE_MS) continue;
      await new Promise<void>(resolve => window.setTimeout(resolve, 0));
      sliceStart = performance.now();
    }
  }

  public scheduleShaderWarmup(scene: THREE.Scene, camera: THREE.Camera): void {
    const warm = () => {
      try {
        this.renderer.compile(scene, camera);
      } catch {
        // Shader warmup is opportunistic; gameplay should never depend on it.
      }
    };
    const win = window as Window & {
      requestIdleCallback?: (callback: IdleRequestCallback, options?: IdleRequestOptions) => number;
    };
    if (win.requestIdleCallback) {
      win.requestIdleCallback(warm, { timeout: this.mobile ? 5000 : 3000 });
      return;
    }
    window.setTimeout(warm, this.mobile ? 3500 : 2200);
  }

  public onWindowResize(): void {
    this.renderer.setSize(window.innerWidth, window.innerHeight);
  }

  public dispose(): void {
    this.renderer.dispose();
  }
}
