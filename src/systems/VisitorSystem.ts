import * as THREE from 'three';
import { Decoration } from '../entities/Decoration';
import { Ride } from '../entities/Ride';
import { Service } from '../entities/Service';
import { Shop } from '../entities/Shop';
import { Visitor, VisitorKidNumber } from '../entities/Visitor';
import { PathfindingSystem } from './PathfindingSystem';
import { VisitorCrowdRenderer } from './VisitorCrowdRenderer';
import { RideOperationsHost, RideOperationsSystem } from './RideOperationsSystem';
import {
  getArrivalsPerMinute,
  getAttractionPull,
  getFairTicketPrice,
  getSpawnIntervalSeconds,
  getTicketHappinessPenalty,
} from './ParkDemand';
import { GridHelper } from '../utils/GridHelper';
import {
  GridPosition,
  RideData,
  RIDE_SIZES,
  ServiceData,
  ShopData,
  ShopType,
  VisitorNeedType,
  VisitorPersonality,
  VisitorThought
} from '../types';
import { isMobile } from '../utils/platform';
import {
  HAPPINESS_MODIFIER_HALF_LIFE_SECONDS,
  MAX_VISITORS_DESKTOP,
  MAX_VISITORS_MOBILE,
  QUEUE_ABANDON_HAPPINESS_PENALTY,
  RESTROOM_SERVICE_SECONDS,
  RIDE_HAPPINESS_BASE,
  RIDE_HAPPINESS_PER_FUN,
  RIDE_OVERPRICED_HAPPINESS_PENALTY,
  SHOP_SERVICE_SECONDS,
} from '../data/simulation';

type VisitorTargetType = 'ride' | 'shop' | 'service' | 'wander' | 'exit';

interface VisitorTarget {
  type: VisitorTargetType;
  id: string;
}

interface SimulationEntities {
  rides: Ride[];
  shops: Shop[];
  services: Service[];
  decorations: Decoration[];
  getLocalDecorationBonus: (position: GridPosition) => number;
  getLocalHygieneBonus: (position: GridPosition) => number;
  isOpen: boolean;
  ticketPrice: number;
  parkRating: number;
}

interface TargetChoice {
  id: string;
  type: 'ride' | 'shop' | 'service';
  score: number;
  path: GridPosition[];
}

interface TargetCandidate {
  id: string;
  type: 'ride' | 'shop' | 'service';
  accessCell: GridPosition;
  baseNeedScore: number;
  price: number;
  valueScore: number;
  quality: number;
  decorationBonus: number;
  /** Score lost to the expected wait: a ride's queue or a busy counter. */
  waitPenalty: number;
}

/** Queue layout: guests stand three abreast in rows leading away from the ride. */
const QUEUE_COLUMNS = 3;
const QUEUE_COLUMN_SPACING = 0.5;
const QUEUE_ROW_SPACING = 0.5;
const QUEUE_FIRST_ROW_OFFSET = -0.55;

/** Seconds of expected queueing that cost a ride its full wait penalty. */
const WAIT_PENALTY_SECONDS = 110;
const WAIT_PENALTY_MAX = 0.45;
const BUSY_COUNTER_PENALTY = 0.3;
/** A guest this happy who runs out of money leaves pleased rather than complaining. */
const SATISFIED_LEAVER_HAPPINESS = 55;

/**
 * How well a ride's intensity suits a guest: thrill seekers want it wild,
 * relaxers want it gentle. Scales both how much they want the ride and how
 * much fun they get out of it.
 */
function getIntensityFit(personality: VisitorPersonality, intensity: number): number {
  const level = intensity / 100;
  if (personality === 'thrill_seeker') return 0.8 + level * 0.55;
  if (personality === 'relaxer') return 1.3 - level * 0.55;
  return 0.9;
}

const MSG_SICK = ["I think I'm gonna hurl... 🤢", "This place feels gross.", "My stomach hurts.", "I need to sit down."];
const MSG_HUNGER = ["I'm absolutely starving.", "I need a snack, ASAP.", "Where is the nearest food stall? 🍔", "My stomach is growling."];
const MSG_THIRST = ["I'm so parched.", "I really need a drink.", "Where can I get some water? 💧", "Dying of thirst here."];
const MSG_BORED = ["This park needs more thrilling rides. 🎢", "I'm getting kind of bored.", "Is there anything fun to do?", "I expected more action."];
const MSG_SAD = ["I'm not having a great time. 😔", "This park is a letdown.", "I wish I went somewhere else.", "Just want to go home."];
const MSG_SPENT = ["Spent it all, and it was worth it!", "What a night. Time to head home.", "My wallet is empty and I regret nothing. 🎃", "Great park. I'll be back with more cash!"];
const MSG_BROKE = ["I'm completely out of cash.", "Everything is so expensive... 💸", "I spent all my money!", "Can't afford anything else."];
const MSG_EXCITED = ["This ride looks insanely fun! 🤩", "I love the spooky vibes here!", "Frankenstein is hilarious!", "This park is absolutely amazing!", "I'm having the time of my life!"];
const MSG_HAPPY = ["This place is great!", "I love the atmosphere! 🦇", "Best theme park ever!", "So glad I came here today.", "This park is something else!", "Having a great time here.", "Totally worth the visit."];
const MSG_CROWDED = ["It's way too crowded here. 😤", "Need some breathing room.", "Why are there so many people?", "Excuse me, coming through..."];
const MSG_PRICE = ["That's way too expensive! 💰", "What a rip-off!", "I'm not paying that much.", "Prices here are crazy."];
const MSG_FOOD = ["This burger is amazing! 🍔", "Yum, so delicious!", "Best food in the park!", "Exactly what I needed."];
const MSG_DRINK = ["So refreshing! 🥤", "Ah, just what I needed.", "Best drink ever.", "I was so thirsty!"];
const MSG_GIFT = ["I love this souvenir! 🛍️", "Can't wait to show this off.", "This is so cool!", "Money well spent."];
const MSG_RIDE_GREAT = ["That was INCREDIBLE! 🎢", "I need to go again!", "Best ride in the park!", "My heart is still racing!", "That was worth every penny!"];
const MSG_QUEUE_LONG = ["This line is barely moving. ⏳", "How long is this queue?", "Still waiting...", "They need another ride like this."];
const MSG_QUEUE_QUIT = ["Forget it, I'm not waiting any longer!", "This queue is ridiculous. 😤", "I give up on this ride.", "Too slow. I'm out of this line."];
const MSG_QUEUE_FULL = ["The line is way too long.", "No way I'm joining that queue.", "Maybe later, it's packed."];
const MSG_COUNTER_BUSY = ["Too many people at the counter.", "This place is packed, I'll come back.", "Can't even get served here."];
const MSG_RIDE_BROKEN = ["The ride just broke down!", "Seriously? Out of order?", "I waited for nothing."];
const MSG_RIDE_OK = ["Not bad, actually.", "That was pretty fun!", "Glad I tried that.", "Could have been wilder, but okay.", "I'd ride that again.", "Decent ride, honestly.", "Better than I expected!"];

function pickMsg(arr: string[]): string {
  return arr[Math.floor(Math.random() * arr.length)];
}

export class VisitorSystem implements RideOperationsHost {
  private visitors: Map<string, Visitor> = new Map();
  private visitorTargets: Map<string, VisitorTarget> = new Map();
  private visitorDecisionCooldowns: Map<string, number> = new Map();
  private scene: THREE.Scene;
  private pathfinding: PathfindingSystem;
  /** Draws every visitor body with one instanced mesh per kid model. */
  private readonly crowd: VisitorCrowdRenderer;
  private spawnTimer = 0;
  private spawnInterval = 4 + Math.random() * 3;
  private restoreSpawnRemaining = 0;
  private restoreSpawnTimer = 0;
  private restoreSpawnInterval = 0.22;
  private entrancePosition: GridPosition = { x: 0, z: 0 };
  private visitorIdCounter = 0;
  private firstGuestModelIndex = 0;
  private readonly firstGuestModelOrder: VisitorKidNumber[] = [1, 2, 3];
  // Bodies are instanced, so the per-visitor cost is the simulation plus one
  // emoji sprite; the mobile cap stays conservative for low-end phones.
  private readonly maxVisitors = isMobile() ? MAX_VISITORS_MOBILE : MAX_VISITORS_DESKTOP;
  private densityMapCache: Map<number, number> = new Map();
  private densityRefreshTimer = 0;
  private readonly densityRefreshInterval = 0.25;
  /** Reused each frame — avoids allocating a new string[] on every update tick. */
  private readonly toRemoveBuffer: string[] = [];
  /**
   * Scratch GridPosition reused every visitor-loop tick — eliminates one {x,z} allocation
   * per visitor per frame (200 visitors × 60fps = 12 000 objects/sec saved).
   * Never store a reference to this outside the synchronous forEach body.
   */
  private readonly _visitorGridPosScratch: GridPosition = { x: 0, z: 0 };

  /**
   * Pre-allocated candidate scratch arrays — reused across every visitor decision.
   * Reset with .length = 0 before each use; never held beyond the decision call.
   */
  private readonly _rideCandidates:    TargetCandidate[] = [];
  private readonly _shopCandidates:    TargetCandidate[] = [];
  private readonly _serviceCandidates: TargetCandidate[] = [];

  /**
   * Object pools for TargetCandidate — properties are overwritten before each use.
   * Eliminates ~4 000+ short-lived 8-property objects per second at 200 visitors.
   * Each pool grows lazily (push) if ever more buildings than the initial size exist.
   */
  private readonly _rideCandidatePool:    TargetCandidate[] = [];
  private readonly _shopCandidatePool:    TargetCandidate[] = [];
  private readonly _serviceCandidatePool: TargetCandidate[] = [];

  /**
   * Id → entity maps rebuilt only when the array references change.
   * Allows O(1) lookup in handleArrival instead of O(n) .find().
   */
  private ridesById:    Map<string, import('../entities/Ride').Ride>    = new Map();
  private shopsById:    Map<string, import('../entities/Shop').Shop>    = new Map();
  private servicesById: Map<string, import('../entities/Service').Service> = new Map();
  private _lastRidesRef:    unknown = null;
  private _lastShopsRef:    unknown = null;
  private _lastServicesRef: unknown = null;

  /**
   * Tracks when each visitor was first detected off all path tiles with no
   * target and no activity.  If they remain stranded for STUCK_TIMEOUT seconds
   * (path was deleted under them) they are despawned — simulating them finding
   * their own way out.  Cleared when the visitor receives a new path or leaves.
   */
  private readonly visitorStuckTimers = new Map<string, number>();
  private readonly visitorsLeaving = new Set<string>();
  private static readonly STUCK_TIMEOUT = 8; // seconds before forced despawn

  /** Runs every ride's queue → board → run cycle. */
  private readonly rideOps: RideOperationsSystem;
  /** Visitor id → the ride whose line they stand in. */
  private readonly _visitorQueuedAt = new Map<string, Ride>();
  /** Visitor id → the shop or service serving them. Used to track customersCount. */
  private readonly _visitorAtCounter = new Map<string, ShopData | ServiceData>();
  /** Cheapest thing on sale this step; a guest with less than this has nothing left to buy. */
  private cheapestPrice = 0;
  /** Entities of the step being simulated; valid only inside update(). */
  private entities: SimulationEntities | null = null;

  /**
   * Park time in seconds. Advanced by the simulation step, never read from the
   * wall clock, so pause and fast-forward apply to every cooldown and timer.
   */
  private frameNow = 0;

  public onVisitorSpawn: (() => void) | null = null;
  public onVisitorRestoreSpawn: (() => void) | null = null;
  public onVisitorLeave: (() => void) | null = null;
  public onVisitorSpend: ((amount: number) => void) | null = null;
  public onVisitorThought: ((thought: import('../types').FeedMessage) => void) | null = null;
  public onParkWideEvent: ((event: import('../types').FeedMessage) => void) | null = null;
  /** A ride stopped for repairs; `repairCost` is what the park owes for it. */
  public onRideBreakdown: ((ride: RideData, repairCost: number) => void) | null = null;
  private lastGlobalThoughtTime = 0;

  // Leave-spike detection
  private leaveWindowStart = 0;
  private leavesInWindow = 0;
  private lastLeaveSpikeFired = 0;
  private static readonly LEAVE_SPIKE_THRESHOLD = 5;
  private static readonly LEAVE_SPIKE_WINDOW    = 12; // seconds
  private static readonly LEAVE_SPIKE_COOLDOWN  = 25; // seconds between park-event fires

  private applyMood(
    visitor: Visitor,
    mood: VisitorThought,
    options?: { force?: boolean; cooldownSeconds?: number },
    now?: number
  ): void {
    if (options || now !== undefined) {
      visitor.showMoodWithOptions(mood, options, now ?? this.frameNow);
    } else {
      visitor.showMood(mood);
    }

    // Throttle feed emissions: max 1 per 2 s globally to avoid React setState thrash.
    const currentNow = now ?? this.frameNow;
    if (currentNow - this.lastGlobalThoughtTime > 2.0) {
      this.lastGlobalThoughtTime = currentNow;

      let faceMood = 'happy';
      if (mood.kind === 'sick') faceMood = 'dirty';
      else if (mood.kind === 'sad' || mood.kind === 'broke' || mood.kind === 'hunger' || mood.kind === 'thirst' || mood.kind === 'price') faceMood = 'sad';
      else if (mood.kind === 'bored' || mood.kind === 'crowded') faceMood = 'bored';

      this.onVisitorThought?.({
        id: Math.random().toString(36).substring(2, 9),
        emoji: mood.emoji,
        faceImage: `/ui/kid${visitor.kidNumber}_${faceMood}.webp`,
        text: mood.message,
        timestamp: Date.now(),
        kind: mood.kind,
        personality: visitor.data.personality,
      });
    }
  }

  constructor(scene: THREE.Scene, pathfinding: PathfindingSystem, random: () => number = Math.random) {
    this.scene = scene;
    this.pathfinding = pathfinding;
    this.crowd = new VisitorCrowdRenderer(scene, this.maxVisitors);
    this.rideOps = new RideOperationsSystem(random);
  }

  public getMaxVisitors(): number {
    return this.maxVisitors;
  }

  public setEntrancePosition(position: GridPosition): void {
    this.entrancePosition = position;
  }

  public update(deltaTime: number, entities: SimulationEntities): void {
    this.entities = entities;
    this.frameNow += deltaTime;

    if (this.restoreSpawnRemaining > 0) {
      this.restoreSpawnTimer += deltaTime;
      while (
        this.restoreSpawnRemaining > 0 &&
        this.restoreSpawnTimer >= this.restoreSpawnInterval &&
        this.visitors.size < this.maxVisitors
      ) {
        this.restoreSpawnTimer -= this.restoreSpawnInterval;
        this.spawnVisitor(true);
      }
    }

    // Rebuild id-lookup maps only when the array references swap (O(n) rebuild, O(1) lookups).
    if (entities.rides !== this._lastRidesRef) {
      this._lastRidesRef = entities.rides;
      this.ridesById.clear();
      entities.rides.forEach(r => this.ridesById.set(r.data.id, r));
    }
    if (entities.shops !== this._lastShopsRef) {
      this._lastShopsRef = entities.shops;
      this.shopsById.clear();
      entities.shops.forEach(s => this.shopsById.set(s.data.id, s));
    }
    if (entities.services !== this._lastServicesRef) {
      this._lastServicesRef = entities.services;
      this.servicesById.clear();
      entities.services.forEach(s => this.servicesById.set(s.data.id, s));
    }

    this.cheapestPrice = this.findCheapestPrice(entities);

    // Rides first: guests that board this step are already riding when their own update runs.
    this.rideOps.update(deltaTime, entities.rides, this);

    this.spawnTimer += deltaTime;
    if (entities.isOpen && this.spawnTimer >= this.spawnInterval && this.visitors.size < this.maxVisitors) {
      this.spawnVisitor(false);
      this.spawnTimer = 0;
      this.spawnInterval = this.getNextSpawnInterval(entities);
    }

    this.densityRefreshTimer += deltaTime;
    if (this.densityRefreshTimer >= this.densityRefreshInterval) {
      this.densityRefreshTimer = 0;
      this.buildDensityMap();
    }
    const densityMap = this.densityMapCache;
    this.toRemoveBuffer.length = 0;
    const toRemove = this.toRemoveBuffer;
    const now = this.frameNow;
    // Decay factors computed once per step — not once per visitor.
    const moodDecay = Math.pow(0.995, deltaTime * 60);
    const modifierDecay = Math.pow(0.5, deltaTime / HAPPINESS_MODIFIER_HALF_LIFE_SECONDS);

    const gridScratch = this._visitorGridPosScratch;
    this.visitors.forEach((visitor, id) => {
      // worldToGridInto reuses gridScratch — no {x,z} allocation per visitor per frame.
      const visitorGridPos = GridHelper.worldToGridInto(visitor.data.position, gridScratch);
      const localHygieneSupport = entities.getLocalHygieneBonus(visitorGridPos);
      const hygieneDecayMultiplier = THREE.MathUtils.clamp(1 - localHygieneSupport / 100, 0.35, 1);
      visitor.update(deltaTime, hygieneDecayMultiplier, now, moodDecay, modifierDecay);

      // Free the counter spot once the purchase is over.
      const counter = this._visitorAtCounter.get(id);
      if (counter !== undefined && visitor.data.currentActivity !== 'shop' && visitor.data.currentActivity !== 'service') {
        this._visitorAtCounter.delete(id);
        counter.customersCount = Math.max(0, counter.customersCount - 1);
      }

      this.tryShowAmbientMood(visitor, now);

      if (visitor.isQueueing && this.keepQueueing(visitor, entities)) return;

      const distToEntrance = Math.abs(visitorGridPos.x - this.entrancePosition.x) + Math.abs(visitorGridPos.z - this.entrancePosition.z);
      if (this.visitorsLeaving.has(id)) {
        if (!visitor.data.currentActivity && !visitor.data.targetPosition && distToEntrance < 2) {
          toRemove.push(id);
          return;
        }

        if (!visitor.data.currentActivity && !visitor.data.targetPosition) {
          this.visitorTargets.delete(id);
          if (!this.sendVisitorToExit(visitor, visitorGridPos, 'leaving') && this.shouldRemoveStrandedVisitor(id, visitorGridPos, now)) {
            toRemove.push(id);
          }
        }
        return;
      }

      if (!visitor.data.currentActivity) {
        // Out of money, or with too little left for anything the park sells: time to go home.
        if (visitor.data.needs.money <= 0 || visitor.data.needs.money < this.cheapestPrice) {
          if (distToEntrance < 2) {
            toRemove.push(id);
            return;
          }
          if (!this.sendVisitorToExit(visitor, visitorGridPos, 'broke') && this.shouldRemoveStrandedVisitor(id, visitorGridPos, now)) {
            toRemove.push(id);
          }
          return;
        }

        // Natural leave arc: overtime in the park gradually lowers the leave threshold
        const overstayFactor = Math.max(0, visitor.data.timeInPark - visitor.data.naturalLeaveDuration) / 120;
        const leaveThreshold = 15 + overstayFactor * 25;
        if (visitor.data.needs.happiness < leaveThreshold) {
          if (distToEntrance < 2) {
            toRemove.push(id);
            return;
          }
          if (!this.sendVisitorToExit(visitor, visitorGridPos, 'unhappy') && this.shouldRemoveStrandedVisitor(id, visitorGridPos, now)) {
            toRemove.push(id);
          }
          return;
        }
      }

      // If park is closed, visitors head to the entrance and leave gradually
      if (!entities.isOpen) {
        if (distToEntrance < 2) {
          toRemove.push(id);
          return;
        }
      }

      if (!visitor.data.targetPosition && !visitor.data.currentActivity) {
        // Stranding check: if the visitor is off every path tile (e.g. the path
        // beneath them was demolished) they can never get a new target.
        // Track how long they've been stuck; despawn after STUCK_TIMEOUT seconds.
        if (!this.pathfinding.hasPath(visitorGridPos)) {
          if (this.shouldRemoveStrandedVisitor(id, visitorGridPos, now)) {
            toRemove.push(id);
          }
          return; // can't assign activity — skip normal decision logic
        }
        // Visitor is on a valid path tile — clear any stuck timer.
        this.visitorStuckTimers.delete(id);

        const target = this.visitorTargets.get(id);
        if (target) {
          if (this.handleArrival(visitor, target, densityMap, visitorGridPos)) {
            toRemove.push(id);
            return;
          }
          if (!visitor.data.currentActivity) {
            // Pass the already-computed grid pos — avoids a duplicate worldToGrid call inside.
            this.assignNewActivity(visitor, visitorGridPos, entities, densityMap);
            this.visitorDecisionCooldowns.set(id, now + 0.45);
          }
        } else {
          const nextDecisionAt = this.visitorDecisionCooldowns.get(id) ?? 0;
          if (now >= nextDecisionAt) {
            this.assignNewActivity(visitor, visitorGridPos, entities, densityMap);
            this.visitorDecisionCooldowns.set(id, now + 0.6 + Math.random() * 0.4);
          }
        }
      }
    });

    toRemove.forEach(id => {
      this.removeVisitor(id);
      this.onVisitorLeave?.();
    });

    // Push this frame's transforms + walk phases to the instanced crowd meshes.
    this.crowd.sync(this.visitors.values());

    if (toRemove.length > 0) {
      // Roll the leave window forward if it expired
      if (now - this.leaveWindowStart > VisitorSystem.LEAVE_SPIKE_WINDOW) {
        this.leaveWindowStart = now;
        this.leavesInWindow = 0;
      }
      this.leavesInWindow += toRemove.length;

      if (
        this.leavesInWindow >= VisitorSystem.LEAVE_SPIKE_THRESHOLD &&
        now - this.lastLeaveSpikeFired > VisitorSystem.LEAVE_SPIKE_COOLDOWN
      ) {
        const count = this.leavesInWindow;
        this.leavesInWindow = 0;
        this.lastLeaveSpikeFired = now;
        const spikeMsgs = [
          `${count} guests just walked out`,
          `A wave of guests abandoned the park`,
          `${count} visitors left — something's wrong`,
        ];
        this.onParkWideEvent?.({
          id: Math.random().toString(36).substring(2, 9),
          emoji: '🚪',
          text: spikeMsgs[Math.floor(Math.random() * spikeMsgs.length)],
          timestamp: Date.now(),
          kind: 'park_event',
        });
      }
    }
  }

  private handleArrival(
    visitor: Visitor,
    target: VisitorTarget,
    densityMap: Map<number, number>,
    visitorGridPos: GridPosition
  ): boolean {
    this.visitorTargets.delete(visitor.data.id);

    if (target.type === 'exit') {
      this.visitorsLeaving.add(visitor.data.id);
      return true;
    }

    if (target.type === 'ride') {
      const ride = this.ridesById.get(target.id);
      if (!ride) return false;

      visitor.faceWorldPosition(ride.mesh.position);

      if (!this.rideOps.canJoin(ride.data)) {
        // Broken down or the line is full: try something else for a while.
        visitor.avoidRide(ride.data.id, this.frameNow);
        this.showPriorityMood(visitor, {
          kind: 'waiting',
          emoji: '⏳',
          message: pickMsg(ride.data.phase === 'broken' ? MSG_RIDE_BROKEN : MSG_QUEUE_FULL),
          duration: 2.0,
        });
        visitor.adjustHappiness(-2);
        return false;
      }

      const fairness = this.getPriceFairness(ride.data.price, ride.data.valueScore, ride.data.quality);
      if (!this.acceptPrice(visitor, fairness, 'price')) return false;
      if (visitor.data.needs.money < ride.data.price) return false;

      // The ticket is paid at boarding; until then the guest waits in line.
      this.rideOps.join(ride.data, visitor.data.id);
      this._visitorQueuedAt.set(visitor.data.id, ride);
      visitor.startQueueing();
      this.placeQueue(ride);
      return false;
    }

    if (target.type === 'shop') {
      const shop = this.shopsById.get(target.id);
      if (!shop) return false;

      if (this.turnAwayFromBusyCounter(visitor, shop.data)) return false;

      const fairness = this.getPriceFairness(shop.data.price, shop.data.valueScore, shop.data.quality);
      if (!this.acceptPrice(visitor, fairness, 'price')) return false;
      if (visitor.spendMoney(shop.data.price)) {
        visitor.faceWorldPosition(shop.mesh.position);
        this.onVisitorSpend?.(shop.data.price);
        this.occupyCounter(visitor, shop.data);
        // Avoid Object.entries() + forEach() allocation — iterate keys directly.
        for (const key in shop.data.satisfactionEffects) {
          visitor.boostNeed(key as VisitorNeedType, (shop.data.satisfactionEffects as Record<string, number>)[key] ?? 0);
        }
        if (shop.data.shopType === ShopType.GIFT_SHOP) {
          visitor.adjustHappiness(fairness < 0.45 ? -3 : 4);
        } else if (fairness < 0.45) {
          visitor.adjustHappiness(-4);
        }
        let shoppingMsg = pickMsg(MSG_GIFT);
        if (shop.data.shopType === ShopType.FOOD_STALL) shoppingMsg = pickMsg(MSG_FOOD);
        else if (shop.data.shopType === ShopType.DRINK_STAND) shoppingMsg = pickMsg(MSG_DRINK);

        this.applyMood(visitor, {
          kind: 'shopping',
          emoji: this.getShopActivityEmoji(shop.data.shopType),
          message: shoppingMsg,
          duration: SHOP_SERVICE_SECONDS,
        }, { force: true, cooldownSeconds: 2 }, this.frameNow);
        visitor.startActivity('shop', SHOP_SERVICE_SECONDS);
      }
      return false;
    }

    if (target.type === 'service') {
      const service = this.servicesById.get(target.id);
      if (!service) return false;

      if (this.turnAwayFromBusyCounter(visitor, service.data)) return false;

      const fairness = this.getPriceFairness(service.data.price, service.data.valueScore, service.data.quality);
      if (!this.acceptPrice(visitor, fairness, 'price')) return false;
      if (visitor.spendMoney(service.data.price)) {
        visitor.faceWorldPosition(service.mesh.position);
        this.onVisitorSpend?.(service.data.price);
        this.occupyCounter(visitor, service.data);
        for (const key in service.data.satisfactionEffects) {
          visitor.boostNeed(key as VisitorNeedType, (service.data.satisfactionEffects as Record<string, number>)[key] ?? 0);
        }
        if (fairness < 0.5) visitor.adjustHappiness(-2);
        this.applyMood(visitor, {
          kind: 'shopping',
          emoji: '🚻',
          message: 'Using the restroom.',
          duration: RESTROOM_SERVICE_SECONDS,
        }, { force: true, cooldownSeconds: 2 }, this.frameNow);
        visitor.startActivity('service', RESTROOM_SERVICE_SECONDS);
      }
      return false;
    }

    // visitorGridPos is the scratch already computed in the outer update() loop — no extra alloc.
    const localDensity = densityMap.get(GridHelper.getGridKey(visitorGridPos)) ?? 0;
    if (localDensity > 3) {
      this.showPriorityMood(visitor, {
        kind: 'crowded',
        emoji: '😤',
        message: pickMsg(MSG_CROWDED),
        duration: 1.9,
      });
      visitor.adjustHappiness(-2);
    }
    return false;
  }

  // ── Queues ────────────────────────────────────────────────────────────────

  /**
   * Handles a guest standing in a ride's line.
   * @returns true while they keep waiting; false once they are out of the line
   *          and the normal decision logic should take over.
   */
  private keepQueueing(visitor: Visitor, entities: SimulationEntities): boolean {
    const id = visitor.data.id;
    const ride = this._visitorQueuedAt.get(id);

    // The ride was demolished or moved while they waited.
    if (!ride || this.ridesById.get(ride.data.id) !== ride) {
      this._visitorQueuedAt.delete(id);
      visitor.stopQueueing();
      return false;
    }

    if (!entities.isOpen) {
      this.leaveQueue(visitor, ride);
      return false;
    }

    if (visitor.queueWait > visitor.queuePatience) {
      this.leaveQueue(visitor, ride);
      visitor.avoidRide(ride.data.id, this.frameNow);
      visitor.adjustHappiness(-QUEUE_ABANDON_HAPPINESS_PENALTY);
      this.applyMood(visitor, {
        kind: 'waiting',
        emoji: '😤',
        message: pickMsg(ride.data.phase === 'broken' ? MSG_RIDE_BROKEN : MSG_QUEUE_QUIT),
        duration: 2.2,
      }, { force: true, cooldownSeconds: 6 }, this.frameNow);
      return false;
    }

    // Past half their patience they start to grumble, visibly and in the feed.
    if (
      visitor.queueWait > visitor.queuePatience * 0.5 &&
      Math.random() < 0.004 &&
      visitor.canShowMood('waiting', this.frameNow)
    ) {
      this.applyMood(visitor, { kind: 'waiting', emoji: '⏳', message: pickMsg(MSG_QUEUE_LONG), duration: 2.0 });
    }
    return true;
  }

  private leaveQueue(visitor: Visitor, ride: Ride): void {
    this.rideOps.leave(ride.data, visitor.data.id);
    this._visitorQueuedAt.delete(visitor.data.id);
    visitor.stopQueueing();
    this.placeQueue(ride);
  }

  /**
   * Gives every guest in a ride's line a spot to stand on: rows of three that
   * start at the gate and lead away from the ride.
   */
  private placeQueue(ride: Ride): void {
    const data = ride.data;
    const size = RIDE_SIZES[data.rideType];
    const access = data.accessCell;

    // Unit axis from the ride's footprint out through its access cell.
    const nearestX = Math.max(data.position.x, Math.min(access.x, data.position.x + size.width - 1));
    const nearestZ = Math.max(data.position.z, Math.min(access.z, data.position.z + size.height - 1));
    let outX = access.x - nearestX;
    let outZ = access.z - nearestZ;
    if (outX === 0 && outZ === 0) outZ = 1;

    const gate = GridHelper.gridToWorld(access);
    const faceX = ride.mesh.position.x;
    const faceZ = ride.mesh.position.z;

    for (let i = 0; i < data.queue.length; i++) {
      const visitor = this.visitors.get(data.queue[i]);
      if (!visitor) continue;
      const along = QUEUE_FIRST_ROW_OFFSET + Math.floor(i / QUEUE_COLUMNS) * QUEUE_ROW_SPACING;
      const across = ((i % QUEUE_COLUMNS) - 1) * QUEUE_COLUMN_SPACING;
      // (-outZ, outX) is perpendicular to the outward axis.
      visitor.setQueueSpot(
        gate.x + outX * along - outZ * across,
        gate.z + outZ * along + outX * across,
        faceX,
        faceZ
      );
    }
  }

  // ── RideOperationsHost ────────────────────────────────────────────────────

  public boardVisitor(rideData: RideData, visitorId: string): boolean {
    const visitor = this.visitors.get(visitorId);
    if (!visitor || !visitor.isQueueing) return false;

    this._visitorQueuedAt.delete(visitorId);
    visitor.stopQueueing();
    // The price may have gone up while they waited.
    if (!visitor.spendMoney(rideData.price)) return false;
    this.onVisitorSpend?.(rideData.price);

    const decorBonus = Math.min(this.entities?.getLocalDecorationBonus(rideData.accessCell) ?? 0, 20);
    const fit = getIntensityFit(visitor.data.personality, rideData.intensity);
    const funBoost = Math.min(100, rideData.funFactor * (rideData.quality / 60) * (0.5 + 0.5 * fit) + decorBonus);
    visitor.boostFun(funBoost);
    visitor.markRideUsed(rideData.id, this.frameNow);

    const fairness = this.getPriceFairness(rideData.price, rideData.valueScore, rideData.quality);
    visitor.adjustHappiness(
      fairness < 0.45 ? -RIDE_OVERPRICED_HAPPINESS_PENALTY : RIDE_HAPPINESS_BASE + funBoost * RIDE_HAPPINESS_PER_FUN
    );

    // Only some rides produce a feed thought — great rides more often.
    const isGreat = funBoost > 55;
    if (Math.random() < (isGreat ? 0.32 : 0.14)) {
      this.applyMood(visitor, {
        kind: isGreat ? 'excited' : 'happy',
        emoji: '🎢',
        message: isGreat ? pickMsg(MSG_RIDE_GREAT) : pickMsg(MSG_RIDE_OK),
        duration: 2.0,
      }, { cooldownSeconds: 30 }, this.frameNow);
    }
    visitor.startActivity('ride', rideData.duration);
    return true;
  }

  public onQueueChanged(rideData: RideData): void {
    const ride = this.ridesById.get(rideData.id);
    if (ride) this.placeQueue(ride);
  }

  public onBreakdown(rideData: RideData, repairCost: number): void {
    this.onRideBreakdown?.(rideData, repairCost);
  }

  public onRepaired(): void {
    // Nothing to do: the ride takes its queue again on the next step.
  }

  // ── Counters ──────────────────────────────────────────────────────────────

  /** A shop or service with every spot taken turns the guest away. */
  private turnAwayFromBusyCounter(visitor: Visitor, counter: ShopData | ServiceData): boolean {
    if (counter.customersCount < counter.capacity) return false;
    this.showPriorityMood(visitor, {
      kind: 'crowded',
      emoji: '😤',
      message: pickMsg(MSG_COUNTER_BUSY),
      duration: 1.9,
    });
    visitor.adjustHappiness(-2);
    return true;
  }

  private occupyCounter(visitor: Visitor, counter: ShopData | ServiceData): void {
    counter.customersCount += 1;
    this._visitorAtCounter.set(visitor.data.id, counter);
  }

  /** Lowest price of anything on sale, or 0 when the park sells nothing. */
  private findCheapestPrice(entities: SimulationEntities): number {
    let cheapest = Infinity;
    for (let i = 0; i < entities.rides.length; i++) {
      const price = entities.rides[i].data.price;
      if (price > 0 && price < cheapest) cheapest = price;
    }
    for (let i = 0; i < entities.shops.length; i++) {
      const price = entities.shops[i].data.price;
      if (price > 0 && price < cheapest) cheapest = price;
    }
    for (let i = 0; i < entities.services.length; i++) {
      const price = entities.services[i].data.price;
      if (price > 0 && price < cheapest) cheapest = price;
    }
    return cheapest === Infinity ? 0 : cheapest;
  }

  private sendVisitorToExit(visitor: Visitor, currentGridPos: GridPosition, reason: 'broke' | 'unhappy' | 'leaving'): boolean {
    if (!this.pathfinding.hasPath(currentGridPos) || !this.pathfinding.hasPath(this.entrancePosition)) {
      return false;
    }

    const path = this.pathfinding.findPath(currentGridPos, this.entrancePosition);
    if (path.length === 0) return false;

    visitor.setPath(path);
    this.visitorsLeaving.add(visitor.data.id);
    this.visitorTargets.set(visitor.data.id, { type: 'exit', id: reason });
    this.visitorDecisionCooldowns.delete(visitor.data.id);
    this.visitorStuckTimers.delete(visitor.data.id);

    if (reason === 'broke' && visitor.data.needs.happiness >= SATISFIED_LEAVER_HAPPINESS) {
      // Spending the whole budget is a good visit, not a complaint.
      this.showPriorityMood(visitor, { kind: 'happy', emoji: '👋', message: pickMsg(MSG_SPENT), duration: 2.0 });
    } else if (reason === 'broke') {
      this.showPriorityMood(visitor, {
        kind: 'broke',
        emoji: '\u{1F614}',
        message: pickMsg(MSG_BROKE),
        duration: 2.0,
      });
    } else if (reason === 'unhappy') {
      this.showPriorityMood(visitor, {
        kind: 'sad',
        emoji: '\u2639\uFE0F',
        message: pickMsg(MSG_SAD),
        duration: 2.0,
      });
    }

    return true;
  }

  private shouldRemoveStrandedVisitor(id: string, visitorGridPos: GridPosition, now: number): boolean {
    if (this.pathfinding.hasPath(visitorGridPos)) {
      this.visitorStuckTimers.delete(id);
      return false;
    }

    const stuckSince = this.visitorStuckTimers.get(id);
    if (stuckSince === undefined) {
      this.visitorStuckTimers.set(id, now);
      return false;
    }

    return now - stuckSince >= VisitorSystem.STUCK_TIMEOUT;
  }

  public scheduleRestoreVisitors(count: number): void {
    this.restoreSpawnRemaining = Math.max(0, Math.min(Math.round(count), this.maxVisitors));
    this.restoreSpawnTimer = 0;
    if (this.restoreSpawnRemaining > 0) {
      this.firstGuestModelIndex = this.firstGuestModelOrder.length;
    }
  }

  private spawnVisitor(isRestoreSpawn: boolean): void {
    if (!this.pathfinding.hasPath(this.entrancePosition)) return;

    const id = `visitor_${this.visitorIdCounter++}`;
    const forcedKidNumber = isRestoreSpawn ? undefined : this.firstGuestModelOrder[this.firstGuestModelIndex++];
    const visitor = new Visitor(id, this.entrancePosition, this.frameNow, forcedKidNumber);
    if (!isRestoreSpawn && this.entities) {
      // The ticket comes out of the guest's own pocket, and an overpriced one sours the visit.
      const entities = this.entities;
      const pull = getAttractionPull(entities.rides, entities.shops.length, entities.services.length);
      const fairPrice = getFairTicketPrice(entities.parkRating, pull);
      visitor.payEntryTicket(entities.ticketPrice, getTicketHappinessPenalty(entities.ticketPrice, fairPrice));
    }
    this.visitors.set(id, visitor);
    this.visitorDecisionCooldowns.set(id, 0);
    this.scene.add(visitor.mesh);
    if (isRestoreSpawn) {
      this.restoreSpawnRemaining = Math.max(0, this.restoreSpawnRemaining - 1);
      this.onVisitorRestoreSpawn?.();
    } else {
      this.onVisitorSpawn?.();
    }
  }

  private getNextSpawnInterval(entities: SimulationEntities): number {
    const pull = getAttractionPull(entities.rides, entities.shops.length, entities.services.length);
    const arrivals = getArrivalsPerMinute(entities.parkRating, pull, entities.ticketPrice);
    return getSpawnIntervalSeconds(arrivals, Math.random());
  }

  private assignNewActivity(
    visitor: Visitor,
    currentGridPos: GridPosition,
    entities: SimulationEntities,
    densityMap: Map<number, number>
  ): void {
    if (!this.pathfinding.hasPath(currentGridPos)) return;

    const rideChoice = this.selectBestRide(visitor, currentGridPos, entities.rides, densityMap, entities.getLocalDecorationBonus);
    const shopChoice = this.selectBestShop(visitor, currentGridPos, entities.shops, densityMap, entities.getLocalDecorationBonus);
    const serviceChoice = this.selectBestService(visitor, currentGridPos, entities.services, densityMap);

    // Pick best without allocating a temp array — inline three-way comparison
    let best: TargetChoice | null = rideChoice;
    if (shopChoice && (!best || shopChoice.score > best.score)) best = shopChoice;
    if (serviceChoice && (!best || serviceChoice.score > best.score)) best = serviceChoice;

    if (best && best.score > 0.12 && entities.isOpen) {
      visitor.setPath(best.path);
      this.visitorTargets.set(visitor.data.id, { type: best.type, id: best.id });
      visitor.setThought(null);
      return;
    }

    this.visitorTargets.delete(visitor.data.id);
    // If closed or no good activity, either head to entrance (if closed) or wander
    const targetPos = entities.isOpen ? this.pathfinding.getRandomPathPosition() : this.entrancePosition;
    if (!targetPos) return;

    const path = this.pathfinding.findPath(currentGridPos, targetPos);
    if (path.length > 0) {
      visitor.setPath(path);
      const wanderType = entities.isOpen ? 'wander' : 'leaving';
      this.visitorTargets.set(visitor.data.id, { type: 'wander', id: `${wanderType}:${targetPos.x},${targetPos.z}` });
      if (entities.isOpen && (densityMap.get(GridHelper.getGridKey(currentGridPos)) ?? 0) > 3) {
        this.showPriorityMood(visitor, {
          kind: 'crowded',
          emoji: '😤',
          message: 'Need some breathing room.',
          duration: 1.8,
        });
      }
    }
  }

  private selectBestRide(
    visitor: Visitor,
    current: GridPosition,
    rides: Ride[],
    densityMap: Map<number, number>,
    getLocalDecorationBonus: (position: GridPosition) => number
  ): TargetChoice | null {
    const funNeed = (100 - visitor.data.needs.fun) / 100;
    if (funNeed < 0.12) return null;

    const p = visitor.data.personality;

    // Reuse pre-allocated scratch array + object pool — zero allocations per decision.
    const rideCandidates = this._rideCandidates;
    rideCandidates.length = 0;
    for (const ride of rides) {
      if (!visitor.canUseRide(ride.data.id, this.frameNow)) continue;
      // Broken down, or the line is as long as it gets.
      if (!this.rideOps.canJoin(ride.data)) continue;
      const personalityMult = getIntensityFit(p, ride.data.intensity);
      const useCount = visitor.data.rideUseCounts[ride.data.id] ?? 0;
      const varietyPenalty = Math.min(useCount * 0.12, 0.4);
      const idx = rideCandidates.length;
      // Grow pool lazily on first few playthroughs, then always reuses.
      if (idx >= this._rideCandidatePool.length) {
        this._rideCandidatePool.push({ id: '', type: 'ride', accessCell: { x: 0, z: 0 }, baseNeedScore: 0, price: 0, valueScore: 0, quality: 0, decorationBonus: 0, waitPenalty: 0 });
      }
      const c = this._rideCandidatePool[idx];
      c.id = ride.data.id;
      c.type = 'ride';
      c.accessCell = ride.data.accessCell;
      c.baseNeedScore = funNeed * (ride.data.funFactor / 40) * personalityMult * (1 - varietyPenalty);
      c.price = ride.data.price;
      c.valueScore = ride.data.valueScore;
      c.quality = ride.data.quality;
      c.decorationBonus = getLocalDecorationBonus(ride.data.accessCell);
      c.waitPenalty = Math.min(this.rideOps.estimateWaitSeconds(ride.data) / WAIT_PENALTY_SECONDS, 1) * WAIT_PENALTY_MAX;
      rideCandidates.push(c);
    }
    return this.pickBestTarget(rideCandidates, current, visitor, densityMap);
  }

  private selectBestShop(
    visitor: Visitor,
    current: GridPosition,
    shops: Shop[],
    densityMap: Map<number, number>,
    getLocalDecorationBonus: (position: GridPosition) => number
  ): TargetChoice | null {
    const hungerNeed = (100 - visitor.data.needs.hunger) / 100;
    const thirstNeed = (100 - visitor.data.needs.thirst) / 100;
    const giftNeed = visitor.data.needs.money > 20 && visitor.data.needs.happiness > 40
      ? (visitor.data.needs.happiness / 100) * 0.4
      : 0;

    const p = visitor.data.personality;
    const foodMult = p === 'foodie' ? 1.4 : 1.0;
    const giftMult = p === 'relaxer' ? 1.2 : p === 'thrill_seeker' ? 0.75 : 1.0;

    // Reuse pre-allocated scratch array + object pool — zero allocations per decision.
    const shopCandidates = this._shopCandidates;
    shopCandidates.length = 0;
    for (const shop of shops) {
      let needScore: number;
      let personalityMult: number;
      if (shop.data.shopType === ShopType.FOOD_STALL) {
        needScore = hungerNeed;
        personalityMult = foodMult;
      } else if (shop.data.shopType === ShopType.DRINK_STAND) {
        needScore = thirstNeed;
        personalityMult = foodMult;
      } else {
        needScore = giftNeed;
        personalityMult = giftMult;
      }
      const idx = shopCandidates.length;
      if (idx >= this._shopCandidatePool.length) {
        this._shopCandidatePool.push({ id: '', type: 'shop', accessCell: { x: 0, z: 0 }, baseNeedScore: 0, price: 0, valueScore: 0, quality: 0, decorationBonus: 0, waitPenalty: 0 });
      }
      const c = this._shopCandidatePool[idx];
      c.id = shop.data.id;
      c.type = 'shop';
      c.accessCell = shop.data.accessCell;
      c.baseNeedScore = needScore * (shop.data.quality / 55) * personalityMult;
      c.price = shop.data.price;
      c.valueScore = shop.data.valueScore;
      c.quality = shop.data.quality;
      c.decorationBonus = getLocalDecorationBonus(shop.data.accessCell);
      c.waitPenalty = shop.data.customersCount >= shop.data.capacity ? BUSY_COUNTER_PENALTY : 0;
      shopCandidates.push(c);
    }
    return this.pickBestTarget(shopCandidates, current, visitor, densityMap);
  }

  private selectBestService(
    visitor: Visitor,
    current: GridPosition,
    services: Service[],
    densityMap: Map<number, number>
  ): TargetChoice | null {
    const hygieneNeed = (100 - visitor.data.needs.hygiene) / 100;
    if (hygieneNeed < 0.1) return null;

    // Reuse pre-allocated scratch array + object pool — zero allocations per decision.
    const serviceCandidates = this._serviceCandidates;
    serviceCandidates.length = 0;
    for (const service of services) {
      const idx = serviceCandidates.length;
      if (idx >= this._serviceCandidatePool.length) {
        this._serviceCandidatePool.push({ id: '', type: 'service', accessCell: { x: 0, z: 0 }, baseNeedScore: 0, price: 0, valueScore: 0, quality: 0, decorationBonus: 0, waitPenalty: 0 });
      }
      const c = this._serviceCandidatePool[idx];
      c.id = service.data.id;
      c.type = 'service';
      c.accessCell = service.data.accessCell;
      c.baseNeedScore = hygieneNeed * (service.data.quality / 50);
      c.price = service.data.price;
      c.valueScore = Math.max(1, service.data.valueScore);
      c.quality = service.data.quality;
      c.decorationBonus = 0;
      c.waitPenalty = service.data.customersCount >= service.data.capacity ? BUSY_COUNTER_PENALTY : 0;
      serviceCandidates.push(c);
    }
    return this.pickBestTarget(serviceCandidates, current, visitor, densityMap);
  }

  private pickBestTarget(
    candidates: TargetCandidate[],
    current: GridPosition,
    visitor: Visitor,
    densityMap: Map<number, number>
  ): TargetChoice | null {
    // Phase 1: score every candidate using cheap Manhattan distance (no A*).
    // This avoids O(buildings) A* calls per visitor per frame.
    let bestCandidate: (typeof candidates)[0] | null = null;
    let bestHeuristicScore = -Infinity;

    // Relaxers tolerate crowds better; thrill-seekers prefer busy, exciting areas
    const crowdSensitivity = visitor.data.personality === 'relaxer' ? 0.5
                           : visitor.data.personality === 'thrill_seeker' ? 1.1
                           : 1.0;

    for (const candidate of candidates) {
      if (candidate.baseNeedScore <= 0 || visitor.data.needs.money < candidate.price) continue;

      const manhattanDist = GridHelper.getDistance(current, candidate.accessCell);
      if (manhattanDist === 0) continue; // Already standing on access cell

      const fairness = this.getPriceFairness(candidate.price, candidate.valueScore, candidate.quality);
      const density = densityMap.get(GridHelper.getGridKey(candidate.accessCell)) ?? 0;
      const travelPenalty = Math.min(manhattanDist / 30, 0.45);
      const densityPenalty = Math.min(density * 0.08, 0.32) * crowdSensitivity;
      const decorBonus = Math.min(candidate.decorationBonus / 40, 0.18);
      const score = candidate.baseNeedScore * 0.6 + fairness * 0.25 + decorBonus - travelPenalty - densityPenalty - candidate.waitPenalty;

      if (score > bestHeuristicScore) {
        bestHeuristicScore = score;
        bestCandidate = candidate;
      }
    }

    if (!bestCandidate || bestHeuristicScore <= 0) return null;

    // Phase 2: run A* only for the winning candidate.
    const path = this.pathfinding.findPath(current, bestCandidate.accessCell);
    if (path.length <= 1) return null;

    return { id: bestCandidate.id, type: bestCandidate.type, score: bestHeuristicScore, path };
  }

  private getPriceFairness(price: number, valueScore: number, quality: number): number {
    const expectedPrice = 1.5 + valueScore * 0.75 + quality * 0.045;
    return Math.max(0.1, Math.min(1, expectedPrice / Math.max(price, 1)));
  }

  private acceptPrice(visitor: Visitor, fairness: number, thoughtType: 'price'): boolean {
    // moodMomentum [-1,+1] shifts tolerance: happy streak = more willing to spend
    const momentumBonus = visitor.data.moodMomentum * 0.07;
    const happinessBonus = visitor.data.needs.happiness / 625;
    const priceTolerance = Math.max(0.08, Math.min(0.94, 0.18 + fairness * 0.62 + happinessBonus + momentumBonus));
    if (Math.random() <= priceTolerance) {
      visitor.clearMood('price');
      return true;
    }

    this.showPriorityMood(visitor, {
      kind: thoughtType,
      emoji: '💸',
      message: pickMsg(MSG_PRICE),
      duration: 2.1,
    });
    visitor.adjustHappiness(-3);
    return false;
  }

  private showPriorityMood(visitor: Visitor, mood: VisitorThought): void {
    if (!visitor.canShowMood(mood.kind)) return;
    this.applyMood(visitor, mood);
  }

  private tryShowAmbientMood(visitor: Visitor, now: number): void {
    const needs = visitor.data.needs;
    const r = Math.random();

    // Inline checks — no array allocation. Each branch short-circuits as soon as one mood fires.
    const sickSeverity = THREE.MathUtils.clamp((18 - needs.hygiene) / 14, 0, 1);
    if (sickSeverity > 0 && visitor.canShowMood('sick', now) && r < 0.003 + sickSeverity * 0.012) {
      this.applyMood(visitor, { kind: 'sick', emoji: '🤢', message: pickMsg(MSG_SICK), duration: 2.1 });
      return;
    }

    const hungerSeverity = THREE.MathUtils.clamp((55 - needs.hunger) / 35, 0, 1);
    if (hungerSeverity > 0 && visitor.canShowMood('hunger', now) && r < 0.008 + hungerSeverity * 0.02) {
      this.applyMood(visitor, { kind: 'hunger', emoji: '🍔', message: pickMsg(MSG_HUNGER), duration: 1.9 });
      return;
    }

    const thirstSeverity = THREE.MathUtils.clamp((60 - needs.thirst) / 35, 0, 1);
    if (thirstSeverity > 0 && visitor.canShowMood('thirst', now) && r < 0.008 + thirstSeverity * 0.02) {
      this.applyMood(visitor, { kind: 'thirst', emoji: '🥤', message: pickMsg(MSG_THIRST), duration: 1.9 });
      return;
    }

    const boredSeverity = THREE.MathUtils.clamp((40 - needs.fun) / 25, 0, 1);
    if (boredSeverity > 0 && visitor.canShowMood('bored', now) && r < 0.005 + boredSeverity * 0.012) {
      this.applyMood(visitor, { kind: 'bored', emoji: '🥱', message: pickMsg(MSG_BORED), duration: 1.8 });
      return;
    }

    const sadSeverity = THREE.MathUtils.clamp((38 - needs.happiness) / 22, 0, 1);
    if (sadSeverity > 0 && visitor.canShowMood('sad', now) && r < 0.004 + sadSeverity * 0.01) {
      this.applyMood(visitor, { kind: 'sad', emoji: '☹️', message: pickMsg(MSG_SAD), duration: 1.8 });
      return;
    }

    const brokeSeverity = THREE.MathUtils.clamp((12 - needs.money) / 10, 0, 1);
    if (brokeSeverity > 0 && visitor.canShowMood('broke', now) && r < 0.006 + brokeSeverity * 0.015) {
      this.applyMood(visitor, { kind: 'broke', emoji: '😔', message: pickMsg(MSG_BROKE), duration: 1.8 });
      return;
    }

    const excitedSeverity = THREE.MathUtils.clamp((needs.happiness - 88) / 10, 0, 1);
    if (excitedSeverity > 0 && visitor.canShowMood('excited', now) && r < 0.001 + excitedSeverity * 0.004) {
      this.applyMood(visitor, { kind: 'excited', emoji: '🤩', message: pickMsg(MSG_EXCITED), duration: 2.0 });
      return;
    }

    const happySeverity = THREE.MathUtils.clamp((needs.happiness - 78) / 18, 0, 1);
    if (happySeverity > 0 && visitor.canShowMood('happy', now) && r < 0.0015 + happySeverity * 0.003) {
      this.applyMood(visitor, { kind: 'happy', emoji: '😊', message: pickMsg(MSG_HAPPY), duration: 1.7 });
    }
  }

  private getShopActivityEmoji(type: ShopType): string {
    switch (type) {
      case ShopType.FOOD_STALL:
        return '🍲';
      case ShopType.DRINK_STAND:
        return '🥤';
      case ShopType.GIFT_SHOP:
        return '🛍️';
      default:
        return '🛒';
    }
  }

  private buildDensityMap(): void {
    this.densityMapCache.clear();
    this.visitors.forEach(visitor => {
      // worldToGridKey skips the intermediate {x,z} object entirely.
      const key = GridHelper.worldToGridKey(visitor.data.position);
      this.densityMapCache.set(key, (this.densityMapCache.get(key) ?? 0) + 1);
    });
  }

  public removeVisitor(id: string): void {
    const visitor = this.visitors.get(id);
    if (!visitor) return;

    const queuedAt = this._visitorQueuedAt.get(id);
    if (queuedAt !== undefined) this.leaveQueue(visitor, queuedAt);

    const counter = this._visitorAtCounter.get(id);
    if (counter !== undefined) {
      this._visitorAtCounter.delete(id);
      counter.customersCount = Math.max(0, counter.customersCount - 1);
    }

    this.scene.remove(visitor.mesh);
    visitor.dispose();
    this.visitors.delete(id);
    this.visitorTargets.delete(id);
    this.visitorDecisionCooldowns.delete(id);
    this.visitorStuckTimers.delete(id);
    this.visitorsLeaving.delete(id);
  }

  public getVisitorCount(): number {
    return this.visitors.size;
  }

  public getAverageHappiness(): number {
    if (this.visitors.size === 0) return 50;
    let total = 0;
    this.visitors.forEach(visitor => {
      total += visitor.data.needs.happiness;
    });
    return total / this.visitors.size;
  }

  public clear(): void {
    this.visitors.forEach(visitor => {
      this.scene.remove(visitor.mesh);
      visitor.dispose();
    });
    this.visitors.clear();
    this.visitorTargets.clear();
    this.visitorDecisionCooldowns.clear();
    this.visitorStuckTimers.clear();
    this.visitorsLeaving.clear();
    this._visitorQueuedAt.clear();
    this._visitorAtCounter.clear();
    this.frameNow = 0;
    this.spawnTimer = 0;
    this.spawnInterval = 4 + Math.random() * 3;
    this.firstGuestModelIndex = 0;
    this.restoreSpawnRemaining = 0;
    this.restoreSpawnTimer = 0;
    this.densityMapCache.clear();
    this.densityRefreshTimer = 0;
    this.crowd.reset();
  }

  /** Loads the visitor models ahead of the first spawn. */
  public preloadVisuals(): Promise<void> {
    return this.crowd.preload();
  }

  /** Textures the renderer should upload during warm-up. */
  public getWarmupTextures(): THREE.Texture[] {
    return this.crowd.getTextures();
  }

  /** Removes every visitor and frees the shared crowd models. */
  public dispose(): void {
    this.clear();
    this.crowd.dispose();
  }
}
