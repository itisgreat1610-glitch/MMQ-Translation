export interface VoiceSessionCoordinatorCallbacks {
  onTranslatingChange?: (translating: boolean) => void;
  /**
   * Fired ONLY when translated audio is actually playing (not while queued
   * or fetching /api/tts), so Speaker mode never drops words during TTS fetch.
   */
  onSpeakingChange?: (playing: boolean) => void;
  onAbortResources?: () => void;
}

/**
 * Coordinates two decoupled serial queues for a live speech session:
 * 1. `translationQueue`: runs `/api/translate-audio` turns in chronological order
 *    without ever waiting for earlier TTS or voice playback to finish.
 * 2. `voiceQueue`: runs TTS synthesis + audio playback one utterance at a time,
 *    reporting speaking state ONLY while audio is actually playing.
 *
 * Cleanly separates:
 * - `stopAndDrain()` (user clicks Stop: flushes final buffered speech and lets
 *   in-flight & queued translations finish and speak),
 * - `resumeSession()` (user clicks Start / Retry Mic right after Stop: resumes
 *   accepting new turns WITHOUT aborting still-pending translations from Stop),
 * - `abort()` (unmount, fatal error, or Clear: cancels in-flight work).
 */
export class VoiceSessionCoordinator {
  private generation = 0;
  private draining = false;
  private translationQueue: Promise<void> = Promise.resolve();
  private voiceQueue: Promise<void> = Promise.resolve();
  private activeTranslations = 0;
  private activeVoices = 0;
  private playingAudio = false;
  private readonly callbacks: VoiceSessionCoordinatorCallbacks;

  constructor(callbacks?: VoiceSessionCoordinatorCallbacks) {
    this.callbacks = callbacks ?? {};
  }

  getGeneration(): number {
    return this.generation;
  }

  isCurrent(gen: number): boolean {
    return this.generation === gen;
  }

  isDraining(): boolean {
    return this.draining;
  }

  isPlayingAudio(): boolean {
    return this.playingAudio;
  }

  getPendingTranslations(): number {
    return this.activeTranslations;
  }

  getPendingVoices(): number {
    return this.activeVoices;
  }

  private setPlayingAudio(playing: boolean): void {
    if (this.playingAudio === playing) return;
    this.playingAudio = playing;
    this.callbacks.onSpeakingChange?.(playing);
  }

  /**
   * Resumes a live session without cancelling translations or voice replies
   * still draining from a previous Stop.
   */
  resumeSession(): void {
    this.draining = false;
  }

  /**
   * Enqueues a translation turn. Runs sequentially behind earlier translations,
   * independent of voice playback.
   */
  enqueueTranslation(
    task: (generation: number) => Promise<void>,
    expectedGeneration = this.generation
  ): Promise<void> {
    if (expectedGeneration !== this.generation) {
      return Promise.resolve();
    }

    this.activeTranslations += 1;
    if (this.activeTranslations === 1) {
      this.callbacks.onTranslatingChange?.(true);
    }

    const next = this.translationQueue.then(async () => {
      if (expectedGeneration !== this.generation) {
        return;
      }
      try {
        await task(expectedGeneration);
      } finally {
        if (expectedGeneration === this.generation) {
          this.activeTranslations = Math.max(0, this.activeTranslations - 1);
          if (this.activeTranslations === 0) {
            this.callbacks.onTranslatingChange?.(false);
          }
        }
      }
    });

    this.translationQueue = next.catch(() => {});
    return next;
  }

  /**
   * Enqueues a voice synthesis + playback task on the separate voice queue.
   * Never blocks subsequent translations on `translationQueue`.
   * Call `setPlaying(true)` only when audio playback actually starts (not while
   * fetching `/api/tts`), and `setPlaying(false)` when playback ends.
   */
  enqueueVoice(
    task: (
      generation: number,
      setPlaying: (playing: boolean) => void
    ) => Promise<void>,
    expectedGeneration = this.generation
  ): Promise<void> {
    if (expectedGeneration !== this.generation) {
      return Promise.resolve();
    }

    this.activeVoices += 1;

    const next = this.voiceQueue.then(async () => {
      if (expectedGeneration !== this.generation) {
        return;
      }
      const setPlaying = (playing: boolean) => {
        if (expectedGeneration !== this.generation) return;
        this.setPlayingAudio(playing);
      };
      try {
        await task(expectedGeneration, setPlaying);
      } finally {
        if (expectedGeneration === this.generation) {
          this.setPlayingAudio(false);
          this.activeVoices = Math.max(0, this.activeVoices - 1);
        }
      }
    });

    this.voiceQueue = next.catch(() => {});
    return next;
  }

  /**
   * Graceful Stop: optionally enqueues a final buffered turn and waits for all
   * pending translations and their resulting voice playback to finish without
   * aborting requests in flight.
   */
  async stopAndDrain(
    finalTurnTask?: (generation: number) => Promise<void>
  ): Promise<void> {
    const gen = this.generation;
    this.draining = true;

    if (finalTurnTask) {
      void this.enqueueTranslation(finalTurnTask, gen);
    }

    // Wait for all translations first (which may enqueue final voice clips),
    // then wait for the voice queue to finish speaking them.
    await this.translationQueue;
    if (gen !== this.generation) return;
    await this.voiceQueue;
    if (gen === this.generation) {
      this.draining = false;
    }
  }

  /**
   * Hard abort: cancels in-flight translations, TTS, and playback immediately,
   * and invalidates all queued work (used on unmount, Clear, or fatal WS error).
   */
  abort(): void {
    this.generation += 1;
    this.draining = false;
    const hadTranslations = this.activeTranslations > 0;
    this.activeTranslations = 0;
    this.activeVoices = 0;
    this.translationQueue = Promise.resolve();
    this.voiceQueue = Promise.resolve();

    this.setPlayingAudio(false);
    this.callbacks.onAbortResources?.();
    if (hadTranslations) {
      this.callbacks.onTranslatingChange?.(false);
    }
  }
}
