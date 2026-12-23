import { RideData } from '../types';
import {
  BREAKDOWN_CHANCE_FACTOR,
  BREAKDOWN_REPAIR_COST_RATIO,
  BREAKDOWN_REPAIR_SECONDS,
  RIDE_BOARDING_SECONDS,
  RIDE_FULL_BOARDING_SECONDS,
  RIDE_MIN_QUEUE_LENGTH,
  RIDE_QUEUE_CAPACITY_MULTIPLIER,
} from '../data/simulation';

/** What the ride cycle needs from whoever owns the guests and the money. */
export interface RideOperationsHost {
  /** Puts a queued guest on the ride. Returns false if that guest can no longer ride. */
  boardVisitor(ride: RideData, visitorId: string): boolean;
  /** The line changed, so the guests still in it need new standing spots. */
  onQueueChanged(ride: RideData): void;
  onBreakdown(ride: RideData, repairCost: number): void;
  onRepaired(ride: RideData): void;
}

/**
 * Runs every ride as a batch machine: guests queue at the gate, the front of
 * the line boards up to `capacity`, the cycle runs for `duration`, repeat.
 * A ride therefore serves a limited number of guests per minute, which is what
 * makes a growing park need more rides.
 *
 * All state lives on `RideData`, so demolishing a ride needs no clean-up here.
 * No rendering and no guest objects: guests are plain ids, reached through the host.
 */
export class RideOperationsSystem {
  constructor(private readonly random: () => number = Math.random) {}

  public static maxQueueLength(ride: RideData): number {
    return Math.max(RIDE_MIN_QUEUE_LENGTH, Math.ceil(ride.capacity * RIDE_QUEUE_CAPACITY_MULTIPLIER));
  }

  /** Whether a new guest may join the line right now. */
  public canJoin(ride: RideData): boolean {
    return ride.phase !== 'broken' && ride.queue.length < RideOperationsSystem.maxQueueLength(ride);
  }

  public join(ride: RideData, visitorId: string): boolean {
    if (!this.canJoin(ride)) return false;
    ride.queue.push(visitorId);
    return true;
  }

  public leave(ride: RideData, visitorId: string): boolean {
    const index = ride.queue.indexOf(visitorId);
    if (index < 0) return false;
    ride.queue.splice(index, 1);
    return true;
  }

  /** Seconds a guest joining the back of the line would wait before boarding. */
  public estimateWaitSeconds(ride: RideData): number {
    const cycleSeconds = ride.duration + RIDE_BOARDING_SECONDS;
    const cyclesAhead = Math.floor(ride.queue.length / Math.max(1, ride.capacity));
    const currentPhase = ride.phase === 'idle' ? RIDE_BOARDING_SECONDS : ride.phaseTimer;
    return currentPhase + cyclesAhead * cycleSeconds;
  }

  public update(deltaTime: number, rides: ReadonlyArray<{ data: RideData }>, host: RideOperationsHost): void {
    for (let i = 0; i < rides.length; i++) {
      this.updateRide(deltaTime, rides[i].data, host);
    }
  }

  private updateRide(deltaTime: number, ride: RideData, host: RideOperationsHost): void {
    switch (ride.phase) {
      case 'idle':
        if (ride.queue.length > 0) {
          ride.phase = 'boarding';
          ride.phaseTimer = RIDE_BOARDING_SECONDS;
        }
        return;

      case 'boarding':
        if (ride.queue.length === 0) {
          ride.phase = 'idle';
          ride.phaseTimer = 0;
          return;
        }
        // A full train leaves early instead of waiting out the window.
        if (ride.queue.length >= ride.capacity) {
          ride.phaseTimer = Math.min(ride.phaseTimer, RIDE_FULL_BOARDING_SECONDS);
        }
        ride.phaseTimer -= deltaTime;
        if (ride.phaseTimer <= 0) this.dispatch(ride, host);
        return;

      case 'running':
        ride.phaseTimer -= deltaTime;
        if (ride.phaseTimer <= 0) this.finishCycle(ride, host);
        return;

      case 'broken':
        ride.phaseTimer -= deltaTime;
        if (ride.phaseTimer <= 0) {
          ride.phase = 'idle';
          ride.phaseTimer = 0;
          host.onRepaired(ride);
        }
        return;
    }
  }

  /** Loads the front of the line and starts the cycle. */
  private dispatch(ride: RideData, host: RideOperationsHost): void {
    let taken = 0;
    let boarded = 0;
    while (taken < ride.queue.length && boarded < ride.capacity) {
      if (host.boardVisitor(ride, ride.queue[taken])) boarded++;
      taken++;
    }
    ride.queue.splice(0, taken);
    host.onQueueChanged(ride);

    if (boarded === 0) {
      ride.phase = 'idle';
      ride.phaseTimer = 0;
      return;
    }
    ride.ridersCount = boarded;
    ride.phase = 'running';
    ride.phaseTimer = ride.duration;
  }

  private finishCycle(ride: RideData, host: RideOperationsHost): void {
    ride.ridersCount = 0;

    const breakdownChance = ((100 - ride.reliability) / 100) * BREAKDOWN_CHANCE_FACTOR;
    if (this.random() < breakdownChance) {
      const { min, max } = BREAKDOWN_REPAIR_SECONDS;
      ride.phase = 'broken';
      ride.phaseTimer = min + this.random() * (max - min);
      host.onBreakdown(ride, Math.round(ride.cost * BREAKDOWN_REPAIR_COST_RATIO));
      return;
    }

    ride.phase = 'idle';
    ride.phaseTimer = 0;
  }
}
