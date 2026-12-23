/** Display refresh intervals outside this range are treated as measurement noise. */
const MIN_REFRESH_INTERVAL_MS = 1000 / 360;
const MAX_REFRESH_INTERVAL_MS = 1000 / 30;
/** Number of requestAnimationFrame intervals gathered before (re)estimating the refresh rate. */
const REFRESH_SAMPLE_COUNT = 30;
/** Largest simulation step handed to the update callback, in seconds. */
const MAX_DELTA_SECONDS = 0.1;

export class GameLoop {
  private running: boolean = false;
  private lastFrameTime: number = -1;
  private lastTickTime: number = -1;
  private updateCallback: (deltaTime: number) => void;
  private renderCallback: () => void;
  private animationFrameId: number | null = null;
  /**
   * Frame-rate target. The loop renders every Nth display refresh, with N chosen
   * so the result is the closest rate that is not below the target: 60 on a
   * 60/120/240 Hz display, 72 on 144 Hz, 30 on mobile. Rendering on whole
   * refreshes keeps frame pacing even, which a time-based skip cannot do when
   * the target is not a divisor of the refresh rate.
   * 0 = render on every refresh.
   */
  private readonly targetFps: number;
  private frameDivisor = 1;
  private ticksSinceFrame = 0;
  private readonly refreshSamples: number[] = [];

  constructor(
    updateCallback: (deltaTime: number) => void,
    renderCallback: () => void,
    targetFps = 0
  ) {
    this.updateCallback = updateCallback;
    this.renderCallback = renderCallback;
    this.targetFps = targetFps;
  }

  public start(): void {
    if (this.running) return;

    this.running = true;
    this.lastFrameTime = -1;
    this.lastTickTime = -1;
    this.ticksSinceFrame = 0;
    this.refreshSamples.length = 0;
    this.animationFrameId = requestAnimationFrame(this.loop);
  }

  public stop(): void {
    this.running = false;
    if (this.animationFrameId !== null) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = null;
    }
  }

  private loop = (now: number): void => {
    if (!this.running) return;
    this.animationFrameId = requestAnimationFrame(this.loop);

    this.sampleRefreshInterval(now);

    // Skip refreshes between frames. requestAnimationFrame still fires, so
    // input stays responsive and the browser keeps the tab alive.
    if (++this.ticksSinceFrame < this.frameDivisor) return;
    this.ticksSinceFrame = 0;

    const deltaTime = this.lastFrameTime < 0 ? 0 : (now - this.lastFrameTime) / 1000;
    this.lastFrameTime = now;

    this.updateCallback(Math.min(Math.max(deltaTime, 0), MAX_DELTA_SECONDS));
    this.renderCallback();
  };

  /**
   * Estimates the display refresh interval from requestAnimationFrame timestamps
   * and derives how many refreshes each rendered frame should span.
   * Re-estimated continuously, so moving the window to another monitor adapts.
   */
  private sampleRefreshInterval(now: number): void {
    if (this.targetFps <= 0) return;

    const interval = this.lastTickTime < 0 ? 0 : now - this.lastTickTime;
    this.lastTickTime = now;
    if (interval < MIN_REFRESH_INTERVAL_MS || interval > MAX_REFRESH_INTERVAL_MS) return;

    this.refreshSamples.push(interval);
    if (this.refreshSamples.length < REFRESH_SAMPLE_COUNT) return;

    // Dropped frames show up as multiples of the real interval, so a low
    // percentile is the refresh interval; not the minimum, to ignore jitter.
    this.refreshSamples.sort((a, b) => a - b);
    const refreshInterval = this.refreshSamples[Math.floor(REFRESH_SAMPLE_COUNT * 0.2)];
    this.refreshSamples.length = 0;

    const refreshRate = 1000 / refreshInterval;
    // +0.1 absorbs measurement error (59.94 Hz must still count as 60).
    this.frameDivisor = Math.max(1, Math.floor(refreshRate / this.targetFps + 0.1));
  }
}
