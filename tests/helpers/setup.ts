import * as THREE from 'three';
import { vi } from 'vitest';

// jsdom has no 2D canvas. Visitor mood sprites already fall back to a blank
// texture when there is no context; returning null quietly avoids jsdom's
// "not implemented" noise on every call.
HTMLCanvasElement.prototype.getContext = (() => null) as typeof HTMLCanvasElement.prototype.getContext;

// Models and textures are presentation only. The simulation must behave the
// same before they arrive, so in tests they simply never load.
vi.mock('../../src/core/AssetLoader', () => {
  const gameLoadingManager = new THREE.LoadingManager();
  return {
    gameLoadingManager,
    sharedGLTFLoader: { load: () => undefined, loadAsync: () => new Promise(() => undefined) },
    sharedTextureLoader: { load: () => new THREE.Texture() },
    sharedAudioLoader: { load: () => undefined },
    configureTextureTranscoding: () => undefined,
    loadBuildingGLTF: () => undefined,
    preloadBuildingGLTF: () => undefined,
    disposeBuildingGLTFCache: () => undefined,
  };
});
