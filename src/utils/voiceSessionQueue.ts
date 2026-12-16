export interface VoiceSessionCoordinatorCallbacks {
  onTranslatingChange?: (translating: boolean) => void;
  onSpeakingChange?: (speaking: boolean) => void;
  onAbortResources?: () => void;
}

/**
 * Coordinates two decoupled serial queues for a live speech session:
 * 1. `translationQueue`: runs `/api/translate-audio` turns in chronological order
 *    without ever waiting for earlier TTS or voice playback to finish.
 * 2. `voiceQueue`: runs TTS synthesis + audio playback one utterance at a time.
 *
 * Cleanly separates graceful `stopAndDrain()` (user clicks Stop: flushes final
 * buffered speech and lets in-flight & queued translations finish and speak)
 * from hard `abort()` (unmount, fatal error, Clear, or starting a new session).
 */
export class VoiceSessionCoordinator {
  private generation = 0;
  private draining = false;
  private translationQueue: Promise<void> = Promise.resolve();
  private voiceQueue: Promise<void> = Promise.resolve();
  private activeTranslations = 0;
  private activeVoices = 0;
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

  getPendingTranslations(): number {
    return this.activeTranslations;
  }

  getPendingVoices(): number {
    return this.activeVoices;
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
   */
  enqueueVoice(
    task: (generation: number) => Promise<void>,
    expectedGeneration = this.generation
  ): Promise<void> {
    if (expectedGeneration !== this.generation) {
      return Promise.resolve();
    }

    this.activeVoices += 1;
    if (this.activeVoices === 1) {
      this.callbacks.onSpeakingChange?.(true);
    }

    const next = this.voiceQueue.then(async () => {
      if (expectedGeneration !== this.generation) {
        return;
      }
      try {
        await task(expectedGeneration);
      } finally {
        if (expectedGeneration === this.generation) {
          this.activeVoices = Math.max(0, this.activeVoices - 1);
          if (this.activeVoices === 0) {
            this.callbacks.onSpeakingChange?.(false);
          }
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
   * and invalidates all queued work (used on unmount, Clear, errors, or restart).
   */
  abort(): void {
    this.generation += 1;
    this.draining = false;
    const hadTranslations = this.activeTranslations > 0;
    const hadVoices = this.activeVoices > 0;
    this.activeTranslations = 0;
    this.activeVoices = 0;
    this.translationQueue = Promise.resolve();
    this.voiceQueue = Promise.resolve();

    this.callbacks.onAbortResources?.();
    if (hadTranslations) {
      this.callbacks.onTranslatingChange?.(false);
    }
    if (hadVoices) {
      this.callbacks.onSpeakingChange?.(false);
    }
  }
}
