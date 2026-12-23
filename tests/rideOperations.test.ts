import { describe, expect, it } from 'vitest';
import { RIDE_STATS } from '../src/data/rides';
import {
  BREAKDOWN_REPAIR_COST_RATIO,
  RIDE_BOARDING_SECONDS,
  RIDE_FULL_BOARDING_SECONDS,
} from '../src/data/simulation';
import { RideOperationsHost, RideOperationsSystem } from '../src/systems/RideOperationsSystem';
import { BuildingType, RideData, RideType } from '../src/types';

function makeRide(rideType: RideType, overrides: Partial<RideData> = {}): RideData {
  return {
    id: 'ride_test',
    type: BuildingType.RIDE,
    position: { x: 0, z: 0 },
    cost: 1000,
    quality: 60,
    valueScore: 6,
    rideType,
    price: 9,
    ...RIDE_STATS[rideType],
    queue: [],
    accessCell: { x: 0, z: 1 },
    ridersCount: 0,
    phase: 'idle',
    phaseTimer: 0,
    ...overrides,
  } as RideData;
}

interface RecordingHost extends RideOperationsHost {
  boarded: string[];
  breakdowns: number[];
  repairs: number;
  refuse: Set<string>;
}

function makeHost(): RecordingHost {
  const host: RecordingHost = {
    boarded: [],
    breakdowns: [],
    repairs: 0,
    refuse: new Set(),
    boardVisitor: (_ride, visitorId) => {
      if (host.refuse.has(visitorId)) return false;
      host.boarded.push(visitorId);
      return true;
    },
    onQueueChanged: () => undefined,
    onBreakdown: (_ride, cost) => { host.breakdowns.push(cost); },
    onRepaired: () => { host.repairs += 1; },
  };
  return host;
}

/** Steps the system in 0.1 s ticks, as the game does. */
function run(ops: RideOperationsSystem, ride: RideData, host: RideOperationsHost, seconds: number): void {
  for (let t = 0; t < seconds * 10; t++) ops.update(0.1, [{ data: ride }], host);
}

const NEVER_BREAKS = () => 0.999;
const ALWAYS_BREAKS = () => 0;

describe('RideOperationsSystem', () => {
  it('boards no more guests per cycle than the ride holds', () => {
    const ops = new RideOperationsSystem(NEVER_BREAKS);
    const ride = makeRide(RideType.CAROUSEL);
    const host = makeHost();
    for (let i = 0; i < ride.capacity + 3; i++) expect(ops.join(ride, `v${i}`)).toBe(true);

    run(ops, ride, host, RIDE_FULL_BOARDING_SECONDS + 0.5);

    expect(ride.phase).toBe('running');
    expect(ride.ridersCount).toBe(ride.capacity);
    expect(host.boarded).toHaveLength(ride.capacity);
    expect(ride.queue).toEqual(['v6', 'v7', 'v8']);
  });

  it('boards in arrival order and takes the rest on the next cycle', () => {
    const ops = new RideOperationsSystem(NEVER_BREAKS);
    const ride = makeRide(RideType.CAROUSEL);
    const host = makeHost();
    for (let i = 0; i < ride.capacity + 2; i++) ops.join(ride, `v${i}`);

    run(ops, ride, host, RIDE_FULL_BOARDING_SECONDS + ride.duration + RIDE_BOARDING_SECONDS + 1);

    expect(host.boarded).toEqual(['v0', 'v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7']);
    expect(ride.queue).toHaveLength(0);
    expect(ride.ridersCount).toBe(2);
  });

  it('waits out the boarding window before leaving half empty', () => {
    const ops = new RideOperationsSystem(NEVER_BREAKS);
    const ride = makeRide(RideType.CAROUSEL);
    const host = makeHost();
    ops.join(ride, 'early');

    run(ops, ride, host, RIDE_BOARDING_SECONDS - 0.5);
    expect(ride.phase).toBe('boarding');
    ops.join(ride, 'late');
    run(ops, ride, host, 1);

    expect(ride.phase).toBe('running');
    expect(host.boarded).toEqual(['early', 'late']);
  });

  it('stays idle with nobody in line', () => {
    const ops = new RideOperationsSystem(NEVER_BREAKS);
    const ride = makeRide(RideType.FERRIS_WHEEL);
    run(ops, ride, makeHost(), 60);
    expect(ride.phase).toBe('idle');
    expect(ride.ridersCount).toBe(0);
  });

  it('skips a guest who can no longer ride without losing the seat', () => {
    const ops = new RideOperationsSystem(NEVER_BREAKS);
    const ride = makeRide(RideType.CAROUSEL);
    const host = makeHost();
    host.refuse.add('broke');
    ['a', 'broke', 'b'].forEach(id => ops.join(ride, id));

    run(ops, ride, host, RIDE_BOARDING_SECONDS + 0.5);

    expect(host.boarded).toEqual(['a', 'b']);
    expect(ride.ridersCount).toBe(2);
    expect(ride.queue).toHaveLength(0);
  });

  it('closes the line once it is full', () => {
    const ops = new RideOperationsSystem(NEVER_BREAKS);
    const ride = makeRide(RideType.CAROUSEL);
    const max = RideOperationsSystem.maxQueueLength(ride);
    for (let i = 0; i < max; i++) expect(ops.join(ride, `v${i}`)).toBe(true);
    expect(ops.canJoin(ride)).toBe(false);
    expect(ops.join(ride, 'one-too-many')).toBe(false);
    expect(ride.queue).toHaveLength(max);
  });

  it('lets a guest give up their place', () => {
    const ops = new RideOperationsSystem(NEVER_BREAKS);
    const ride = makeRide(RideType.CAROUSEL);
    ['a', 'b', 'c'].forEach(id => ops.join(ride, id));
    expect(ops.leave(ride, 'b')).toBe(true);
    expect(ops.leave(ride, 'b')).toBe(false);
    expect(ride.queue).toEqual(['a', 'c']);
  });

  it('estimates a longer wait for a longer line', () => {
    const ops = new RideOperationsSystem(NEVER_BREAKS);
    const ride = makeRide(RideType.CAROUSEL);
    const empty = ops.estimateWaitSeconds(ride);
    for (let i = 0; i < ride.capacity * 2; i++) ops.join(ride, `v${i}`);
    expect(ops.estimateWaitSeconds(ride)).toBeGreaterThan(empty + ride.duration);
  });

  it('breaks down, bills the repair, turns guests away and reopens', () => {
    const ops = new RideOperationsSystem(ALWAYS_BREAKS);
    const ride = makeRide(RideType.ROLLER_COASTER, { cost: 6500 });
    const host = makeHost();
    ops.join(ride, 'rider');

    run(ops, ride, host, RIDE_BOARDING_SECONDS + ride.duration + 0.5);

    expect(ride.phase).toBe('broken');
    expect(ride.ridersCount).toBe(0);
    expect(host.breakdowns).toEqual([Math.round(6500 * BREAKDOWN_REPAIR_COST_RATIO)]);
    expect(ops.canJoin(ride)).toBe(false);

    run(ops, ride, host, 40);
    expect(ride.phase).toBe('idle');
    expect(host.repairs).toBe(1);
    expect(ops.canJoin(ride)).toBe(true);
  });

  it('breaks an unreliable ride more often than a reliable one', () => {
    const breakdownsOver = (rideType: RideType): number => {
      let seed = 7;
      const random = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 4294967296;
      };
      const ops = new RideOperationsSystem(random);
      const ride = makeRide(rideType);
      const host = makeHost();
      for (let cycle = 0; cycle < 4000; cycle++) {
        if (ride.phase === 'idle' && ride.queue.length === 0) ops.join(ride, `v${cycle}`);
        ops.update(5, [{ data: ride }], host);
      }
      return host.breakdowns.length;
    };
    expect(breakdownsOver(RideType.ROLLER_COASTER)).toBeGreaterThan(breakdownsOver(RideType.CAROUSEL) * 2);
  });
});
