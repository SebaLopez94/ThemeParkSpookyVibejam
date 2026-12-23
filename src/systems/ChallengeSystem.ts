import { INITIAL_CHALLENGES } from '../data/progression';
import { ChallengeState, SimulationSnapshot } from '../types';
import { PRESTIGE_MAX, PRESTIGE_PER_REWARD_STAR } from '../data/simulation';

export class ChallengeSystem {
  private challenges: ChallengeState[] = this.createInitialChallenges();
  private streaks: Map<string, number> = new Map();
  private listeners: Set<(state: ChallengeState[]) => void> = new Set();

  /**
   * Cached deep-clone of all challenges — rebuilt only when internal state mutates.
   * Prevents 30+ object allocations per second when notify() fires every update tick.
   */
  private cachedState: ChallengeState[] | null = null;

  /** Pre-allocated buffer for newly-completed challenges returned from update(). */
  private readonly completedBuffer: ChallengeState[] = [];

  private invalidateSnapshot(): void { this.cachedState = null; }

  private createInitialChallenges(): ChallengeState[] {
    return INITIAL_CHALLENGES.map(challenge => ({
      ...challenge,
      reward: { ...challenge.reward },
      progress: 0,
      completed: false,
      claimed: false
    }));
  }

  /**
   * Permanent rating bonus earned so far: every claimed challenge adds its
   * reward stars, converted to rating points and capped.
   */
  public getPrestige(): number {
    let stars = 0;
    for (let i = 0; i < this.challenges.length; i++) {
      if (this.challenges[i].claimed) stars += this.challenges[i].reward.rating;
    }
    return Math.min(PRESTIGE_MAX, stars * PRESTIGE_PER_REWARD_STAR);
  }

  public getState(): ChallengeState[] {
    if (!this.cachedState) {
      this.cachedState = this.challenges.map(c => ({ ...c, reward: { ...c.reward } }));
    }
    return this.cachedState;
  }

  /**
   * Restores progress from a save. The current challenge list is the base and
   * saved entries are matched by id, so a save from an older version keeps its
   * progress and still gains any challenge added since.
   */
  public restoreSaveData(state: ChallengeState[]): void {
    const savedById = new Map(state.map(challenge => [challenge.id, challenge]));
    this.challenges = this.createInitialChallenges().map(challenge => {
      const saved = savedById.get(challenge.id);
      if (!saved) return challenge;
      // A challenge finished under an older, lower target is still finished.
      const progress = saved.completed ? Math.max(saved.progress, challenge.target) : saved.progress;
      return { ...challenge, progress, completed: saved.completed, claimed: saved.claimed };
    });
    this.streaks.clear();
    this.invalidateSnapshot();
    this.notify();
  }

  public reset(): void {
    this.challenges = this.createInitialChallenges();
    this.streaks.clear();
    this.invalidateSnapshot();
    this.notify();
  }

  public update(deltaTime: number, snapshot: SimulationSnapshot): ChallengeState[] {
    // Reuse the pre-allocated buffer — avoids one array allocation per update tick.
    this.completedBuffer.length = 0;
    // Challenges will be mutated below; invalidate the snapshot cache up front.
    this.invalidateSnapshot();

    this.challenges.forEach(challenge => {
      if (challenge.claimed) return;

      switch (challenge.type) {
        case 'visitor_count':
          challenge.progress = Math.min(snapshot.totalVisitors, challenge.target);
          break;
        case 'active_visitors':
          challenge.progress = Math.min(snapshot.activeVisitors, challenge.target);
          break;
        case 'build_count':
          challenge.progress = Math.min(snapshot.serviceAndDecorationCount, challenge.target);
          break;
        case 'decoration_count':
          challenge.progress = Math.min(snapshot.decorationCount, challenge.target);
          break;
        case 'service_count':
          challenge.progress = Math.min(snapshot.serviceCount, challenge.target);
          break;
        case 'happiness_streak': {
          const holding = snapshot.averageHappiness >= challenge.target
            && snapshot.activeVisitors >= (challenge.minVisitors ?? 0);
          const current = holding ? (this.streaks.get(challenge.id) ?? 0) + deltaTime : 0;
          this.streaks.set(challenge.id, current);
          challenge.progress = Math.min(current, challenge.duration ?? 0);
          break;
        }
        case 'profit_streak': {
          // `netProfit` is the operating profit per minute; `target` is the rate to hold.
          const current = snapshot.netProfit >= challenge.target
            ? (this.streaks.get(challenge.id) ?? 0) + deltaTime
            : 0;
          this.streaks.set(challenge.id, current);
          challenge.progress = Math.min(current, challenge.duration ?? 0);
          break;
        }
        case 'ride_count':
          challenge.progress = Math.min(snapshot.rideCount, challenge.target);
          break;
        case 'shop_count':
          challenge.progress = Math.min(snapshot.shopCount, challenge.target);
          break;
        case 'rating_threshold':
          challenge.progress = Math.min(snapshot.parkRating, challenge.target);
          break;
      }

      const targetValue = challenge.duration ?? challenge.target;
      if (!challenge.completed && challenge.progress >= targetValue) {
        challenge.completed = true;
        this.completedBuffer.push({ ...challenge, reward: { ...challenge.reward } });
      }
    });

    this.notify();
    return this.completedBuffer;
  }

  public claimReward(id: string): ChallengeState | null {
    const challenge = this.challenges.find(item => item.id === id);
    if (!challenge || !challenge.completed || challenge.claimed) {
      return null;
    }

    challenge.claimed = true;
    this.invalidateSnapshot();
    this.notify();
    return { ...challenge, reward: { ...challenge.reward } };
  }

  public subscribe(callback: (state: ChallengeState[]) => void): () => void {
    this.listeners.add(callback);
    callback(this.getState());

    return () => {
      this.listeners.delete(callback);
    };
  }

  private notify(): void {
    const snapshot = this.getState();
    this.listeners.forEach(listener => listener(snapshot));
  }
}
