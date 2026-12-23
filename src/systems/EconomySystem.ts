import { EconomyState, SavedEconomyData } from '../types';
import {
  DEFAULT_TICKET_PRICE,
  FAIR_TICKET_BASE,
  MAX_TICKET_PRICE,
  PRESTIGE_MAX,
  RATING_HAPPINESS_WEIGHT,
  RATING_SCENERY_MAX,
  RATING_VARIETY_MAX,
  STARTING_MONEY,
} from '../data/simulation';

/** Seconds of park time covered by the income / expenses rates. */
const FINANCE_WINDOW_SECONDS = 60;

export class EconomySystem {
  private state: EconomyState;
  private listeners: Set<(state: EconomyState) => void> = new Set();

  /**
   * Cached shallow-copy of state. Rebuilt only when state is mutated.
   * All subscribers receive the same object reference — safe because
   * subscribers must not mutate the snapshot they receive.
   */
  private cachedSnapshot: EconomyState | null = null;

  /**
   * Batch-mode flag. While true, notifyListeners() is suppressed; the
   * pending notification fires when endBatch() is called.
   * Use beginBatch() / endBatch() around a group of mutations in Game.update()
   * so that multiple state changes in the same tick produce a single UI update.
   */
  private batching = false;
  private notifyPending = false;

  /**
   * Rolling one-minute finance window: one bucket per second of park time.
   * `incomePerMinute` / `expensesPerMinute` are the sums of these buckets, so
   * they describe what the park earns now, not since it opened.
   */
  private readonly incomeBuckets = new Float64Array(FINANCE_WINDOW_SECONDS);
  private readonly expenseBuckets = new Float64Array(FINANCE_WINDOW_SECONDS);
  private financeBucket = 0;
  private financeBucketTime = 0;

  constructor() {
    this.state = this.createInitialState();
  }

  /** Invalidate the snapshot cache whenever internal state is mutated. */
  private invalidateSnapshot(): void { this.cachedSnapshot = null; }

  /** Start suppressing notifications until endBatch(). */
  public beginBatch(): void { this.batching = true; }

  /**
   * End batch mode and fire a single notification if any mutations occurred
   * since beginBatch(). No-op if nothing changed during the batch.
   */
  public endBatch(): void {
    this.batching = false;
    if (this.notifyPending) {
      this.notifyPending = false;
      this.doNotifyListeners();
    }
  }

  private createInitialState(): EconomyState {
    return {
      money: STARTING_MONEY,
      ticketPrice: DEFAULT_TICKET_PRICE,
      totalVisitors: 0,
      activeVisitors: 0,
      parkRating: 0,
      averageHappiness: 50,
      dailyIncome: 0,
      dailyExpenses: 0,
      maintenancePerMinute: 0,
      fairTicketPrice: FAIR_TICKET_BASE,
      incomePerMinute: 0,
      expensesPerMinute: 0,
      netProfit: 0,
      isOpen: true
    };
  }

  private resetFinanceWindow(): void {
    this.incomeBuckets.fill(0);
    this.expenseBuckets.fill(0);
    this.financeBucket = 0;
    this.financeBucketTime = 0;
  }

  /**
   * Advances the finance window by park time. Call once per simulation step.
   * Each elapsed second retires the oldest bucket from the per-minute rates.
   */
  public tick(deltaTime: number): void {
    this.financeBucketTime += deltaTime;
    let changed = false;
    while (this.financeBucketTime >= 1) {
      this.financeBucketTime -= 1;
      this.financeBucket = (this.financeBucket + 1) % FINANCE_WINDOW_SECONDS;
      const income = this.incomeBuckets[this.financeBucket];
      const expense = this.expenseBuckets[this.financeBucket];
      if (income !== 0 || expense !== 0) {
        this.state.incomePerMinute -= income;
        this.state.expensesPerMinute -= expense;
        this.incomeBuckets[this.financeBucket] = 0;
        this.expenseBuckets[this.financeBucket] = 0;
        changed = true;
      }
    }
    if (changed) {
      this.state.netProfit = this.state.incomePerMinute - this.state.expensesPerMinute;
      this.invalidateSnapshot();
      this.notifyListeners();
    }
  }

  /**
   * Returns a shallow-copy snapshot of the state — safe for subscribers/UI that hold references.
   * The snapshot is cached and only rebuilt after a mutation (invalidateSnapshot).
   * Not for hot paths: use the direct getters below when you only need specific fields.
   */
  public getState(): EconomyState {
    if (!this.cachedSnapshot) {
      this.cachedSnapshot = { ...this.state };
    }
    return this.cachedSnapshot;
  }

  // Direct property accessors — zero allocation, for use in the per-frame update loop.
  public get isOpen(): boolean    { return this.state.isOpen; }
  public get ticketPrice(): number { return this.state.ticketPrice; }
  public get parkRating(): number  { return this.state.parkRating; }

  public exportSaveData(): SavedEconomyData {
    return {
      money: this.state.money,
      ticketPrice: this.state.ticketPrice,
      totalVisitors: this.state.totalVisitors,
      activeVisitors: this.state.activeVisitors,
      dailyIncome: this.state.dailyIncome,
      dailyExpenses: this.state.dailyExpenses,
      netProfit: this.state.netProfit,
      isOpen: this.state.isOpen
    };
  }

  public restoreSaveData(data: SavedEconomyData): void {
    this.state = {
      ...this.createInitialState(),
      money: Math.round(data.money),
      ticketPrice: Math.round(data.ticketPrice),
      totalVisitors: Math.max(0, Math.round(data.totalVisitors)),
      activeVisitors: 0,
      dailyIncome: Math.max(0, Math.round(data.dailyIncome)),
      dailyExpenses: Math.max(0, Math.round(data.dailyExpenses)),
      // The profit rate is rebuilt from play; a saved figure says nothing about the next minute.
      netProfit: 0,
      isOpen: data.isOpen
    };
    this.resetFinanceWindow();
    this.invalidateSnapshot();
    this.notifyListeners();
  }

  public reset(): void {
    this.state = this.createInitialState();
    this.resetFinanceWindow();
    this.invalidateSnapshot();
    this.notifyListeners();
  }

  /** Operating income: tickets and sales. Counts toward the profit rate. */
  public addIncome(amount: number): void {
    const intAmount = Math.round(amount);
    this.state.money += intAmount;
    this.state.dailyIncome += intAmount;
    this.incomeBuckets[this.financeBucket] += intAmount;
    this.state.incomePerMinute += intAmount;
    this.state.netProfit = this.state.incomePerMinute - this.state.expensesPerMinute;
    this.invalidateSnapshot();
  }

  /**
   * Money that is not earned by running the park: challenge rewards and the
   * refund for selling a building. Kept out of the profit rate on purpose.
   */
  public addFunds(amount: number): void {
    this.state.money += Math.round(amount);
    this.invalidateSnapshot();
    this.notifyListeners();
  }

  /** One-time purchase — deducts money but does NOT count as an operating expense. */
  public spendMoney(amount: number): boolean {
    const intAmount = Math.round(amount);
    if (this.state.money >= intAmount) {
      this.state.money -= intAmount;
      this.invalidateSnapshot();
      this.notifyListeners();
      return true;
    }
    return false;
  }

  /** Operating expense (upkeep, repairs): always paid, even into debt, and counts against the profit rate. */
  public chargeExpense(amount: number): void {
    const intAmount = Math.round(amount);
    if (intAmount <= 0) return;
    this.state.money -= intAmount;
    this.state.dailyExpenses += intAmount;
    this.expenseBuckets[this.financeBucket] += intAmount;
    this.state.expensesPerMinute += intAmount;
    this.state.netProfit = this.state.incomePerMinute - this.state.expensesPerMinute;
    this.invalidateSnapshot();
    this.notifyListeners();
  }

  /** What guests think the gate is worth; shown next to the ticket price. */
  public setFairTicketPrice(price: number): void {
    const rounded = Math.round(price);
    if (rounded === this.state.fairTicketPrice) return;
    this.state.fairTicketPrice = rounded;
    this.invalidateSnapshot();
    this.notifyListeners();
  }

  public setMaintenancePerMinute(amount: number): void {
    this.state.maintenancePerMinute = Math.max(0, Math.round(amount));
    this.invalidateSnapshot();
  }

  public canAfford(amount: number): boolean {
    return this.state.money >= amount;
  }

  public addVisitor(): void {
    this.state.totalVisitors += 1;
    this.state.activeVisitors += 1;
    this.addIncome(this.state.ticketPrice);
    this.notifyListeners();
  }

  public addRestoredVisitor(): void {
    this.state.activeVisitors += 1;
    this.invalidateSnapshot();
    this.notifyListeners();
  }

  public removeVisitor(): void {
    this.state.activeVisitors = Math.max(0, this.state.activeVisitors - 1);
    this.invalidateSnapshot();
    this.notifyListeners();
  }

  /**
   * Recomputes the park rating (0-100).
   *
   * @param averageHappiness - mean guest happiness this second (0-100)
   * @param varietyScore     - 0..RATING_VARIETY_MAX, from the distinct things to do
   * @param sceneryScore     - 0..RATING_SCENERY_MAX, from decoration relative to park size
   * @param activeVisitors   - guests inside; an empty park cannot prove a high rating
   * @param prestige         - 0..PRESTIGE_MAX, permanent bonus earned from challenges
   */
  public updateParkRating(
    averageHappiness: number,
    varietyScore: number,
    sceneryScore: number,
    activeVisitors: number,
    prestige: number
  ): void {
    const happinessComponent = averageHappiness * RATING_HAPPINESS_WEIGHT;
    const varietyComponent = Math.max(0, Math.min(varietyScore, RATING_VARIETY_MAX));
    const sceneryComponent = Math.max(0, Math.min(sceneryScore, RATING_SCENERY_MAX));
    const prestigeComponent = Math.max(0, Math.min(prestige, PRESTIGE_MAX));

    // Visitor gate: rating is capped without enough people to validate it.
    const visitorCap = activeVisitors === 0 ? 15
                     : activeVisitors < 5   ? 30
                     : activeVisitors < 10  ? 45
                     : activeVisitors < 15  ? 65
                     : 100;

    const smoothed = this.state.averageHappiness * 0.7 + averageHappiness * 0.3;
    this.state.averageHappiness = Math.round(smoothed);

    // Guest happiness only counts once there are guests to be happy.
    const earned = activeVisitors === 0
      ? varietyComponent * 0.4 + sceneryComponent * 0.4
      : happinessComponent + varietyComponent + sceneryComponent + prestigeComponent;
    this.state.parkRating = Math.max(0, Math.min(visitorCap, 100, Math.round(earned)));
    this.invalidateSnapshot();
  }

  public notify(): void {
    this.notifyListeners();
  }

  public setTicketPrice(price: number): void {
    this.state.ticketPrice = Math.round(Math.max(0, Math.min(price, MAX_TICKET_PRICE)));
    this.invalidateSnapshot();
    this.notifyListeners();
  }

  public setParkOpen(isOpen: boolean): void {
    this.state.isOpen = isOpen;
    this.invalidateSnapshot();
    this.notifyListeners();
  }

  public subscribe(callback: (state: EconomyState) => void): () => void {
    this.listeners.add(callback);
    callback(this.getState());

    return () => {
      this.listeners.delete(callback);
    };
  }

  /** Immediately dispatches the current snapshot to all listeners. */
  private doNotifyListeners(): void {
    const state = this.getState();
    this.listeners.forEach(listener => listener(state));
  }

  /**
   * Schedules or immediately fires a listener notification.
   * When inside a batch (beginBatch/endBatch), queues a single deferred
   * notification rather than firing one per mutation.
   */
  private notifyListeners(): void {
    if (this.batching) {
      this.notifyPending = true;
    } else {
      this.doNotifyListeners();
    }
  }
}
