import * as THREE from 'three';
import { GameLoop } from './core/GameLoop';
import { GameRenderer } from './core/Renderer';
import { GameScene } from './core/Scene';
import { CameraController } from './input/CameraController';
import { MouseController } from './input/MouseController';
import { ChallengeSystem } from './systems/ChallengeSystem';
import { BuildingSystem } from './systems/BuildingSystem';
import { EconomySystem } from './systems/EconomySystem';
import { ResearchSystem } from './systems/ResearchSystem';
import { VisitorSystem } from './systems/VisitorSystem';
import { ParkSimulation } from './systems/ParkSimulation';
import { GameAudio } from './audio/GameAudio';
import { ConstructionEffects } from './effects/ConstructionEffects';
import { validateSaveData } from './save/SaveValidator';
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
  preloadBuildingGLTF
} from './core/AssetLoader';
import { lanternPool } from './utils/LanternPool';
import { getMaintenancePerMinute } from './data/buildingEconomy';
import { INITIAL_UNLOCKED_BUILDINGS } from './data/buildings';
import { MAX_RIDE_FUN_FACTOR } from './data/rides';
import { GAME_SPEEDS, GameSpeed, SELL_REFUND_RATIO } from './data/simulation';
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
  SelectedBuildingInfo,
  ServiceType,
  ShopType
} from './types';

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
  /** The simulation speed changed (0 = paused). */
  speedChange: GameSpeed;
}

export class Game {
  private static readonly DEFAULT_ENTRANCE_PATH_COUNT = 14;
  private static readonly DESKTOP_TARGET_FPS = 60;
  private static readonly MOBILE_TARGET_FPS = 30;
  private scene: GameScene;
  private lastHoveredBuildingId: SelectedBuildingInfo['id'] | null = null;
  private renderer: GameRenderer;
  private gameLoop: GameLoop;
  /** The simulated park. Game renders it and forwards player actions to it. */
  private readonly park: ParkSimulation;
  // Shortcuts to the park's systems.
  private buildingSystem: BuildingSystem;
  private economySystem: EconomySystem;
  private visitorSystem: VisitorSystem;
  private researchSystem: ResearchSystem;
  private challengeSystem: ChallengeSystem;
  /** Park seconds simulated per real second. 0 pauses the park; building still works. */
  private timeScale: GameSpeed = 1;
  /** Speed to return to when unpausing. */
  private speedBeforePause: GameSpeed = 1;
  private mouseController: MouseController;
  private cameraController: CameraController;
  private readonly audio: GameAudio;
  private readonly constructionEffects: ConstructionEffects;
  private readonly assetWarmupTimers: ReturnType<typeof window.setTimeout>[] = [];
  private readonly assetWarmupIdleHandles: number[] = [];
  private readonly warmedAssetPaths = new Set<string>();
  private shaderWarmupScheduled = false;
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
  private challengeRewardTimer = 0;
  private readonly challengeRewardQueue: string[] = [];
  /** Real seconds between reward celebrations, so they never stack on screen. */
  private readonly CHALLENGE_REWARD_SPACING = 4.25;
  /**
   * Shadow map throttle — re-render shadow map every N frames instead of every frame.
   * The shadow camera still follows the player camera each frame (updateShadowFrustum),
   * so 1-frame-old shadows are indistinguishable at 60fps.
   * Building changes call renderer.invalidateShadowMap() for an immediate update.
   */
  private shadowFrameCounter = 0;
  private static readonly SHADOW_EVERY_N_FRAMES = 2;

  // Selection highlight (shown when BuildingPanel is open).
  // Group + meshes are created once on first use and reused thereafter —
  // only their geometry data and position get updated on each selection.
  private selectionHighlight: THREE.Group | null = null;
  private selectionHighlightFill: THREE.Mesh | null = null;
  private selectionHighlightEdge: THREE.LineSegments | null = null;
  private selectionHighlightTime = 0;
  /** Anchor cell of the ride whose panel is open, so its live status can be refreshed. */
  private selectedCell: GridPosition | null = null;
  private selectedRideStatus = '';
  private selectedRideTimer = 0;
  private static readonly SELECTED_RIDE_REFRESH_INTERVAL = 0.5;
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

    this.park = new ParkSimulation(this.scene.scene, {
      onFeedMessage: message => this.events.emit('newThought', message),
      onResearchComplete: () => this.showFloatingText('Research complete!', { x: 12, z: 12 }, '#facc15'),
      onChallengeCompleted: challenge => this.queueChallengeReward(challenge.id),
      onRideBreakdown: (ride, repairCost) => {
        const name = BUILDING_DISPLAY[ride.rideType].name;
        this.showFloatingText(`Repairs -$${repairCost}`, ride.accessCell, '#fb7185');
        this.events.emit('newThought', {
          id: Math.random().toString(36).substring(2, 9),
          emoji: '🔧',
          text: `${name} broke down. Repairs cost $${repairCost}.`,
          timestamp: Date.now(),
          kind: 'park_event',
        });
      },
    });
    this.buildingSystem = this.park.buildings;
    this.economySystem = this.park.economy;
    this.visitorSystem = this.park.visitors;
    this.researchSystem = this.park.research;
    this.challengeSystem = this.park.challenges;

    this.mouseController = new MouseController(this.scene.camera, this.renderer.renderer.domElement);
    this.cameraController = new CameraController(this.scene.camera);

    this.audio = new GameAudio(this.scene.camera, this.renderer.renderer.domElement);
    this.constructionEffects = new ConstructionEffects(this.scene.scene);

    this.setupMouseControls();
    this.setupWindowResize();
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
    this.park.layEntranceAvenue();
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

  public setMuted(muted: boolean): void {
    this.audio.setMuted(muted);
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
    // Typing a price must not rotate the camera or pause the park.
    const target = event.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;

    if (event.code === 'Space') {
      event.preventDefault();
      this.togglePause();
    } else if (event.key === '1' || event.key === '2' || event.key === '3') {
      this.setSpeed(Number(event.key) as GameSpeed);
    }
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

  // ── Simulation speed ──────────────────────────────────────────────────────

  public getSpeed(): GameSpeed {
    return this.timeScale;
  }

  /** Sets how fast park time runs. `0` pauses the park. */
  public setSpeed(speed: GameSpeed): void {
    if (!GAME_SPEEDS.includes(speed) || speed === this.timeScale) return;
    if (speed !== 0) this.speedBeforePause = speed;
    this.timeScale = speed;
    this.events.emit('speedChange', speed);
  }

  public togglePause(): void {
    this.setSpeed(this.timeScale === 0 ? this.speedBeforePause : 0);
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

    const info = this.buildingInfoAtCell(position);
    if (!info) {
      this.deselectBuilding();
      this.events.emit('buildingSelected', null);
      return;
    }

    const size = info.buildingType === BuildingType.RIDE
      ? RIDE_SIZES[info.subType as RideType]
      : { width: 1, height: 1 };
    this.showSelectionHighlight(info.position, size.width, size.height);
    this.selectedCell = info.buildingType === BuildingType.RIDE ? info.position : null;
    this.selectedRideStatus = Game.rideStatusKey(info);
    this.events.emit('buildingSelected', info);
  }

  /** Changes whenever what the panel shows about a ride's operation changes. */
  private static rideStatusKey(info: SelectedBuildingInfo): string {
    return `${info.ridePhase}|${info.activeRiders}|${info.queueLength}`;
  }

  /** Keeps the open panel of a selected ride current: queue, riders and status. */
  private refreshSelectedRide(deltaTime: number): void {
    if (!this.selectedCell) return;
    this.selectedRideTimer += deltaTime;
    if (this.selectedRideTimer < Game.SELECTED_RIDE_REFRESH_INTERVAL) return;
    this.selectedRideTimer = 0;

    const info = this.buildingInfoAtCell(this.selectedCell);
    if (!info || info.buildingType !== BuildingType.RIDE) {
      this.selectedCell = null;
      return;
    }
    const status = Game.rideStatusKey(info);
    if (status === this.selectedRideStatus) return;
    this.selectedRideStatus = status;
    this.events.emit('buildingSelected', info);
  }

  // ── Stat-bar helpers ──────────────────────────────────────────────────────
  /** Normalize a raw value to 1-10 dots. */
  private static dots(value: number, max: number): number {
    return Math.max(1, Math.min(10, Math.round(value / max * 10)));
  }

  private static rideStatBars(funFactor: number): SelectedBuildingInfo['statBars'] {
    return [{ label: 'FUN', filled: Game.dots(funFactor, MAX_RIDE_FUN_FACTOR) }];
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
      const { id, rideType, price, cost, position: p, quality, valueScore, funFactor, capacity, queue, phase, duration } = result.ride.data;
      const display = BUILDING_DISPLAY[rideType];
      return { id, buildingType: BuildingType.RIDE, subType: rideType, name: display.name, icon: display.icon,
        position: p, currentPrice: price, buildCost: cost, rotationY: result.ride.mesh.rotation.y,
        quality, valueScore, maintenancePerMinute: getMaintenancePerMinute(BuildingType.RIDE, rideType),
        effectSummary: `Joy +${funFactor}`, statBars: Game.rideStatBars(funFactor), capacity,
        activeRiders: result.ride.data.ridersCount, queueLength: queue.length, ridePhase: phase, rideDuration: duration };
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
      this.constructionEffects.spawn(position, placedType, placedSubType);
      this.audio.playBuild();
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
    // Guests arrive and leave through the gate; without its path the park dies.
    if (this.park.isGate(position)) {
      this.showFloatingText('The gate path stays', position, '#fbbf24');
      return;
    }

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
    const refund = cost <= 0 ? 0 : Math.floor(cost * SELL_REFUND_RATIO);
    if (refund > 0) {
      this.economySystem.addFunds(refund);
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
    return this.park.exportSaveData();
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
    const save = validateSaveData(raw);

    this.cancelBuildMode();
    this.selectedBuilding = null;
    this.hoveredGridPosition = null;
    this.movingBuilding = null;
    this.hideSelectionHighlight();
    this.events.emit('buildCancel', undefined as void);
    this.events.emit('buildingSelected', null);

    this.challengeRewardTimer = 0;
    this.challengeRewardQueue.length = 0;

    this.park.restoreSaveData(save);
    this.renderer.invalidateShadowMap();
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
    this.selectedCell = null;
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

  public playOpeningIntro(onComplete?: () => void): void {
    const mobile = isMobile();
    this.controlsLocked = true;
    this.cancelBuildMode();
    this.deselectBuilding();
    void this.audio.resume();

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

  /**
   * Resolves once the opening scene can be shown without first-use hitches:
   * scenery and visitor models loaded, shaders compiled, textures uploaded.
   * Callers keep the screen covered until then.
   */
  public async prepareOpeningVisuals(): Promise<void> {
    await Promise.all([
      this.scene.waitForOpeningVisuals(),
      this.visitorSystem.preloadVisuals(),
    ]);
    await this.renderer.warmUp(
      this.scene.scene,
      this.scene.camera,
      this.visitorSystem.getWarmupTextures()
    );
  }

  private updateOpeningIntro(deltaTime: number): void {
    if (!this.openingIntro) return;

    const intro = this.openingIntro;
    intro.elapsed = Math.min(intro.duration, intro.elapsed + deltaTime);

    if (!intro.lightningFired && intro.elapsed >= 2.05) {
      intro.lightningFired = true;
      this.scene.forceLightning();
      this.audio.playThunder();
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
    this.constructionEffects.update(deltaTime);

    // The park itself runs on park time: scaled by the chosen speed, 0 when paused.
    if (this.timeScale > 0) this.park.advance(deltaTime * this.timeScale);

    this.audio.update(deltaTime);
    if (this.scene.consumeLightningTrigger()) {
      this.audio.playThunder();
    }

    this.processChallengeRewardQueue(deltaTime);
    this.refreshSelectedRide(deltaTime);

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

    const claimed = this.park.claimChallenge(nextId);
    if (!claimed) return;

    this.showFloatingText(`Challenge +$${claimed.reward.money}`, { x: 12, z: 12 }, '#bef264');
    this.audio.playChallenge();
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
    this.audio.dispose();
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
    this.constructionEffects.dispose();
    this.selectionFillMat.dispose();
    this.selectionEdgeMat.dispose();
    if (this.selectionHighlight) {
      this.scene.scene.remove(this.selectionHighlight);
      this.selectionHighlightFill?.geometry.dispose();
      this.selectionHighlightEdge?.geometry.dispose();
      this.selectionHighlight = null;
    }
    this.park.dispose();
    disposeEmojiTextureCache();
    disposeBuildingGLTFCache();
    this.scene.dispose();
    this.renderer.dispose();
    this.events.clear();
  }
}
