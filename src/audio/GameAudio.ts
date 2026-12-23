import * as THREE from 'three';
import { sharedAudioLoader } from '../core/AssetLoader';

interface Track {
  audio: THREE.Audio;
  baseVolume: number;
}

/** A sound that replays on its own after a random pause. */
interface TimedTrack extends Track {
  /** Seconds until it may play again. */
  nextTime: number;
}

/** Browsers only start audio after a user gesture; any of these counts. */
const RESUME_EVENTS: Array<keyof WindowEventMap> = ['click', 'keydown', 'touchstart', 'touchend', 'pointerdown'];
/** The second ambience layer joins late so the opening is not a wall of sound. */
const AMBIENCE2_START_DELAY_MS = 15000;
/** [minimum pause, random extra] in seconds between replays. */
const WIND_INTERVAL: [number, number] = [30, 30];
const AMBIENCE1_INTERVAL: [number, number] = [22, 18];

/**
 * Everything the game plays: the looping music and ambience, the occasional
 * wind and creaks, and the one-shot cues for thunder, building and challenges.
 * Owns the audio listener and the unlock-on-first-gesture handling.
 */
export class GameAudio {
  private readonly listener = new THREE.AudioListener();
  private readonly loops: Track[];
  private readonly wind: TimedTrack;
  private readonly ambience1: TimedTrack;
  private readonly ambience2: Track;
  private readonly thunder: Track;
  private readonly challenge: Track;
  private readonly build: Track;
  private ambience2Timer: ReturnType<typeof window.setTimeout> | null = null;
  private muted = false;

  private readonly resumeHandler = (): void => {
    void this.resume();
  };

  /**
   * @param camera        - carries the listener, so audio follows the view
   * @param gestureTarget - the canvas; gestures on it unlock audio even when
   *                        they never reach `window` (pointer capture)
   */
  constructor(private readonly camera: THREE.Camera, private readonly gestureTarget: HTMLElement) {
    this.camera.add(this.listener);

    this.loops = [
      this.makeTrack(0.105), // background music
      this.makeTrack(0.04),  // night ambience
      this.makeTrack(0.06),  // rain ambience
    ];
    this.wind = { ...this.makeTrack(0.06), nextTime: Math.random() * 15 + 10 };
    this.ambience1 = { ...this.makeTrack(0.09), nextTime: Math.random() * 10 + 12 };
    this.ambience2 = this.makeTrack(0.02);
    this.thunder = this.makeTrack(0.105);
    this.challenge = this.makeTrack(0.14);
    this.build = this.makeTrack(0.16);

    this.load();
    RESUME_EVENTS.forEach(event => {
      window.addEventListener(event, this.resumeHandler, { capture: true });
      this.gestureTarget.addEventListener(event, this.resumeHandler, { capture: true });
    });
  }

  private makeTrack(baseVolume: number): Track {
    return { audio: new THREE.Audio(this.listener), baseVolume };
  }

  private get running(): boolean {
    return this.listener.context.state === 'running';
  }

  private load(): void {
    const prepare = (track: Track, buffer: AudioBuffer, loop: boolean): void => {
      track.audio.setBuffer(buffer);
      track.audio.setLoop(loop);
      track.audio.setVolume(this.muted ? 0 : track.baseVolume);
    };

    ['/audio/main_song.mp3', '/audio/night.mp3', '/audio/rain.mp3'].forEach((path, index) => {
      const track = this.loops[index];
      sharedAudioLoader.load(path, buffer => {
        prepare(track, buffer, true);
        if (this.running) track.audio.play();
      });
    });

    sharedAudioLoader.load('/audio/ambience2.mp3', buffer => {
      prepare(this.ambience2, buffer, true);
      if (this.running) this.scheduleAmbience2();
    });

    const oneShots: Array<[string, Track]> = [
      ['/audio/wind.mp3', this.wind],
      ['/audio/ambience1.mp3', this.ambience1],
      ['/audio/thunder.mp3', this.thunder],
      ['/audio/challenges.mp3', this.challenge],
      ['/audio/build.mp3', this.build],
    ];
    oneShots.forEach(([path, track]) => {
      sharedAudioLoader.load(path, buffer => prepare(track, buffer, false));
    });
  }

  private scheduleAmbience2(): void {
    if (this.ambience2Timer) window.clearTimeout(this.ambience2Timer);
    this.ambience2Timer = window.setTimeout(() => {
      this.ambience2Timer = null;
      const { audio } = this.ambience2;
      if (this.muted || !audio.buffer || audio.isPlaying || !this.running) return;
      try { audio.play(); } catch { /* mobile may reject before the next gesture */ }
    }, AMBIENCE2_START_DELAY_MS);
  }

  private forEachTrack(callback: (track: Track) => void): void {
    this.loops.forEach(callback);
    callback(this.wind);
    callback(this.ambience1);
    callback(this.ambience2);
    callback(this.thunder);
    callback(this.challenge);
    callback(this.build);
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    this.forEachTrack(track => track.audio.setVolume(muted ? 0 : track.baseVolume));
    if (!muted) void this.resume();
  }

  /** Unlocks the audio context if needed and starts every loop that is loaded. */
  public async resume(): Promise<void> {
    const context = this.listener.context;
    if (context.state !== 'running') {
      try { await context.resume(); } catch { return; }
    }
    if (this.muted) return;

    for (const track of this.loops) {
      if (!track.audio.buffer || track.audio.isPlaying) continue;
      try { track.audio.play(); } catch { /* mobile may reject before the next gesture */ }
    }
    if (this.ambience2.audio.buffer && !this.ambience2.audio.isPlaying && !this.ambience2Timer) {
      this.scheduleAmbience2();
    }

    const allLoopsPlaying = this.loops.every(track => !track.audio.buffer || track.audio.isPlaying);
    if (allLoopsPlaying) this.stopListeningForGestures();
  }

  /** Replays the wind and creak layers when their pauses run out. Real time, not park time. */
  public update(deltaTime: number): void {
    this.tickTimed(this.wind, deltaTime, WIND_INTERVAL);
    this.tickTimed(this.ambience1, deltaTime, AMBIENCE1_INTERVAL);
  }

  private tickTimed(track: TimedTrack, deltaTime: number, [minimum, spread]: [number, number]): void {
    if (!track.audio.buffer || this.muted) return;
    track.nextTime -= deltaTime;
    if (track.nextTime > 0) return;
    if (!track.audio.isPlaying && this.running) track.audio.play();
    track.nextTime = minimum + Math.random() * spread;
  }

  public playThunder(): void {
    this.playNow(this.thunder);
  }

  public playChallenge(): void {
    this.playNow(this.challenge);
  }

  public playBuild(): void {
    this.playNow(this.build);
  }

  /** Plays a cue from the start, cutting off a previous play of the same cue. */
  private playNow(track: Track): void {
    if (this.muted || !track.audio.buffer || !this.running) return;
    if (track.audio.isPlaying) track.audio.stop();
    track.audio.play();
  }

  private stopListeningForGestures(): void {
    RESUME_EVENTS.forEach(event => {
      window.removeEventListener(event, this.resumeHandler, { capture: true });
      this.gestureTarget.removeEventListener(event, this.resumeHandler, { capture: true });
    });
  }

  public dispose(): void {
    this.stopListeningForGestures();
    if (this.ambience2Timer) {
      window.clearTimeout(this.ambience2Timer);
      this.ambience2Timer = null;
    }
    this.forEachTrack(track => {
      if (track.audio.isPlaying) track.audio.stop();
    });
    this.camera.remove(this.listener);
  }
}
