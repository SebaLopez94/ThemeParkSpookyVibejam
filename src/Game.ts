import * as THREE from 'three';
import { GameLoop } from './core/GameLoop';
import { GameRenderer } from './core/Renderer';
import { GameScene } from './core/Scene';
import { CameraController } from './input/CameraController';
import { MouseController } from './input/MouseController';
import { ChallengeSystem } from './systems/ChallengeSystem';
import { BuildingSystem } from './systems/BuildingSystem';
import { EconomySystem } from './systems/EconomySystem';
import { PathfindingSystem } from './systems/PathfindingSystem';
import { ResearchSystem } from './systems/ResearchSystem';
import { VisitorSystem } from './systems/VisitorSystem';
import { Decoration } from './entities/Decoration';
import { Service } from './entities/Service';
import { Shop } from './entities/Shop';
import { disposeEmojiTextureCache } from './entities/Visitor';
import { GridHelper, GRID_SIZE } from './utils/GridHelper';
import { isMobile } from './utils/platform';
import { EventBus } from './utils/EventBus';
import {
  configureTextureTranscoding,
  disposeBuildingGLTFCache,
  loadBuildingGLTF,
  gameLoadingManager,
  preloadBuildingGLTF,
  sharedAudioLoader
} from './core/AssetLoader';
import { lanternPool } from './utils/LanternPool';
import { getMaintenancePerMinute } from './data/buildingEconomy';
import { INITIAL_UNLOCKED_BUILDINGS } from './data/buildings';
import {
  BUILDING_DISPLAY,
  BuildingDefinition,
  BuildingType,
  ChallengeState,
  DecorationType,
  EconomyState,
  GridPosition,
  PlaceableBuildingKind,
  ResearchNode,
  ResearchState,
  RideType,
  RIDE_SIZES,
  SaveGameData,
  SavedBuildingsData,
  SavedDecorationEntry,
  SavedEconomyData,
  SavedPathEntry,
  SavedRideEntry,
  SavedServiceEntry,
  SavedShopEntry,
  SelectedBuildingInfo,
  ServiceType,
  ShopType
} from './types';

interface AudioTrack {
  audio: THREE.Audio;
  baseVolume: number;
  loop: boolean;
}

interface ConstructionParticle {
  offset: THREE.Vector3;
  velocity: THREE.Vector3;
  scale: number;
  spin: THREE.Vector3;
}

interface ConstructionBurst {
  group: THREE.Group;
  dust: THREE.InstancedMesh;
  dustMaterial: THREE.MeshBasicMaterial;
  dustParticles: ConstructionParticle[];
  elapsed: number;
  duration: number;
}

export interface GameEvents {
  economyUpdate: EconomyState;
  buildingSelected: SelectedBuildingInfo | null;
  buildCancel: void;
  buildingPlaced: BuildingType;
  buildingHovered: SelectedBuildingInfo | null;
  rotationChange: number;
  researchUpdate: ResearchState;
  challengesUpdate: ChallengeState[];
  challengeCompleted: ChallengeState;
  assetsProgress: number;
  /** Fires once when all queued startup assets complete. */
  assetsLoaded: void;
  newThought: import('./types').FeedMessage;
}

export class Game {
  private static readonly SAVE_VERSION = 1;
  private static readonly DEFAULT_ENTRANCE_PATH_COUNT = 14;
  private static readonly DESKTOP_TARGET_FPS = 60;
  private static readonly MOBILE_TARGET_FPS = 30;
  private scene: GameScene;
  private lastHoveredBuildingId: SelectedBuildingInfo['id'] | null = null;
  private renderer: GameRenderer;
  private gameLoop: GameLoop;
  private buildingSystem: BuildingSystem;
  private economySystem: EconomySystem;
  private pathfindingSystem: PathfindingSystem;
  private visitorSystem: VisitorSystem;
  private researchSystem: ResearchSystem;
  private challengeSystem: ChallengeSystem;
  private mouseController: MouseController;
  private cameraController: CameraController;
  private readonly audioListener: THREE.AudioListener;
  private readonly loopTracks: AudioTrack[] = [];
  private readonly windTrack: { audio: THREE.Audio; baseVolume: number; nextTime: number };
  private readonly ambience1Track: { audio: THREE.Audio; baseVolume: number; nextTime: number };
  private readonly ambience2Track: { audio: THREE.Audio; baseVolume: number; nextTime: number };
  private ambience2StartTimer: ReturnType<typeof window.setTimeout> | null = null;
  private readonly assetWarmupTimers: ReturnType<typeof window.setTimeout>[] = [];
  private readonly assetWarmupIdleHandles: number[] = [];
  private readonly warmedAssetPaths = new Set<string>();
  private shaderWarmupScheduled = false;
  private readonly thunderTrack: { audio: THREE.Audio; baseVolume: number; nextTime: number };
  private readonly challengeTrack: { audio: THREE.Audio; baseVolume: number };
  private readonly buildTrack: { audio: THREE.Audio; baseVolume: number };
  private isMuted = false;
  private controlsLocked = false;
  private openingIntro:
    | {
        elapsed: number;
        duration: number;
        fromPosition: THREE.Vector3;
        fromTarget: THREE.Vector3;
        toPosition: THREE.Vector3;
        toTarget: THREE.Vector3;
        onComplete?: () => void;
        lightningFired: boolean;
      }
    | null = null;
  private readonly audioResumeEvents: Array<keyof WindowEventMap> = ['click', 'keydown', 'touchstart', 'touchend', 'pointerdown'];
  private readonly audioResumeHandler = (): void => {
    void this.ensureAudioRunning();
  };

  // Preview group holds both the footprint indicator and the GLB ghost model
  private previewGroup: THREE.Group | null = null;
  private previewFloorMesh: THREE.Mesh | null = null;
  private previewEdges: THREE.LineSegments | null = null;
  private previewModelMeshes: THREE.Mesh[] = [];
  // Persistent materials — created once, never disposed between placements
  // Single shared ghost material for all meshes inside a preview model.
  // Avoids allocating N new MeshBasicMaterial instances every time the
  // building selection changes — one color update hits all meshes at once.
  private readonly previewModelMat = new THREE.MeshBasicMaterial({
    color: 0x00ff88, transparent: true, opacity: 0.55, depthWrite: false,
  });
  private readonly previewGreenMat = new THREE.MeshStandardMaterial({
    color: 0x00ff88, transparent: true, opacity: 0.28,
    emissive: 0x00ff88, emissiveIntensity: 0.15, depthWrite: false
  });
  private readonly previewRedMat = new THREE.MeshStandardMaterial({
    color: 0xff3355, transparent: true, opacity: 0.28,
    emissive: 0xff3355, emissiveIntensity: 0.15, depthWrite: false
  });
  private readonly previewEdgeGreenMat = new THREE.LineBasicMaterial({ color: 0x00ff88 });
  private readonly previewEdgeRedMat  = new THREE.LineBasicMaterial({ color: 0xff3355 });
  private previewWidth = 1;
  private previewHeight = 1;
  private readonly constructionBursts: ConstructionBurst[] = [];
  private readonly constructionDustGeo = new THREE.SphereGeometry(1, 6, 4);
  private readonly constructionMatrixObject = new THREE.Object3D();

  private static readonly MODEL_PATHS: Partial<Record<string, string>> = {
    [RideType.CAROUSEL]:         '/models/carusel.glb',
    [RideType.FERRIS_WHEEL]:     '/models/noria.glb',
    [RideType.ROLLER_COASTER]:   '/models/rusa.glb',
    [RideType.HAUNTED_HOUSE]:    '/models/house.glb',
    [RideType.PIRATE_SHIP]:      '/models/pirate_ship.glb',
    [RideType.KRAKEN_RIDE]:      '/models/kraken.glb',
    [RideType.INFERNAL_TOWER]:   '/models/infernal_tower.glb',
    [ShopType.FOOD_STALL]:       '/models/food.glb',
    [ShopType.DRINK_STAND]:      '/models/drinks.glb',
    [ShopType.GIFT_SHOP]:        '/models/gift.glb',
    [ServiceType.RESTROOM]:      '/models/wc.glb',
    [DecorationType.SKELETON_DECORATION]: '/models/skeleton_decoration.glb',
    [DecorationType.FRANKENSTEIN_DECORATION]: '/models/frankenstein_decoration.glb',
    [DecorationType.LANTERN]: '/models/lantern.glb',
    [DecorationType.TRASH_CUBE]: '/models/trash_cube.glb',
    [DecorationType.SPOOKY_TREE]: '/models/tree.glb',
    [DecorationType.PUMPKIN]: '/models/pumpkin.glb',
  };

  private static readonly PREVIEW_TARGET_SIZES: Partial<Record<string, number>> = {
    [RideType.CAROUSEL]: GRID_SIZE * 2 * 0.9,
    [RideType.FERRIS_WHEEL]: GRID_SIZE * 3 * 0.68,
    [RideType.ROLLER_COASTER]: GRID_SIZE * 4 * 0.66,
    [RideType.HAUNTED_HOUSE]: GRID_SIZE * 3 * 0.65,
    [RideType.PIRATE_SHIP]: GRID_SIZE * 3 * 0.72,
    [RideType.KRAKEN_RIDE]: GRID_SIZE * 3 * 0.74,
    [RideType.INFERNAL_TOWER]: GRID_SIZE * 3 * 0.68,
    [DecorationType.SPOOKY_TREE]: GRID_SIZE * 1.35,
    [DecorationType.STONE]: GRID_SIZE * 0.9,
    [DecorationType.PUMPKIN]: GRID_SIZE * 0.7,
    [DecorationType.SKELETON_DECORATION]: GRID_SIZE * 0.95,
    [DecorationType.FRANKENSTEIN_DECORATION]: GRID_SIZE * 1.0,
    [DecorationType.LANTERN]: GRID_SIZE * 1.0,
    [DecorationType.TRASH_CUBE]: GRID_SIZE * 0.82,
  };

  private hoveredGridPosition: GridPosition | null = null;
  private selectedBuilding: BuildingDefinition | null = null;
  /** Timestamp after which hover tooltips are allowed again (suppressed post-placement). */
  private _hoverAllowedAt = 0;
  /** Last grid cell placed during a path drag — used to fill gaps on mobile. */
  private movingBuilding: SelectedBuildingInfo | null = null;
  private buildRotation = 0;
  private ratingUpdateTimer = 0;
  private maintenanceUpdateTimer = 0;
  private challengeRewardTimer = 0;
  private readonly challengeRewardQueue: string[] = [];
  private readonly RATING_UPDATE_INTERVAL = 1;
  private readonly MAINTENANCE_UPDATE_INTERVAL = 20;
  private readonly CHALLENGE_REWARD_SPACING = 4.25;
  /**
   * Shadow map throttle — re-render shadow map every N frames instead of every frame.
   * The shadow camera still follows the player camera each frame (updateShadowFrustum),
   * so 1-frame-old shadows are indistinguishable at 60fps.
   * Building changes call renderer.invalidateShadowMap() for an immediate update.
   */
  private shadowFrameCounter = 0;
  private static readonly SHADOW_EVERY_N_FRAMES = 2;

  /** Reused every frame — avoids allocating a new object literal on every update tick. */
  private readonly simulationEntities = {
    rides: [] as ReturnType<BuildingSystem['getRides']>,
    shops: [] as ReturnType<BuildingSystem['getShops']>,
    services: [] as ReturnType<BuildingSystem['getServices']>,
    decorations: [] as ReturnType<BuildingSystem['getDecorations']>,
    getLocalDecorationBonus: (pos: GridPosition) => {
      void pos;
      return 0;
    },
    getLocalHygieneBonus: (pos: GridPosition) => {
      void pos;
      return 0;
    },
    isOpen: false,
    ticketPrice: 0,
    parkRating: 0,
  };

  // Selection highlight (shown when BuildingPanel is open).
  // Group + meshes are created once on first use and reused thereafter —
  // only their geometry data and position get updated on each selection.
  private selectionHighlight: THREE.Group | null = null;
  private selectionHighlightFill: THREE.Mesh | null = null;
  private selectionHighlightEdge: THREE.LineSegments | null = null;
  private selectionHighlightTime = 0;
  private readonly selectionFillMat = new THREE.MeshBasicMaterial({
    color: 0xfbbf24,
    transparent: true,
    opacity: 0.22,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
    side: THREE.DoubleSide
  });
  private readonly selectionEdgeMat = new THREE.LineBasicMaterial({ color: 0xfbbf24, depthWrite: false });

  // UI throttle — emit economyUpdate to React at most every 200 ms (≈5 fps)
  // instead of on every economy mutation (which can fire at 60 fps).
  private economyUiAccumulator = 0;
  private pendingEconomyState: EconomyState | null = null;
  private static readonly ECONOMY_UI_INTERVAL = 0.2;

  // Happiness-crash park event
  private happinessHistory: number[] = [];
  private happinessCrashCooldown = 0;
  private static readonly HAPPINESS_HISTORY_SIZE  = 10; // last 10 rating ticks (~10 s)
  private static readonly HAPPINESS_CRASH_DELTA   = 12; // drop in points to trigger
  private static readonly HAPPINESS_CRASH_COOLDOWN = 60; // seconds between events

  public readonly events = new EventBus<GameEvents>();

  /** True once the first assetsLoaded has fired, to suppress repeated fires. */
  private assetsReadyFired = false;

  /** Unsubscribe handles — called in dispose() to prevent listener leaks on restart. */
  private unsubscribeEconomy: (() => void) | null = null;
  private unsubscribeResearch: (() => void) | null = null;
  private unsubscribeChallenges: (() => void) | null = null;

  private resizeHandler = (): void => {
    this.scene.onWindowResize();
    this.renderer.onWindowResize();
  };

  constructor(container: HTMLElement) {
    this.renderer = new GameRenderer(container);
    configureTextureTranscoding(this.renderer.renderer);

    this.scene = new GameScene();
    // Init lantern pool immediately after scene so all 20 PointLights are added
    // before the first render — shader compiles once at startup, never again.
    lanternPool.init(this.scene.scene);
    // Frame-rate targets: ~30 fps on mobile, ~60 fps on desktop. Without a
    // desktop target a 144/240 Hz monitor renders 2-4x the frames a management
    // game needs, which is pure GPU/CPU load. Gameplay is unaffected: all
    // motion uses deltaTime.
    this.gameLoop = new GameLoop(
      deltaTime => this.update(deltaTime),
      () => this.render(),
      isMobile() ? Game.MOBILE_TARGET_FPS : Game.DESKTOP_TARGET_FPS
    );

    this.pathfindingSystem = new PathfindingSystem();
    this.buildingSystem = new BuildingSystem(this.scene.scene, this.pathfindingSystem);
    this.economySystem = new EconomySystem();
    this.visitorSystem = new VisitorSystem(this.scene.scene, this.pathfindingSystem);
    this.researchSystem = new ResearchSystem();
    this.challengeSystem = new ChallengeSystem();

    this.visitorSystem.onVisitorSpawn = () => this.economySystem.addVisitor();
    this.visitorSystem.onVisitorRestoreSpawn = () => this.economySystem.addRestoredVisitor();
    this.visitorSystem.onVisitorLeave = () => this.economySystem.removeVisitor();
    this.visitorSystem.onVisitorSpend = amount => this.economySystem.addMoney(amount);
    this.visitorSystem.onVisitorThought = thought => this.events.emit('newThought', thought);
    this.visitorSystem.onParkWideEvent = event => this.events.emit('newThought', event);

    // Wire up stable function references for simulationEntities — set once, reused every frame.
    this.simulationEntities.getLocalDecorationBonus = pos => this.buildingSystem.getLocalDecorationBonus(pos);
    this.simulationEntities.getLocalHygieneBonus = pos => this.buildingSystem.getLocalHygieneBonus(pos);

    this.mouseController = new MouseController(this.scene.camera, this.renderer.renderer.domElement);
    this.cameraController = new CameraController(this.scene.camera);

    this.audioListener = new THREE.AudioListener();
    this.scene.camera.add(this.audioListener);

    const makeAudio = () => new THREE.Audio(this.audioListener);
    this.loopTracks = [
      { audio: makeAudio(), baseVolume: 0.105, loop: true }, // background music
      { audio: makeAudio(), baseVolume: 0.04, loop: true },  // night ambience
      { audio: makeAudio(), baseVolume: 0.06, loop: true }, // rain ambience
    ];
    this.windTrack    = { audio: makeAudio(), baseVolume: 0.06, nextTime: Math.random() * 15 + 10 };
    this.ambience1Track = { audio: makeAudio(), baseVolume: 0.09, nextTime: Math.random() * 10 + 12 };
    this.ambience2Track = { audio: makeAudio(), baseVolume: 0.02, nextTime: Math.random() * 14 + 20 };
    this.thunderTrack = { audio: makeAudio(), baseVolume: 0.105, nextTime: Math.random() * 16 + 18 };
    this.challengeTrack = { audio: makeAudio(), baseVolume: 0.14 };
    this.buildTrack = { audio: makeAudio(), baseVolume: 0.16 };
    this.loadAudio();

    this.setupMouseControls();
    this.setupWindowResize();
    this.setupAudioResume();
    this.initializeEntrance();

    // Store unsubscribe handles so dispose() can cleanly detach listeners.
    // Without this, repeated Game instantiation (hot-reload / React StrictMode)
    // accumulates stale callbacks inside the system instances.
    // Store the latest snapshot — the update loop emits it to React at a
    // throttled rate (ECONOMY_UI_INTERVAL) to avoid 60-fps React re-renders.
    this.unsubscribeEconomy   = this.economySystem.subscribe(state => { this.pendingEconomyState = state; });
    this.unsubscribeResearch  = this.researchSystem.subscribe(state => {
      this.scheduleAssetWarmup(state.unlocked);
      this.events.emit('researchUpdate', state);
    });
    this.unsubscribeChallenges = this.challengeSystem.subscribe(state => this.events.emit('challengesUpdate', state));

    gameLoadingManager.onStart = () => {
      this.events.emit('assetsProgress', 0);
    };
    gameLoadingManager.onProgress = (_url, itemsLoaded, itemsTotal) => {
      const progress = itemsTotal > 0 ? Math.min(1, itemsLoaded / itemsTotal) : 0;
      this.events.emit('assetsProgress', progress);
    };

    // Fire assetsLoaded once when all queued startup assets drain.
    // Subsequent fires (e.g. late visitor loads) are suppressed via the flag.
    gameLoadingManager.onLoad = () => {
      if (this.assetsReadyFired) return;
      this.assetsReadyFired = true;
      this.events.emit('assetsProgress', 1);
      this.events.emit('assetsLoaded', undefined as void);
    };

  }

  private initializeEntrance(): void {
    // Extend the path further into the park instead of just the edge
    for (let z = 18; z <= 24; z++) {
      this.buildingSystem.placePath({ x: 12, z });
      this.buildingSystem.placePath({ x: 13, z });
    }
    this.visitorSystem.setEntrancePosition({ x: 12, z: 24 });
    this.renderer.invalidateShadowMap();
  }

  private scheduleAssetWarmup(unlockedKinds: PlaceableBuildingKind[] = INITIAL_UNLOCKED_BUILDINGS): void {
    const unlockedPaths = unlockedKinds
      .map(kind => Game.MODEL_PATHS[kind])
      .filter((path): path is string => Boolean(path));
    const paths = Array.from(new Set(unlockedPaths));

    const startDelay = isMobile() ? 6500 : 4200;
    const stepDelay = isMobile() ? 1400 : 800;
    paths.forEach((path, index) => this.scheduleIdleAssetWarmup(path, startDelay + index * stepDelay));
  }

  private scheduleIdleAssetWarmup(path: string, delayMs: number): void {
    if (this.warmedAssetPaths.has(path)) return;
    this.warmedAssetPaths.add(path);

    const timer = window.setTimeout(() => {
      const timerIndex = this.assetWarmupTimers.indexOf(timer);
      if (timerIndex !== -1) this.assetWarmupTimers.splice(timerIndex, 1);

      const win = window as Window & {
        requestIdleCallback?: (callback: IdleRequestCallback, options?: IdleRequestOptions) => number;
        cancelIdleCallback?: (handle: number) => void;
      };
      const warm = () => {
        preloadBuildingGLTF(path);
      };

      if (win.requestIdleCallback) {
        const handle = win.requestIdleCallback(() => {
          const index = this.assetWarmupIdleHandles.indexOf(handle);
          if (index !== -1) this.assetWarmupIdleHandles.splice(index, 1);
          warm();
        }, { timeout: isMobile() ? 5000 : 3000 });
        this.assetWarmupIdleHandles.push(handle);
        return;
      }

      warm();
    }, delayMs);
    this.assetWarmupTimers.push(timer);
  }

  private loadAudio(): void {
    const filePaths = ['/audio/main_song.mp3', '/audio/night.mp3', '/audio/rain.mp3'];

    filePaths.forEach((path, i) => {
      const track = this.loopTracks[i];
      sharedAudioLoader.load(path, buffer => {
        track.audio.setBuffer(buffer);
        track.audio.setLoop(true);
        track.audio.setVolume(this.isMuted ? 0 : track.baseVolume);
        if (this.audioListener.context.state === 'running') {
          track.audio.play();
        }
      });
    });

    const loadOneShot = (path: string, track: { audio: THREE.Audio; baseVolume: number }) => {
      sharedAudioLoader.load(path, buffer => {
        track.audio.setBuffer(buffer);
        track.audio.setLoop(false);
        track.audio.setVolume(this.isMuted ? 0 : track.baseVolume);
      });
    };

    const playAmbience2Delayed = () => {
      if (this.ambience2StartTimer) window.clearTimeout(this.ambience2StartTimer);
      this.ambience2StartTimer = window.setTimeout(() => {
        this.ambience2StartTimer = null;
        if (
          !this.isMuted &&
          this.ambience2Track.audio.buffer &&
          !this.ambience2Track.audio.isPlaying &&
          this.audioListener.context.state === 'running'
        ) {
          this.ambience2Track.audio.play();
        }
      }, 15000);
    };

    const loadLoop = (path: string, track: { audio: THREE.Audio; baseVolume: number }, delayedStart = false) => {
      sharedAudioLoader.load(path, buffer => {
        track.audio.setBuffer(buffer);
        track.audio.setLoop(true);
        track.audio.setVolume(this.isMuted ? 0 : track.baseVolume);
        if (delayedStart) {
          if (this.audioListener.context.state === 'running') playAmbience2Delayed();
        } else if (this.audioListener.context.state === 'running') {
          track.audio.play();
        }
      });
    };

    loadOneShot('/audio/wind.mp3', this.windTrack);
    loadOneShot('/audio/ambience1.mp3', this.ambience1Track);
    loadLoop('/audio/ambience2.mp3', this.ambience2Track, true);
    loadOneShot('/audio/thunder.mp3', this.thunderTrack);
    loadOneShot('/audio/challenges.mp3', this.challengeTrack);
    loadOneShot('/audio/build.mp3', this.buildTrack);
  }

  public setMuted(muted: boolean): void {
    this.isMuted = muted;

    for (const track of this.loopTracks) {
      track.audio.setVolume(muted ? 0 : track.baseVolume);
    }
    for (const oneShot of [this.windTrack, this.ambience1Track, this.ambience2Track, this.thunderTrack]) {
      oneShot.audio.setVolume(muted ? 0 : oneShot.baseVolume);
    }
    for (const oneShot of [this.challengeTrack, this.buildTrack]) {
      oneShot.audio.setVolume(muted ? 0 : oneShot.baseVolume);
    }

    if (!muted) void this.ensureAudioRunning();
  }

  private async ensureAudioRunning(): Promise<void> {
    const ctx = this.audioListener.context;
    if (ctx.state !== 'running') {
      try { await ctx.resume(); } catch { return; }
    }

    if (this.isMuted) return;

    const tryStart = (audio: THREE.Audio): void => {
      if (!audio.buffer || audio.isPlaying) return;
      try { audio.play(); } catch { /* mobile may reject before next gesture */ }
    };

    for (const track of this.loopTracks) tryStart(track.audio);
    if (this.ambience2Track.audio.buffer && !this.ambience2Track.audio.isPlaying && !this.ambience2StartTimer) {
      this.ambience2StartTimer = window.setTimeout(() => {
        this.ambience2StartTimer = null;
        if (!this.isMuted && this.ambience2Track.audio.buffer && !this.ambience2Track.audio.isPlaying) {
          try { this.ambience2Track.audio.play(); } catch { /* ignored */ }
        }
      }, 15000);
    }

    const allLoopReady = this.loopTracks.every(t => !t.audio.buffer || t.audio.isPlaying);
    if (allLoopReady) this.teardownAudioResume();
  }

  private tickOneShotAudio(
    track: { audio: THREE.Audio; nextTime: number },
    deltaTime: number,
    [minInterval, spread]: [number, number]
  ): void {
    if (!track.audio.buffer || this.isMuted) return;
    track.nextTime -= deltaTime;
    if (track.nextTime <= 0) {
      if (!track.audio.isPlaying && this.audioListener.context.state === 'running') {
        track.audio.play();
      }
      track.nextTime = minInterval + Math.random() * spread;
    }
  }

  private playInstantOneShot(track: { audio: THREE.Audio }): void {
    if (this.isMuted || !track.audio.buffer || this.audioListener.context.state !== 'running') return;
    if (track.audio.isPlaying) {
      track.audio.stop();
    }
    track.audio.play();
  }

  private setupAudioResume(): void {
    this.audioResumeEvents.forEach(ev => {
      window.addEventListener(ev, this.audioResumeHandler, { capture: true });
      this.renderer.renderer.domElement.addEventListener(ev, this.audioResumeHandler, { capture: true });
    });
  }

  private teardownAudioResume(): void {
    this.audioResumeEvents.forEach(ev => {
      window.removeEventListener(ev, this.audioResumeHandler, { capture: true });
      this.renderer.renderer.domElement.removeEventListener(ev, this.audioResumeHandler, { capture: true });
    });
  }

  private setupMouseControls(): void {
    this.mouseController.onCameraMove = delta => {
      if (!this.controlsLocked) this.cameraController.pan(delta);
    };
    this.mouseController.onCameraZoom = delta => {
      if (!this.controlsLocked) this.cameraController.zoom(delta);
    };
    this.mouseController.onCameraRotate = angleDelta => {
      if (!this.controlsLocked) this.cameraController.rotate(angleDelta);
    };
    this.mouseController.onRightClick = () => {
      if (this.controlsLocked) return true;
      if (!this.selectedBuilding) return false;
      this.cancelBuildMode();
      this.events.emit('buildCancel', undefined as void);
      return true;
    };
    this.mouseController.onGridHover = position => {
      if (this.controlsLocked) return;
      this.hoveredGridPosition = position;
      this.updatePreview();
      if (!this.selectedBuilding && Date.now() >= this._hoverAllowedAt) {
        this.emitBuildingHovered(position ? this.buildingInfoAtCell(position) : null);
      }
    };
    this.mouseController.onGridClick = position => {
      if (!this.controlsLocked) this.handleGridClick(position);
    };
    this.mouseController.onGridDrag = position => {
      if (this.controlsLocked) return;
      if (
        this.selectedBuilding?.type === BuildingType.PATH ||
        this.selectedBuilding?.type === BuildingType.DELETE
      ) {
        this.handleGridClick(position);
      }
    };
    this.mouseController.onBuildTouchRelease = position => {
      if (!this.controlsLocked) this.handleMobileBuildTouchRelease(position);
    };
  }

  private keyHandler = (event: KeyboardEvent): void => {
    if (this.controlsLocked) return;
    if ((event.key === 'r' || event.key === 'R') && this.selectedBuilding) {
      this.rotateBuild(1);
    }
    if (event.key === 'z' || event.key === 'Z') {
      this.cameraController.rotate(-Math.PI / 4);
    }
    if (event.key === 'x' || event.key === 'X') {
      this.cameraController.rotate(Math.PI / 4);
    }
  };

  private rotateBuild(direction: number): void {
    this.buildRotation = (this.buildRotation + direction * Math.PI / 2 + Math.PI * 2) % (Math.PI * 2);
    this.events.emit('rotationChange', Math.round(this.buildRotation * 180 / Math.PI));
    this.updatePreview();
  }

  /** Rotate the active placement preview by 90° clockwise. Safe to call from UI. */
  public rotateBuilding(): void {
    if (this.selectedBuilding) this.rotateBuild(1);
  }

  private setupWindowResize(): void {
    window.addEventListener('resize', this.resizeHandler);
    window.addEventListener('keydown', this.keyHandler);
  }

  private handleGridClick(position: GridPosition): void {
    if (this.selectedBuilding) {
      if (this.selectedBuilding.type === BuildingType.DELETE) {
        this.deleteBuilding(position);
      } else {
        this.placeBuilding(position);
      }
      return;
    }

    const result = this.buildingSystem.getBuildingAtCell(position);
    if (!result) {
      this.deselectBuilding();
      this.events.emit('buildingSelected', null);
      return;
    }

    if ('ride' in result) {
      const { id, rideType, price, cost, position: buildingPosition, quality, valueScore, funFactor, capacity } = result.ride.data;
      const display = BUILDING_DISPLAY[rideType];
      const size = RIDE_SIZES[rideType];
      this.showSelectionHighlight(buildingPosition, size.width, size.height);
      this.events.emit('buildingSelected', {
        id,
        buildingType: BuildingType.RIDE,
        subType: rideType,
        name: display.name,
        icon: display.icon,
        position: buildingPosition,
        currentPrice: price,
        buildCost: cost,
        rotationY: result.ride.mesh.rotation.y,
        quality,
        valueScore,
        maintenancePerMinute: getMaintenancePerMinute(BuildingType.RIDE, rideType),
        effectSummary: `Joy +${funFactor}`,
        statBars: Game.rideStatBars(funFactor),
        capacity,
        activeRiders: result.ride.data.ridersCount
      });
      return;
    }

    if ('shop' in result) {
      const { id, shopType, price, cost, position: buildingPosition, quality, valueScore, satisfactionEffects } = result.shop.data;
      const display = BUILDING_DISPLAY[shopType];
      const effectSummary = Object.entries(satisfactionEffects)
        .map(([need, value]) => `${need} +${value}`)
        .join(', ');
      this.showSelectionHighlight(buildingPosition, 1, 1);
      this.events.emit('buildingSelected', {
        id,
        buildingType: BuildingType.SHOP,
        subType: shopType,
        name: display.name,
        icon: display.icon,
        position: buildingPosition,
        currentPrice: price,
        buildCost: cost,
        rotationY: result.shop.mesh.rotation.y,
        quality,
        valueScore,
        maintenancePerMinute: getMaintenancePerMinute(BuildingType.SHOP, shopType),
        effectSummary,
        statBars: Game.shopStatBars(satisfactionEffects as Record<string, number>)
      });
      return;
    }

    if ('service' in result) {
      const { id, serviceType, price, cost, position: buildingPosition, quality, valueScore, satisfactionEffects } = result.service.data;
      const display = BUILDING_DISPLAY[serviceType];
      const effectSummary = Object.entries(satisfactionEffects)
        .map(([need, value]) => `${need} +${value}`)
        .join(', ');
      this.showSelectionHighlight(buildingPosition, 1, 1);
      this.events.emit('buildingSelected', {
        id,
        buildingType: BuildingType.SERVICE,
        subType: serviceType,
        name: display.name,
        icon: display.icon,
        position: buildingPosition,
        currentPrice: price,
        buildCost: cost,
        rotationY: result.service.mesh.rotation.y,
        quality,
        valueScore,
        maintenancePerMinute: getMaintenancePerMinute(BuildingType.SERVICE, serviceType),
        effectSummary,
        statBars: Game.shopStatBars(satisfactionEffects as Record<string, number>)
      });
      return;
    }

    const { id, decorationType, cost, position: buildingPosition, quality, valueScore, appealBonus, appealRadius, hygieneBonus, hygieneRadius } = result.decoration.data;
    const display = BUILDING_DISPLAY[decorationType];
    const effectSummary = hygieneBonus
      ? `Appeal +${appealBonus}, hygiene +${hygieneBonus}`
      : `Appeal +${appealBonus} within ${appealRadius} tiles`;
    this.showSelectionHighlight(buildingPosition, 1, 1);
    this.events.emit('buildingSelected', {
      id,
      buildingType: BuildingType.DECORATION,
      subType: decorationType,
      name: display.name,
      icon: display.icon,
      position: buildingPosition,
      currentPrice: null,
      buildCost: cost,
      rotationY: result.decoration.mesh.rotation.y,
      quality,
      valueScore,
      maintenancePerMinute: getMaintenancePerMinute(BuildingType.DECORATION, decorationType),
      effectSummary: hygieneRadius ? `${effectSummary} within ${hygieneRadius} tiles` : effectSummary,
      statBars: Game.decorationStatBars(appealBonus, hygieneBonus)
    });
  }

  // ── Stat-bar helpers ──────────────────────────────────────────────────────
  /** Normalize a raw value to 1-10 dots. */
  private static dots(value: number, max: number): number {
    return Math.max(1, Math.min(10, Math.round(value / max * 10)));
  }

  private static rideStatBars(funFactor: number): SelectedBuildingInfo['statBars'] {
    return [{ label: 'FUN', filled: Game.dots(funFactor, 56) }];
  }

  private static shopStatBars(effects: Partial<Record<string, number>>): SelectedBuildingInfo['statBars'] {
    const MAX: Record<string, number> = { hunger: 50, thirst: 50, fun: 15, hygiene: 60 };
    const LABEL: Record<string, string> = { hunger: 'HUNGER', thirst: 'THIRST', fun: 'FUN', hygiene: 'HYGIENE' };
    return Object.entries(effects).map(([need, val]) => ({
      label: LABEL[need] ?? need.toUpperCase(),
      filled: Game.dots(val ?? 0, MAX[need] ?? 100),
    }));
  }

  private static decorationStatBars(
    appealBonus: number, hygieneBonus?: number
  ): SelectedBuildingInfo['statBars'] {
    const bars: SelectedBuildingInfo['statBars'] = [
      { label: 'APPEAL', filled: Game.dots(appealBonus, 8) },
    ];
    if (hygieneBonus) bars.push({ label: 'HYGIENE', filled: Game.dots(hygieneBonus, 20) });
    return bars;
  }

  /** Returns building info at a grid cell without side-effects (no highlight, no selection). */
  /**
   * Emits `buildingHovered` only when the hovered building changes. Grid hover
   * fires on every mouse move, and each emit re-renders the React UI.
   */
  private emitBuildingHovered(info: SelectedBuildingInfo | null): void {
    const id = info?.id ?? null;
    if (id === this.lastHoveredBuildingId) return;
    this.lastHoveredBuildingId = id;
    this.events.emit('buildingHovered', info);
  }

  private buildingInfoAtCell(position: GridPosition): SelectedBuildingInfo | null {
    const result = this.buildingSystem.getBuildingAtCell(position);
    if (!result) return null;

    if ('ride' in result) {
      const { id, rideType, price, cost, position: p, quality, valueScore, funFactor, capacity, queue } = result.ride.data;
      const display = BUILDING_DISPLAY[rideType];
      return { id, buildingType: BuildingType.RIDE, subType: rideType, name: display.name, icon: display.icon,
        position: p, currentPrice: price, buildCost: cost, rotationY: result.ride.mesh.rotation.y,
        quality, valueScore, maintenancePerMinute: getMaintenancePerMinute(BuildingType.RIDE, rideType),
        effectSummary: `Joy +${funFactor}`, statBars: Game.rideStatBars(funFactor), capacity,
        activeRiders: result.ride.data.ridersCount };
    }
    if ('shop' in result) {
      const { id, shopType, price, cost, position: p, quality, valueScore, satisfactionEffects } = result.shop.data;
      const display = BUILDING_DISPLAY[shopType];
      const effectSummary = Object.entries(satisfactionEffects).map(([n, v]) => `${n} +${v}`).join(', ');
      return { id, buildingType: BuildingType.SHOP, subType: shopType, name: display.name, icon: display.icon,
        position: p, currentPrice: price, buildCost: cost, rotationY: result.shop.mesh.rotation.y,
        quality, valueScore, maintenancePerMinute: getMaintenancePerMinute(BuildingType.SHOP, shopType),
        effectSummary, statBars: Game.shopStatBars(satisfactionEffects as Record<string, number>) };
    }
    if ('service' in result) {
      const { id, serviceType, price, cost, position: p, quality, valueScore, satisfactionEffects } = result.service.data;
      const display = BUILDING_DISPLAY[serviceType];
      const effectSummary = Object.entries(satisfactionEffects).map(([n, v]) => `${n} +${v}`).join(', ');
      return { id, buildingType: BuildingType.SERVICE, subType: serviceType, name: display.name, icon: display.icon,
        position: p, currentPrice: price, buildCost: cost, rotationY: result.service.mesh.rotation.y,
        quality, valueScore, maintenancePerMinute: getMaintenancePerMinute(BuildingType.SERVICE, serviceType),
        effectSummary, statBars: Game.shopStatBars(satisfactionEffects as Record<string, number>) };
    }
    const { id, decorationType, cost, position: p, quality, valueScore, appealBonus, appealRadius, hygieneBonus, hygieneRadius } = result.decoration.data;
    const display = BUILDING_DISPLAY[decorationType];
    const base = hygieneBonus ? `Appeal +${appealBonus}, hygiene +${hygieneBonus}` : `Appeal +${appealBonus} within ${appealRadius} tiles`;
    return { id, buildingType: BuildingType.DECORATION, subType: decorationType, name: display.name, icon: display.icon,
      position: p, currentPrice: null, buildCost: cost, rotationY: result.decoration.mesh.rotation.y,
      quality, valueScore, maintenancePerMinute: getMaintenancePerMinute(BuildingType.DECORATION, decorationType),
      effectSummary: hygieneRadius ? `${base} within ${hygieneRadius} tiles` : base,
      statBars: Game.decorationStatBars(appealBonus, hygieneBonus) };
  }

  private placeBuilding(position: GridPosition): void {
    if (!this.selectedBuilding) return;

    const canPlace = this.buildingSystem.canPlaceBuilding(
      position,
      this.selectedBuilding.type,
      this.selectedBuilding.subType as PlaceableBuildingKind | undefined
    );

    if (!canPlace || !this.economySystem.canAfford(this.selectedBuilding.cost)) return;

    let success = false;

    switch (this.selectedBuilding.type) {
      case BuildingType.PATH:
        success = this.buildingSystem.placePath(position) !== null;
        break;
      case BuildingType.RIDE:
        success = this.placeTypedBuilding(this.selectedBuilding.subType as RideType, type => this.buildingSystem.placeRide(position, type));
        break;
      case BuildingType.SHOP:
        success = this.placeTypedBuilding(this.selectedBuilding.subType as ShopType, type => this.buildingSystem.placeShop(position, type));
        break;
      case BuildingType.SERVICE:
        success = this.placeTypedBuilding(this.selectedBuilding.subType as ServiceType, type => this.buildingSystem.placeService(position, type));
        break;
      case BuildingType.DECORATION:
        success = this.placeTypedBuilding(this.selectedBuilding.subType as DecorationType, type => this.buildingSystem.placeDecoration(position, type));
        break;
    }

    if (success) {
      this.renderer.invalidateShadowMap();
      const placedType = this.selectedBuilding.type;
      const placedSubType = this.selectedBuilding.subType as PlaceableBuildingKind | undefined;
      this.spawnConstructionBurst(position, placedType, placedSubType);
      this.playInstantOneShot(this.buildTrack);
      // Suppress hover tooltip briefly so it doesn't pop on the just-placed building
      this._hoverAllowedAt = Date.now() + 700;
      this.emitBuildingHovered(null);
      if (this.movingBuilding) {
        this.movingBuilding = null;
        if (placedType !== BuildingType.PATH) {
          this.events.emit('buildingPlaced', placedType);
        }
        return;
      }
      this.economySystem.spendMoney(this.selectedBuilding.cost);
      if (placedType !== BuildingType.PATH) {
        this.events.emit('buildingPlaced', placedType);
      }
    }
  }

  private canPlaceSelectedBuildingAt(position: GridPosition): boolean {
    if (!this.selectedBuilding || this.selectedBuilding.type === BuildingType.DELETE) return false;

    return this.buildingSystem.canPlaceBuilding(
      position,
      this.selectedBuilding.type,
      this.selectedBuilding.subType as PlaceableBuildingKind | undefined
    ) && this.economySystem.canAfford(this.selectedBuilding.cost);
  }

  private handleMobileBuildTouchRelease(position: GridPosition): void {
    if (!this.selectedBuilding || this.selectedBuilding.type === BuildingType.PATH) return;

    this.hoveredGridPosition = position;
    this.updatePreview();
    if (!this.canPlaceSelectedBuildingAt(position)) return;

    this.placeBuilding(position);
    this.updatePreview();
  }

  private placeTypedBuilding<T extends PlaceableBuildingKind>(
    type: T,
    place: (kind: T) => { mesh: THREE.Object3D; data?: { type?: BuildingType } } | null
  ): boolean {
    const placed = place(type);
    if (!placed) return false;
    placed.mesh.rotation.y = this.buildRotation;
    if (placed.data?.type === BuildingType.DECORATION) {
      this.buildingSystem.refreshDecorationVisual(placed as Decoration);
    } else if (placed.data?.type === BuildingType.SHOP || placed.data?.type === BuildingType.SERVICE) {
      this.buildingSystem.refreshStaticBuildingVisual(placed as Shop | Service);
    }
    return true;
  }

  public deleteBuilding(position: GridPosition): void {
    const result = this.buildingSystem.getBuildingAtCell(position);
    let cost = 0;
    if (result) {
      if ('ride' in result) cost = result.ride.data.cost;
      if ('shop' in result) cost = result.shop.data.cost;
      if ('service' in result) cost = result.service.data.cost;
      if ('decoration' in result) cost = result.decoration.data.cost;
    }

    if (!this.buildingSystem.removeBuilding(position)) return;

    this.renderer.invalidateShadowMap();
    const refund = cost <= 0 ? 0 : Math.floor(cost * 0.5);
    if (refund > 0) {
      this.economySystem.addMoney(refund);
      this.showFloatingText(`+$${refund}`, position, '#22c55e');
    }
    this.hideSelectionHighlight();
    this.events.emit('buildingSelected', null);
  }

  private showFloatingText(text: string, gridPos: GridPosition, color: string): void {
    const worldPos = GridHelper.gridToWorld(gridPos);
    const vector = new THREE.Vector3(worldPos.x, 2, worldPos.z);
    vector.project(this.scene.camera);

    const x = (vector.x * 0.5 + 0.5) * window.innerWidth;
    const y = (-(vector.y * 0.5) + 0.5) * window.innerHeight;

    const element = document.createElement('div');
    element.textContent = text;
    // Set all styles in one shot (single reflow) via cssText
    element.style.cssText = `position:absolute;left:${x}px;top:${y}px;color:${color};`
      + `font-weight:bold;font-size:24px;pointer-events:none;z-index:1000;`
      + `text-shadow:0 2px 4px rgba(0,0,0,.5),0 0 2px #000;`;

    this.renderer.renderer.domElement.parentElement?.appendChild(element);

    // Web Animations API — explicit keyframes need no force-reflow hack
    element.animate(
      [
        { transform: 'translate(-50%, -50%)',        opacity: '1' },
        { transform: 'translate(-50%, calc(-50% - 60px))', opacity: '0' },
      ],
      { duration: 1500, easing: 'ease-out', fill: 'forwards' }
    ).finished.then(() => element.remove());
  }

  private spawnConstructionBurst(position: GridPosition, type: BuildingType, subType?: PlaceableBuildingKind): void {
    if (type === BuildingType.DELETE) return;

    const size = type === BuildingType.RIDE && subType
      ? RIDE_SIZES[subType as RideType] ?? { width: 1, height: 1 }
      : { width: 1, height: 1 };
    const worldPos = GridHelper.gridToWorld(position);
    const centerX = worldPos.x + (size.width - 1) * GRID_SIZE / 2;
    const centerZ = worldPos.z + (size.height - 1) * GRID_SIZE / 2;
    const footprintW = size.width * GRID_SIZE;
    const footprintH = size.height * GRID_SIZE;
    const isPath = type === BuildingType.PATH;
    const dustCount = isPath ? 8 : 18;

    const dustMaterial = new THREE.MeshBasicMaterial({
      color: 0x9b8066,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    const dust = new THREE.InstancedMesh(this.constructionDustGeo, dustMaterial, dustCount);
    dust.frustumCulled = false;

    const makeParticles = (count: number): ConstructionParticle[] => {
      const particles: ConstructionParticle[] = [];
      for (let i = 0; i < count; i += 1) {
        const angle = Math.random() * Math.PI * 2;
        const radius = Math.random() * Math.max(footprintW, footprintH) * 0.42;
        const outward = 0.35 + Math.random() * 0.75;
        particles.push({
          offset: new THREE.Vector3(
            Math.cos(angle) * radius,
            0.06 + Math.random() * 0.2,
            Math.sin(angle) * radius
          ),
          velocity: new THREE.Vector3(
            Math.cos(angle) * outward,
            0.45 + Math.random() * 0.85,
            Math.sin(angle) * outward
          ),
          scale: 0.16 + Math.random() * 0.16,
          spin: new THREE.Vector3(Math.random() * 4, Math.random() * 5, Math.random() * 4),
        });
      }
      return particles;
    };

    const burst: ConstructionBurst = {
      group: new THREE.Group(),
      dust,
      dustMaterial,
      dustParticles: makeParticles(dustCount),
      elapsed: 0,
      duration: isPath ? 0.55 : 0.85,
    };
    burst.group.position.set(centerX, 0.06, centerZ);
    burst.group.add(dust);
    this.scene.scene.add(burst.group);
    this.constructionBursts.push(burst);
    this.updateConstructionBurst(burst, 0);
  }

  private updateConstructionBursts(deltaTime: number): void {
    for (let i = this.constructionBursts.length - 1; i >= 0; i -= 1) {
      const burst = this.constructionBursts[i];
      this.updateConstructionBurst(burst, deltaTime);
      if (burst.elapsed < burst.duration) continue;

      this.scene.scene.remove(burst.group);
      burst.dustMaterial.dispose();
      this.constructionBursts.splice(i, 1);
    }
  }

  private updateConstructionBurst(burst: ConstructionBurst, deltaTime: number): void {
    burst.elapsed = Math.min(burst.duration, burst.elapsed + deltaTime);
    const t = burst.elapsed / burst.duration;
    const fade = 1 - t;
    burst.dustMaterial.opacity = 0.42 * fade;
    this.updateConstructionParticleMesh(burst.dust, burst.dustParticles, burst.elapsed, 2.0, 1.4, false);
  }

  private updateConstructionParticleMesh(
    mesh: THREE.InstancedMesh,
    particles: ConstructionParticle[],
    elapsed: number,
    gravity: number,
    scaleGrow: number,
    spark: boolean
  ): void {
    for (let i = 0; i < particles.length; i += 1) {
      const particle = particles[i];
      this.constructionMatrixObject.position.set(
        particle.offset.x + particle.velocity.x * elapsed,
        particle.offset.y + particle.velocity.y * elapsed - gravity * elapsed * elapsed,
        particle.offset.z + particle.velocity.z * elapsed
      );
      this.constructionMatrixObject.rotation.set(
        particle.spin.x * elapsed,
        particle.spin.y * elapsed,
        particle.spin.z * elapsed
      );
      const scale = spark
        ? Math.max(0.02, particle.scale * (1.15 - elapsed * 0.9))
        : particle.scale * (1 + elapsed * scaleGrow);
      this.constructionMatrixObject.scale.setScalar(scale);
      this.constructionMatrixObject.updateMatrix();
      mesh.setMatrixAt(i, this.constructionMatrixObject.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }

  public startMoveBuilding(info: SelectedBuildingInfo): void {
    this.buildingSystem.removeBuilding(info.position);
    this.movingBuilding = info;
    this.hideSelectionHighlight();
    this.events.emit('buildingSelected', null);
    this.selectBuilding({
      type: info.buildingType,
      subType: info.subType,
      name: info.name,
      description: '',
      cost: 0,
      icon: info.icon
    });
    this.buildRotation = info.rotationY;
    this.events.emit('rotationChange', Math.round(this.buildRotation * 180 / Math.PI));
    this.updatePreview();
  }

  public updateBuildingPrice(position: GridPosition, newPrice: number): void {
    this.buildingSystem.updateBuildingPrice(position, newPrice);
  }

  public setTicketPrice(price: number): void {
    this.economySystem.setTicketPrice(price);
  }

  public setParkOpen(isOpen: boolean): void {
    this.economySystem.setParkOpen(isOpen);
  }

  public exportSaveData(): SaveGameData {
    return {
      version: Game.SAVE_VERSION,
      savedAt: new Date().toISOString(),
      economy: this.economySystem.exportSaveData(),
      research: this.researchSystem.getState(),
      challenges: this.challengeSystem.getState(),
      buildings: this.buildingSystem.exportSaveData()
    };
  }

  public hasUserBuiltContent(): boolean {
    const counts = this.buildingSystem.getBuildingCounts();
    return counts[BuildingType.RIDE] > 0
      || counts[BuildingType.SHOP] > 0
      || counts[BuildingType.SERVICE] > 0
      || counts[BuildingType.DECORATION] > 0
      || counts[BuildingType.PATH] > Game.DEFAULT_ENTRANCE_PATH_COUNT;
  }

  public importSaveData(raw: unknown): void {
    const save = this.validateSaveData(raw);

    this.cancelBuildMode();
    this.selectedBuilding = null;
    this.hoveredGridPosition = null;
    this.movingBuilding = null;
    this.hideSelectionHighlight();
    this.events.emit('buildCancel', undefined as void);
    this.events.emit('buildingSelected', null);

    this.ratingUpdateTimer = 0;
    this.maintenanceUpdateTimer = 0;
    this.challengeRewardTimer = 0;
    this.challengeRewardQueue.length = 0;

    this.visitorSystem.clear();
    this.buildingSystem.clear();
    this.researchSystem.reset();
    this.challengeSystem.reset();
    this.economySystem.reset();

    this.restoreBuildings(save.buildings);
    this.researchSystem.restoreSaveData(save.research);
    this.challengeSystem.restoreSaveData(save.challenges);
    this.economySystem.restoreSaveData(save.economy);
    this.visitorSystem.scheduleRestoreVisitors(save.economy.activeVisitors);

    const maintenance = this.buildingSystem.getMaintenanceChargePerInterval();
    this.economySystem.setMaintenancePerMinute(maintenance * (60 / this.MAINTENANCE_UPDATE_INTERVAL));
    this.economySystem.notify();
  }

  public getResearchNodes(): ResearchNode[] {
    return this.researchSystem.getNodes();
  }

  public canStartResearch(id: string): boolean {
    return this.researchSystem.canStartResearch(id);
  }

  public startResearch(id: string): boolean {
    const node = this.researchSystem.getNodes().find(item => item.id === id);
    if (!node || !this.researchSystem.canStartResearch(id) || !this.economySystem.canAfford(node.cost)) {
      return false;
    }

    if (!this.economySystem.spendMoney(node.cost)) return false;
    this.researchSystem.startResearch(id);
    return true;
  }

  private getBuildingFootprint(definition: BuildingDefinition): { width: number; height: number } {
    if (definition.type === BuildingType.RIDE && definition.subType) {
      return RIDE_SIZES[definition.subType as RideType];
    }
    return { width: 1, height: 1 };
  }

  private createPreviewMesh(): void {
    this.disposePreview();
    if (!this.selectedBuilding) return;

    const { width, height } = this.getBuildingFootprint(this.selectedBuilding);
    this.previewWidth = width;
    this.previewHeight = height;

    this.previewGroup = new THREE.Group();
    this.previewGroup.visible = false;

    // Thin footprint slab (floor indicator)
    const footprintGeo = new THREE.BoxGeometry(width * GRID_SIZE - 0.15, 0.08, height * GRID_SIZE - 0.15);
    this.previewFloorMesh = new THREE.Mesh(footprintGeo, this.previewGreenMat);
    this.previewFloorMesh.position.y = 0.04;
    this.previewGroup.add(this.previewFloorMesh);

    const edgeGeo = new THREE.EdgesGeometry(footprintGeo);
    this.previewEdges = new THREE.LineSegments(edgeGeo, this.previewEdgeGreenMat);
    this.previewFloorMesh.add(this.previewEdges);

    this.scene.scene.add(this.previewGroup);

    // Load ghost model asynchronously (if available for this building type)
    this.loadPreviewModel(width, height);
  }

  private loadPreviewModel(footprintW: number, footprintH: number): void {
    const subType = this.selectedBuilding?.subType as string | undefined;
    const path = subType ? Game.MODEL_PATHS[subType] : undefined;
    if (!path) return;

    const token = this.previewGroup; // capture to detect stale loads

    // loadBuildingGLTF shares geometry/textures from the session cache —
    // no extra VRAM per preview. Ghost materials are replaced below anyway.
    loadBuildingGLTF(path, (model) => {
      // Discard if a new preview was created while loading
      if (this.previewGroup !== token || !this.previewGroup) return;

      // Scale to fit footprint
      const box = new THREE.Box3().setFromObject(model);
      const size = box.getSize(new THREE.Vector3());
      const isHauntedHousePreview = path === '/models/house.glb';
      const previewTargetSize = subType ? Game.PREVIEW_TARGET_SIZES[subType] : undefined;
      const usesFootprintTarget = subType ? (Object.values(RideType) as string[]).includes(subType) : false;
      const maxDim = !previewTargetSize || usesFootprintTarget
        ? Math.max(size.x, size.z)
        : Math.max(size.x, size.y, size.z);
      const ridePreviewScale = usesFootprintTarget && subType
        ? (RIDE_SIZES[subType as RideType]?.width ?? 2) / 2
        : 1;
      const targetSize = (previewTargetSize ?? Math.max(footprintW, footprintH) * GRID_SIZE * 0.88) * ridePreviewScale;
      const scale = maxDim > 0.01 ? targetSize / maxDim : 1;
      model.scale.setScalar(scale);

      // Ground-align + centre on XZ
      const scaled = new THREE.Box3().setFromObject(model);
      const center = scaled.getCenter(new THREE.Vector3());
      model.position.x -= center.x;
      model.position.z -= center.z;
      model.position.y -= scaled.min.y;
      if (isHauntedHousePreview) model.position.y -= 0.5 * ridePreviewScale;

      // Ghost tinted material — all meshes share the same persistent material.
      // Validity tint is changed by updating previewModelMat.color once, not per-mesh.
      this.previewModelMeshes = [];
      model.traverse(child => {
        if (!(child instanceof THREE.Mesh)) return;
        child.material = this.previewModelMat;
        child.frustumCulled = false;
        this.previewModelMeshes.push(child);
      });

      this.previewGroup!.add(model);
    }, { cloneMaterials: false });
  }

  private updatePreview(): void {
    if (!this.previewGroup) return;
    if (!this.selectedBuilding || !this.hoveredGridPosition) {
      this.previewGroup.visible = false;
      return;
    }

    let isValid = false;
    if (this.selectedBuilding.type !== BuildingType.DELETE) {
      isValid = this.buildingSystem.canPlaceBuilding(
        this.hoveredGridPosition,
        this.selectedBuilding.type,
        this.selectedBuilding.subType as PlaceableBuildingKind | undefined
      ) && this.economySystem.canAfford(this.selectedBuilding.cost);
    }

    // Update footprint slab + edges
    if (this.previewFloorMesh) {
      this.previewFloorMesh.material = isValid ? this.previewGreenMat! : this.previewRedMat!;
    }
    if (this.previewEdges) {
      this.previewEdges.material = isValid ? this.previewEdgeGreenMat! : this.previewEdgeRedMat!;
    }

    // Update ghost model tint — one call covers all meshes (shared material)
    this.previewModelMat.color.setHex(isValid ? 0x00ff88 : 0xff3355);

    const worldPos = GridHelper.gridToWorld(this.hoveredGridPosition);
    this.previewGroup.position.set(
      worldPos.x + (this.previewWidth - 1) * GRID_SIZE / 2,
      0,
      worldPos.z + (this.previewHeight - 1) * GRID_SIZE / 2
    );
    this.previewGroup.rotation.y = this.buildRotation;
    this.previewGroup.visible = true;
  }

  private disposePreview(): void {
    if (!this.previewGroup) return;
    this.scene.scene.remove(this.previewGroup);

    // Footprint slab + edge geometry are created fresh per preview — safe to dispose.
    this.previewFloorMesh?.geometry.dispose();
    this.previewEdges?.geometry.dispose();

    // Ghost model geometry — shared cache, must NOT dispose.
    // Ghost model material — previewModelMat is persistent, must NOT dispose here.

    this.previewGroup = null;
    this.previewFloorMesh = null;
    this.previewEdges = null;
    this.previewModelMeshes = [];
  }

  private showSelectionHighlight(position: GridPosition, width: number, height: number): void {
    // Lazy-init — group, fill mesh and edge LineSegments are created once and
    // reused for every selection.  Only scale + vertex data + position change.
    if (!this.selectionHighlight) {
      const fillGeo = new THREE.PlaneGeometry(1, 1);
      this.selectionHighlightFill = new THREE.Mesh(fillGeo, this.selectionFillMat);
      this.selectionHighlightFill.rotation.x = -Math.PI / 2;

      const edgeGeo = new THREE.BufferGeometry();
      edgeGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(24), 3));
      this.selectionHighlightEdge = new THREE.LineSegments(edgeGeo, this.selectionEdgeMat);

      this.selectionHighlight = new THREE.Group();
      this.selectionHighlight.add(this.selectionHighlightFill, this.selectionHighlightEdge);
      this.selectionHighlight.renderOrder = 20;
      this.selectionHighlightFill.renderOrder = 20;
      this.selectionHighlightEdge.renderOrder = 21;
      this.scene.scene.add(this.selectionHighlight);
    }

    const cellCenter = GridHelper.gridToWorld(position);
    const wx = cellCenter.x + (width  - 1) * GRID_SIZE / 2;
    const wz = cellCenter.z + (height - 1) * GRID_SIZE / 2;
    const w  = width  * GRID_SIZE + 0.18;
    const h  = height * GRID_SIZE + 0.18;

    // Resize fill via scale — avoids recreating PlaneGeometry each time
    this.selectionHighlightFill!.scale.set(w, h, 1);

    // Update edge vertices in-place — same 8-vertex layout, just different hw/hh
    const hw = w / 2, hh = h / 2;
    const edgeAttr = this.selectionHighlightEdge!.geometry.getAttribute('position') as THREE.BufferAttribute;
    const v = edgeAttr.array as Float32Array;
    v[0]=-hw; v[1]=0; v[2]=-hh;  v[3]= hw; v[4]=0; v[5]=-hh;
    v[6]= hw; v[7]=0; v[8]=-hh;  v[9]= hw; v[10]=0; v[11]= hh;
    v[12]= hw; v[13]=0; v[14]= hh;  v[15]=-hw; v[16]=0; v[17]= hh;
    v[18]=-hw; v[19]=0; v[20]= hh;  v[21]=-hw; v[22]=0; v[23]=-hh;
    edgeAttr.needsUpdate = true;

    this.selectionHighlight.position.set(wx, 0.055, wz);
    this.selectionHighlight.visible = true;
    this.selectionHighlightTime = 0;
  }

  private hideSelectionHighlight(): void {
    if (this.selectionHighlight) this.selectionHighlight.visible = false;
  }

  public deselectBuilding(): void {
    this.hideSelectionHighlight();
  }

  public selectBuilding(definition: BuildingDefinition): void {
    if (
      this.movingBuilding &&
      !(
        definition.cost === 0 &&
        definition.type === this.movingBuilding.buildingType &&
        definition.subType === this.movingBuilding.subType
      )
    ) {
      this.restoreMovedBuilding();
    }
    this.selectedBuilding = definition;
    this.emitBuildingHovered(null);
    this.buildRotation = 0;
    this.events.emit('rotationChange', 0);
    this.mouseController.onBuildRotate = dir => this.rotateBuild(dir);
    this.mouseController.touchRotateMode =
      definition.type !== BuildingType.PATH && definition.type !== BuildingType.DELETE;
    this.createPreviewMesh();
    this.updatePreview();
  }

  public cancelBuildMode(): void {
    if (this.movingBuilding) {
      this.restoreMovedBuilding();
    }
    this.selectedBuilding = null;
    this.mouseController.onBuildRotate = null;
    this.mouseController.touchRotateMode = false;
    this.disposePreview();
  }

  private restoreMovedBuilding(): void {
    const info = this.movingBuilding;
    if (!info) return;

    let restored: { mesh: THREE.Object3D } | null = null;

    switch (info.buildingType) {
      case BuildingType.RIDE:
        restored = this.buildingSystem.placeRide(info.position, info.subType as RideType);
        break;
      case BuildingType.SHOP:
        restored = this.buildingSystem.placeShop(info.position, info.subType as ShopType);
        break;
      case BuildingType.SERVICE:
        restored = this.buildingSystem.placeService(info.position, info.subType as ServiceType);
        break;
      case BuildingType.DECORATION:
        restored = this.buildingSystem.placeDecoration(info.position, info.subType as DecorationType);
        break;
      default:
        restored = null;
        break;
    }

    if (restored) {
      restored.mesh.rotation.y = info.rotationY;
      if (info.buildingType === BuildingType.DECORATION) {
        this.buildingSystem.refreshDecorationVisual(restored as Decoration);
      } else if (info.buildingType === BuildingType.SHOP || info.buildingType === BuildingType.SERVICE) {
        this.buildingSystem.refreshStaticBuildingVisual(restored as Shop | Service);
      }
      if (info.currentPrice !== null) {
        this.buildingSystem.updateBuildingPrice(info.position, info.currentPrice);
      }
      this.renderer.invalidateShadowMap();
    }

    this.movingBuilding = null;
  }

  public canAfford(cost: number): boolean {
    return this.economySystem.canAfford(cost);
  }

  private restoreBuildings(buildings: SavedBuildingsData): void {
    buildings.paths.forEach(entry => {
      const placed = this.buildingSystem.placePath(entry.position);
      if (!placed) throw new Error(`Failed to restore path at ${entry.position.x},${entry.position.z}.`);
    });

    buildings.rides.forEach(entry => {
      const placed = this.buildingSystem.placeRide(entry.position, entry.subType);
      if (!placed) throw new Error(`Failed to restore ride at ${entry.position.x},${entry.position.z}.`);
      placed.mesh.rotation.y = entry.rotationY ?? 0;
      this.buildingSystem.updateBuildingPrice(entry.position, entry.price);
    });

    buildings.shops.forEach(entry => {
      const placed = this.buildingSystem.placeShop(entry.position, entry.subType);
      if (!placed) throw new Error(`Failed to restore shop at ${entry.position.x},${entry.position.z}.`);
      placed.mesh.rotation.y = entry.rotationY ?? 0;
      this.buildingSystem.refreshStaticBuildingVisual(placed);
      this.buildingSystem.updateBuildingPrice(entry.position, entry.price);
    });

    buildings.services.forEach(entry => {
      const placed = this.buildingSystem.placeService(entry.position, entry.subType);
      if (!placed) throw new Error(`Failed to restore service at ${entry.position.x},${entry.position.z}.`);
      placed.mesh.rotation.y = entry.rotationY ?? 0;
      this.buildingSystem.refreshStaticBuildingVisual(placed);
    });

    buildings.decorations.forEach(entry => {
      const placed = this.buildingSystem.placeDecoration(entry.position, entry.subType);
      if (!placed) throw new Error(`Failed to restore decoration at ${entry.position.x},${entry.position.z}.`);
      placed.mesh.rotation.y = entry.rotationY ?? 0;
      this.buildingSystem.refreshDecorationVisual(placed);
    });

    this.renderer.invalidateShadowMap();
  }

  private validateSaveData(raw: unknown): SaveGameData {
    if (!raw || typeof raw !== 'object') {
      throw new Error('Save file is invalid.');
    }

    const save = raw as Partial<SaveGameData>;
    if (save.version !== Game.SAVE_VERSION) {
      throw new Error('Unsupported save version.');
    }
    if (typeof save.savedAt !== 'string' || !save.savedAt) {
      throw new Error('Save file is missing a valid timestamp.');
    }
    if (!save.economy || !save.research || !save.challenges || !save.buildings) {
      throw new Error('Save file is incomplete.');
    }

    const economy = this.validateEconomySave(save.economy);
    const research = this.validateResearchSave(save.research);
    const challenges = this.validateChallengesSave(save.challenges);
    const buildings = this.validateBuildingsSave(save.buildings);

    return {
      version: Game.SAVE_VERSION,
      savedAt: save.savedAt,
      economy,
      research,
      challenges,
      buildings
    };
  }

  private validateEconomySave(raw: unknown): SavedEconomyData {
    const value = raw as Partial<SavedEconomyData>;
    const requiredNumbers: Array<keyof SavedEconomyData> = [
      'money',
      'ticketPrice',
      'totalVisitors',
      'activeVisitors',
      'dailyIncome',
      'dailyExpenses',
      'netProfit'
    ];

    requiredNumbers.forEach(key => {
      if (typeof value[key] !== 'number' || !Number.isFinite(value[key] as number)) {
        throw new Error('Save economy data is invalid.');
      }
    });
    if (typeof value.isOpen !== 'boolean') {
      throw new Error('Save economy data is invalid.');
    }

    return {
      money: value.money!,
      ticketPrice: value.ticketPrice!,
      totalVisitors: value.totalVisitors!,
      activeVisitors: value.activeVisitors!,
      dailyIncome: value.dailyIncome!,
      dailyExpenses: value.dailyExpenses!,
      netProfit: value.netProfit!,
      isOpen: value.isOpen!
    };
  }

  private validateResearchSave(raw: unknown): ResearchState {
    const value = raw as Partial<ResearchState>;
    if (!Array.isArray(value.unlocked) || !Array.isArray(value.completed)) {
      throw new Error('Save research data is invalid.');
    }
    if (!(typeof value.activeResearchId === 'string' || value.activeResearchId === null)) {
      throw new Error('Save research data is invalid.');
    }
    if (typeof value.remainingTime !== 'number' || !Number.isFinite(value.remainingTime)) {
      throw new Error('Save research data is invalid.');
    }

    const knownKinds = new Set<PlaceableBuildingKind>([
      ...Object.values(RideType),
      ...Object.values(ShopType),
      ...Object.values(ServiceType),
      ...Object.values(DecorationType)
    ]);
    const knownResearchIds = new Set(this.researchSystem.getNodes().map(node => node.id));

    value.unlocked.forEach(kind => {
      if (!knownKinds.has(kind as PlaceableBuildingKind)) {
        throw new Error('Save research data contains unknown unlocks.');
      }
    });
    value.completed.forEach(id => {
      if (!knownResearchIds.has(id)) {
        throw new Error('Save research data contains unknown research nodes.');
      }
    });
    if (value.activeResearchId !== null && !knownResearchIds.has(value.activeResearchId)) {
      throw new Error('Save research data contains an unknown active research node.');
    }

    return {
      unlocked: [...value.unlocked] as PlaceableBuildingKind[],
      completed: [...value.completed],
      activeResearchId: value.activeResearchId,
      remainingTime: Math.max(0, value.remainingTime)
    };
  }

  private validateChallengesSave(raw: unknown): ChallengeState[] {
    if (!Array.isArray(raw)) {
      throw new Error('Save challenge data is invalid.');
    }

    const templateById = new Map(this.challengeSystem.getState().map(challenge => [challenge.id, challenge]));
    return raw.map((entry): ChallengeState => {
      const challenge = entry as Partial<ChallengeState>;
      const template = challenge.id ? templateById.get(challenge.id) : undefined;
      if (!template) {
        throw new Error('Save challenge data contains unknown challenges.');
      }
      if (
        typeof challenge.progress !== 'number' ||
        !Number.isFinite(challenge.progress) ||
        typeof challenge.completed !== 'boolean' ||
        typeof challenge.claimed !== 'boolean'
      ) {
        throw new Error('Save challenge data is invalid.');
      }

      return {
        ...template,
        progress: challenge.progress,
        completed: challenge.completed,
        claimed: challenge.claimed
      };
    });
  }

  private validateBuildingsSave(raw: unknown): SavedBuildingsData {
    const value = raw as Partial<SavedBuildingsData>;
    if (
      !Array.isArray(value.paths) ||
      !Array.isArray(value.rides) ||
      !Array.isArray(value.shops) ||
      !Array.isArray(value.services) ||
      !Array.isArray(value.decorations)
    ) {
      throw new Error('Save buildings data is invalid.');
    }

    const pathSet = new Set<number>();
    const occupied = new Set<number>();

    const paths = value.paths.map(entry => this.validatePathEntry(entry, pathSet));
    const rides = value.rides.map(entry => this.validateRideEntry(entry, occupied, pathSet));
    const shops = value.shops.map(entry => this.validateShopEntry(entry, occupied, pathSet));
    const services = value.services.map(entry => this.validateServiceEntry(entry, occupied, pathSet));
    const decorations = value.decorations.map(entry => this.validateDecorationEntry(entry, occupied, pathSet));

    return { paths, rides, shops, services, decorations };
  }

  private validatePosition(raw: unknown, label: string): GridPosition {
    const position = raw as Partial<GridPosition>;
    if (
      typeof position?.x !== 'number' ||
      typeof position?.z !== 'number' ||
      !Number.isInteger(position.x) ||
      !Number.isInteger(position.z)
    ) {
      throw new Error(`${label} has an invalid position.`);
    }
    const validated = { x: position.x, z: position.z };
    if (!GridHelper.isValidGridPosition(validated)) {
      throw new Error(`${label} is outside the map.`);
    }
    return validated;
  }

  private validatePathEntry(raw: unknown, pathSet: Set<number>): SavedPathEntry {
    const entry = raw as Partial<SavedPathEntry>;
    const position = this.validatePosition(entry.position, 'Path');
    const key = GridHelper.getGridKey(position);
    if (pathSet.has(key)) throw new Error('Save contains duplicate paths.');
    pathSet.add(key);
    return { position };
  }

  private validateRotation(raw: unknown, label: string): number {
    if (raw === undefined) return 0;
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      throw new Error(`${label} has an invalid rotation.`);
    }
    const quarterTurn = Math.PI / 2;
    return Math.round(raw / quarterTurn) * quarterTurn;
  }

  private validateRideEntry(raw: unknown, occupied: Set<number>, pathSet: Set<number>): SavedRideEntry {
    const entry = raw as Partial<SavedRideEntry>;
    if (!Object.values(RideType).includes(entry.subType as RideType)) {
      throw new Error('Save contains an unknown ride.');
    }
    if (typeof entry.price !== 'number' || !Number.isFinite(entry.price)) {
      throw new Error('Save ride price is invalid.');
    }
    const position = this.validatePosition(entry.position, 'Ride');
    const cells: GridPosition[] = [];
    const size = RIDE_SIZES[entry.subType as RideType];
    for (let dx = 0; dx < size.width; dx++) {
      for (let dz = 0; dz < size.height; dz++) {
        const cell = { x: position.x + dx, z: position.z + dz };
        if (!GridHelper.isValidGridPosition(cell)) {
          throw new Error('Save contains a ride outside the map.');
        }
        const key = GridHelper.getGridKey(cell);
        if (occupied.has(key) || pathSet.has(key)) {
          throw new Error('Save contains overlapping buildings.');
        }
        occupied.add(key);
        cells.push(cell);
      }
    }
    const hasPathAccess = cells.some(cell =>
      GridHelper.getAdjacentPositions(cell).some(neighbor => pathSet.has(GridHelper.getGridKey(neighbor)))
    );
    if (!hasPathAccess) throw new Error('Save contains a ride without path access.');

    return {
      position,
      subType: entry.subType as RideType,
      price: Math.round(entry.price),
      rotationY: this.validateRotation(entry.rotationY, 'Ride')
    };
  }

  private validateShopEntry(raw: unknown, occupied: Set<number>, pathSet: Set<number>): SavedShopEntry {
    const entry = raw as Partial<SavedShopEntry>;
    if (!Object.values(ShopType).includes(entry.subType as ShopType)) {
      throw new Error('Save contains an unknown shop.');
    }
    if (typeof entry.price !== 'number' || !Number.isFinite(entry.price)) {
      throw new Error('Save shop price is invalid.');
    }
    const position = this.validateSingleCellBuilding(entry.position, occupied, pathSet, 'Shop');
    this.assertPathAdjacent(position, pathSet, 'Shop');
    return {
      position,
      subType: entry.subType as ShopType,
      price: Math.round(entry.price),
      rotationY: this.validateRotation(entry.rotationY, 'Shop')
    };
  }

  private validateServiceEntry(raw: unknown, occupied: Set<number>, pathSet: Set<number>): SavedServiceEntry {
    const entry = raw as Partial<SavedServiceEntry>;
    if (!Object.values(ServiceType).includes(entry.subType as ServiceType)) {
      throw new Error('Save contains an unknown service.');
    }
    const position = this.validateSingleCellBuilding(entry.position, occupied, pathSet, 'Service');
    this.assertPathAdjacent(position, pathSet, 'Service');
    return {
      position,
      subType: entry.subType as ServiceType,
      rotationY: this.validateRotation(entry.rotationY, 'Service')
    };
  }

  private validateDecorationEntry(raw: unknown, occupied: Set<number>, pathSet: Set<number>): SavedDecorationEntry {
    const entry = raw as Partial<SavedDecorationEntry>;
    if (!Object.values(DecorationType).includes(entry.subType as DecorationType)) {
      throw new Error('Save contains an unknown decoration.');
    }
    const position = this.validateSingleCellBuilding(entry.position, occupied, pathSet, 'Decoration');
    return {
      position,
      subType: entry.subType as DecorationType,
      rotationY: this.validateRotation(entry.rotationY, 'Decoration')
    };
  }

  private validateSingleCellBuilding(raw: unknown, occupied: Set<number>, pathSet: Set<number>, label: string): GridPosition {
    const position = this.validatePosition(raw, label);
    const key = GridHelper.getGridKey(position);
    if (occupied.has(key) || pathSet.has(key)) {
      throw new Error('Save contains overlapping buildings.');
    }
    occupied.add(key);
    return position;
  }

  private assertPathAdjacent(position: GridPosition, pathSet: Set<number>, label: string): void {
    const hasAdjacentPath = GridHelper
      .getAdjacentPositions(position)
      .some(neighbor => pathSet.has(GridHelper.getGridKey(neighbor)));
    if (!hasAdjacentPath) {
      throw new Error(`Save contains a ${label.toLowerCase()} without path access.`);
    }
  }

  public playOpeningIntro(onComplete?: () => void): void {
    const mobile = isMobile();
    this.controlsLocked = true;
    this.cancelBuildMode();
    this.deselectBuilding();
    void this.ensureAudioRunning();

    const toPosition = this.scene.camera.position.clone();
    const toTarget = this.cameraController.getTarget().clone();
    const fromPosition = mobile
      ? new THREE.Vector3(2, 21, 66)
      : new THREE.Vector3(0, 20, 62);
    const fromTarget = mobile
      ? new THREE.Vector3(0, 4, 28)
      : new THREE.Vector3(0.5, 4.5, 26);

    this.scene.camera.position.copy(fromPosition);
    this.scene.camera.lookAt(fromTarget);
    this.scene.updateShadowFrustum(fromTarget.x, fromTarget.z);
    this.renderer.invalidateShadowMap();

    this.openingIntro = {
      elapsed: 0,
      duration: mobile ? 7.6 : 8.5,
      fromPosition,
      fromTarget,
      toPosition,
      toTarget,
      onComplete,
      lightningFired: false,
    };
  }

  public waitForOpeningVisuals(): Promise<void> {
    return this.scene.waitForOpeningVisuals();
  }

  private updateOpeningIntro(deltaTime: number): void {
    if (!this.openingIntro) return;

    const intro = this.openingIntro;
    intro.elapsed = Math.min(intro.duration, intro.elapsed + deltaTime);

    if (!intro.lightningFired && intro.elapsed >= 2.05) {
      intro.lightningFired = true;
      this.scene.forceLightning();
      this.playInstantOneShot(this.thunderTrack);
    }

    const raw = intro.elapsed / intro.duration;
    const eased = THREE.MathUtils.smootherstep(raw, 0, 1);
    const settle = THREE.MathUtils.smoothstep(raw, 0.64, 1);
    const lift = Math.sin(raw * Math.PI) * (isMobile() ? 4.2 : 5.2);

    this.scene.camera.position.lerpVectors(intro.fromPosition, intro.toPosition, eased);
    this.scene.camera.position.y += lift * (1 - settle * 0.7);

    const target = new THREE.Vector3().lerpVectors(intro.fromTarget, intro.toTarget, eased);
    this.scene.camera.lookAt(target);
    const shadowTargetChanged = this.scene.updateShadowFrustum(target.x, target.z);
    if (shadowTargetChanged) this.renderer.invalidateShadowMap();

    if (intro.elapsed < intro.duration) return;

    this.scene.camera.position.copy(intro.toPosition);
    this.scene.camera.lookAt(intro.toTarget);
    this.cameraController.setTarget(intro.toTarget);
    this.controlsLocked = false;
    this.openingIntro = null;
    intro.onComplete?.();
  }

  private update(deltaTime: number): void {
    // Pulse the selection highlight
    if (this.selectionHighlight && this.selectionHighlightFill) {
      this.selectionHighlightTime += deltaTime;
      const pulse = 0.12 + Math.sin(this.selectionHighlightTime * 3.5) * 0.10;
      this.selectionFillMat.opacity = pulse;
    }

    if (this.openingIntro) {
      this.updateOpeningIntro(deltaTime);
    } else {
      this.cameraController.update(deltaTime);
    }
    const camTarget = this.openingIntro ? null : this.cameraController.getTarget();
    const shadowTargetChanged = camTarget ? this.scene.updateShadowFrustum(camTarget.x, camTarget.z) : false;
    this.scene.updateRetroOverlay(deltaTime);

    this.scene.updateWeather(deltaTime);
    this.updateConstructionBursts(deltaTime);
    this.buildingSystem.update(deltaTime);
    // Use direct getters — no per-frame object spread (getState() copies the whole state).
    const sim = this.simulationEntities;
    sim.rides       = this.buildingSystem.getRides();
    sim.shops       = this.buildingSystem.getShops();
    sim.services    = this.buildingSystem.getServices();
    sim.decorations = this.buildingSystem.getDecorations();
    sim.isOpen      = this.economySystem.isOpen;
    sim.ticketPrice = this.economySystem.ticketPrice;
    sim.parkRating  = this.economySystem.parkRating;

    // Begin batch BEFORE visitor update so that onVisitorSpend / onVisitorLeave /
    // onVisitorSpawn mutations are all deferred and collapsed into one notification
    // at endBatch(), instead of firing separately outside the batch window.
    this.economySystem.beginBatch();
    this.visitorSystem.update(deltaTime, sim);

    const unlocked = this.researchSystem.update(deltaTime);
    if (unlocked.length > 0) {
      this.showFloatingText('Research complete!', { x: 24, z: 47 }, '#facc15');
    }

    this.tickOneShotAudio(this.windTrack, deltaTime, [30, 30]);
    this.tickOneShotAudio(this.ambience1Track, deltaTime, [22, 18]);
    if (this.scene.consumeLightningTrigger()) {
      this.playInstantOneShot(this.thunderTrack);
    }

    this.processChallengeRewardQueue(deltaTime);

    // Economy mutations for maintenance + rating (already inside the batch started above).

    const maintenance = this.buildingSystem.getMaintenanceChargePerInterval();
    this.economySystem.setMaintenancePerMinute(maintenance * (60 / this.MAINTENANCE_UPDATE_INTERVAL));

    this.maintenanceUpdateTimer += deltaTime;
    if (this.maintenanceUpdateTimer >= this.MAINTENANCE_UPDATE_INTERVAL) {
      this.maintenanceUpdateTimer = 0;

      if (maintenance > 0) this.economySystem.chargeMaintenance(maintenance);
    }

    this.ratingUpdateTimer += deltaTime;
    this.happinessCrashCooldown -= deltaTime;
    if (this.ratingUpdateTimer >= this.RATING_UPDATE_INTERVAL) {
      this.ratingUpdateTimer = 0;
      const counts = this.buildingSystem.getBuildingCounts();
      const avgHappiness = this.visitorSystem.getAverageHappiness();

      // Track rolling happiness history for crash detection
      this.happinessHistory.push(avgHappiness);
      if (this.happinessHistory.length > Game.HAPPINESS_HISTORY_SIZE) this.happinessHistory.shift();
      if (
        this.happinessHistory.length >= Game.HAPPINESS_HISTORY_SIZE &&
        this.happinessCrashCooldown <= 0
      ) {
        const drop = this.happinessHistory[0] - avgHappiness;
        if (drop >= Game.HAPPINESS_CRASH_DELTA) {
          this.happinessCrashCooldown = Game.HAPPINESS_CRASH_COOLDOWN;
          this.events.emit('newThought', {
            id: Math.random().toString(36).substring(2, 9),
            emoji: '⚠️',
            text: 'Guest happiness is plummeting!',
            timestamp: Date.now(),
            kind: 'park_event',
          });
        }
      }

      this.economySystem.updateParkRating(
        avgHappiness,
        this.buildingSystem.getFacilityScore(),
        this.buildingSystem.getDecorationAppeal(),
        this.visitorSystem.getVisitorCount(),
        counts[BuildingType.RIDE],
        counts[BuildingType.SHOP],
        counts[BuildingType.SERVICE]
      );
      const updatedEconState = this.economySystem.getState();
      const completed = this.challengeSystem.update(this.RATING_UPDATE_INTERVAL, {
        totalVisitors: updatedEconState.totalVisitors,
        activeVisitors: updatedEconState.activeVisitors,
        averageHappiness: avgHappiness,
        netProfit: updatedEconState.netProfit,
        parkRating: updatedEconState.parkRating,
        buildingCounts: counts,
        serviceAndDecorationCount: counts[BuildingType.SERVICE] + counts[BuildingType.DECORATION],
        rideCount: counts[BuildingType.RIDE],
        shopCount: counts[BuildingType.SHOP],
        serviceCount: counts[BuildingType.SERVICE],
        decorationCount: counts[BuildingType.DECORATION]
      });

      completed.forEach(challenge => this.queueChallengeReward(challenge.id));
    }

    // Flush: sends at most one notification covering all mutations this tick.
    this.economySystem.endBatch();

    // Throttle economy → React: emit at most every ECONOMY_UI_INTERVAL seconds.
    // This prevents 60 React re-renders/sec when visitors are spending money.
    this.economyUiAccumulator += deltaTime;
    if (this.economyUiAccumulator >= Game.ECONOMY_UI_INTERVAL && this.pendingEconomyState) {
      this.economyUiAccumulator = 0;
      this.events.emit('economyUpdate', this.pendingEconomyState);
      this.pendingEconomyState = null;
    }

    // Shadow map throttle: re-render every N frames instead of every frame.
    // Visitor movement doesn't cast shadows so there's nothing dynamic to track.
    // Building changes call invalidateShadowMap() directly for an immediate update.
    if (shadowTargetChanged) this.shadowFrameCounter++;
    if (shadowTargetChanged && this.shadowFrameCounter >= Game.SHADOW_EVERY_N_FRAMES) {
      this.shadowFrameCounter = 0;
      this.renderer.invalidateShadowMap();
    }
  }

  private queueChallengeReward(id: string): void {
    if (this.challengeRewardQueue.includes(id)) return;
    this.challengeRewardQueue.push(id);
  }

  private processChallengeRewardQueue(deltaTime: number): void {
    if (this.challengeRewardTimer > 0) {
      this.challengeRewardTimer = Math.max(0, this.challengeRewardTimer - deltaTime);
      return;
    }

    const nextId = this.challengeRewardQueue.shift();
    if (!nextId) return;

    const claimed = this.challengeSystem.claimReward(nextId);
    if (!claimed) return;

    if (claimed.reward.money > 0) {
      this.economySystem.addMoney(claimed.reward.money);
    }
    if (claimed.reward.rating > 0) {
      const state = this.economySystem.getState();
      const counts = this.buildingSystem.getBuildingCounts();
      this.economySystem.updateParkRating(
        Math.min(100, state.averageHappiness + claimed.reward.rating),
        this.buildingSystem.getFacilityScore(),
        this.buildingSystem.getDecorationAppeal() + claimed.reward.rating,
        this.visitorSystem.getVisitorCount(),
        counts[BuildingType.RIDE],
        counts[BuildingType.SHOP],
        counts[BuildingType.SERVICE]
      );
    }
    this.showFloatingText(`Challenge +$${claimed.reward.money}`, { x: 24, z: 46 }, '#bef264');
    this.playInstantOneShot(this.challengeTrack);
    this.events.emit('challengeCompleted', claimed);
    this.challengeRewardTimer = this.CHALLENGE_REWARD_SPACING;
  }

  private render(): void {
    this.renderer.render(this.scene.scene, this.scene.camera);
    if (!this.shaderWarmupScheduled) {
      this.shaderWarmupScheduled = true;
      window.setTimeout(() => {
        this.renderer.scheduleShaderWarmup(this.scene.scene, this.scene.camera);
      }, isMobile() ? 3200 : 1800);
    }
  }

  public start(): void {
    this.gameLoop.start();
  }

  public stop(): void {
    this.gameLoop.stop();
  }

  public dispose(): void {
    this.gameLoop.stop();
    // Detach system listeners before clearing anything else.
    this.unsubscribeEconomy?.();
    this.unsubscribeResearch?.();
    this.unsubscribeChallenges?.();
    this.unsubscribeEconomy = null;
    this.unsubscribeResearch = null;
    this.unsubscribeChallenges = null;
    gameLoadingManager.onStart = () => {};
    gameLoadingManager.onProgress = () => {};
    gameLoadingManager.onLoad = () => {};
    lanternPool.dispose();
    window.removeEventListener('resize', this.resizeHandler);
    window.removeEventListener('keydown', this.keyHandler);
    this.teardownAudioResume();
    if (this.ambience2StartTimer) {
      window.clearTimeout(this.ambience2StartTimer);
      this.ambience2StartTimer = null;
    }
    this.assetWarmupTimers.forEach(timer => window.clearTimeout(timer));
    this.assetWarmupTimers.length = 0;
    const win = window as Window & { cancelIdleCallback?: (handle: number) => void };
    this.assetWarmupIdleHandles.forEach(handle => win.cancelIdleCallback?.(handle));
    this.assetWarmupIdleHandles.length = 0;
    this.mouseController.dispose();
    this.disposePreview();
    this.previewModelMat.dispose();
    this.previewGreenMat.dispose();
    this.previewRedMat.dispose();
    this.previewEdgeGreenMat.dispose();
    this.previewEdgeRedMat.dispose();
    for (const burst of this.constructionBursts) {
      this.scene.scene.remove(burst.group);
      burst.dustMaterial.dispose();
    }
    this.constructionBursts.length = 0;
    this.constructionDustGeo.dispose();
    this.selectionFillMat.dispose();
    this.selectionEdgeMat.dispose();
    if (this.selectionHighlight) {
      this.scene.scene.remove(this.selectionHighlight);
      this.selectionHighlightFill?.geometry.dispose();
      this.selectionHighlightEdge?.geometry.dispose();
      this.selectionHighlight = null;
    }
    this.buildingSystem.clear();
    this.visitorSystem.dispose();
    disposeEmojiTextureCache();
    disposeBuildingGLTFCache();
    this.scene.dispose();
    this.renderer.dispose();
    for (const track of this.loopTracks) {
      if (track.audio.isPlaying) track.audio.stop();
    }
    for (const oneShot of [this.windTrack, this.ambience1Track, this.ambience2Track, this.thunderTrack, this.challengeTrack, this.buildTrack]) {
      if (oneShot.audio.isPlaying) oneShot.audio.stop();
    }
    this.events.clear();
    this.scene.camera.remove(this.audioListener);
  }
}
