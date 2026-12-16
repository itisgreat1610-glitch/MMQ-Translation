import { concatFloat32Arrays } from "./audioPcm";

export const SAMPLE_RATE_16K = 16000;
export const PRE_ROLL_SAMPLES = SAMPLE_RATE_16K; // ~1.0s kept before gate open
export const MIN_SEND_SAMPLES = Math.round(SAMPLE_RATE_16K * 0.45); // 0.45s
export const MIN_STOP_DRAIN_SAMPLES = Math.round(SAMPLE_RATE_16K * 0.15); // 0.15s
export const LIVE_MAX_BUFFER_SECONDS = 45; // well below HTTP 2.5M base64 limit (~58s)
export const ROOM_MAX_BUFFER_SECONDS = 30; // well below Room 1.5M base64 limit (~35s)
export const DEFAULT_SILENCE_FLUSH_MS = 1150;
export const DEFAULT_MAX_SPEECH_TURN_MS = 14000;
export const QUIET_RECORDING_WARN_MS = 4000;

export type AutoFlushReason = "silence" | "max_turn" | "max_cap" | null;

export interface TurnBufferOptions {
  maxBufferSeconds: number;
  preRollSamples?: number;
  silenceFlushMs?: number;
  maxSpeechTurnMs?: number;
  minSendSamples?: number;
  quietWarnMs?: number;
}

export interface TurnBufferPushResult {
  totalSamples: number;
  canManualSend: boolean;
  hasSpeech: boolean;
  hasGateEverOpened: boolean;
  autoFlushReason: AutoFlushReason;
  isQuietWarning: boolean;
}

/**
 * Buffers captured 16 kHz audio for turn-based speech translation:
 *
 * - Before the speech gate opens in a turn: keeps a rolling window capped at
 *   `maxBufferSeconds` and NEVER auto-sends. Manual "Translate Now" / "Send Now"
 *   is still enabled as soon as >= 0.45 s is recorded.
 * - When the speech gate opens: trims leading silence to keep ~1 s of pre-roll
 *   before the gate-opening frame, and counts the 45 s / 30 s cap from there.
 * - Tracks whether the gate has opened at all since Start so:
 *   - Stop sends leftover audio only if the gate opened in it, or if the gate
 *     has never opened since Start (quiet mic) — never trailing silence after
 *     an already-sent sentence.
 *   - Quiet-mic warning appears only while the gate has not opened at all
 *     since Start (never during normal pauses between sentences).
 */
export class TurnAudioBuffer {
  private readonly maxBufferSamples: number;
  private readonly preRollSamples: number;
  private readonly silenceFlushMs: number;
  private readonly maxSpeechTurnMs: number;
  private readonly minSendSamples: number;
  private readonly quietWarnMs: number;

  private chunks: Float32Array[] = [];
  private totalSamples = 0;
  private hasSpeech = false;
  private hasGateEverOpened = false;
  private sessionStartedAt: number | null = null;
  private speechStartedAt: number | null = null;
  private lastSpeechAt: number | null = null;

  constructor(options: TurnBufferOptions) {
    this.maxBufferSamples = Math.max(
      MIN_SEND_SAMPLES,
      Math.round(options.maxBufferSeconds * SAMPLE_RATE_16K)
    );
    this.preRollSamples = Math.min(
      this.maxBufferSamples,
      options.preRollSamples ?? PRE_ROLL_SAMPLES
    );
    this.silenceFlushMs = options.silenceFlushMs ?? DEFAULT_SILENCE_FLUSH_MS;
    this.maxSpeechTurnMs = options.maxSpeechTurnMs ?? DEFAULT_MAX_SPEECH_TURN_MS;
    this.minSendSamples = options.minSendSamples ?? MIN_SEND_SAMPLES;
    this.quietWarnMs = options.quietWarnMs ?? QUIET_RECORDING_WARN_MS;
  }

  private trimChunksToTail(maxSamples: number): void {
    if (this.totalSamples <= maxSamples) return;
    if (maxSamples <= 0) {
      this.chunks = [];
      this.totalSamples = 0;
      return;
    }

    let toDrop = this.totalSamples - maxSamples;
    while (toDrop > 0 && this.chunks.length > 0) {
      const first = this.chunks[0];
      if (first.length <= toDrop) {
        this.chunks.shift();
        this.totalSamples -= first.length;
        toDrop -= first.length;
      } else {
        this.chunks[0] = first.subarray(toDrop);
        this.totalSamples -= toDrop;
        toDrop = 0;
      }
    }
  }

  pushFrame(
    samples: Float32Array,
    gateOpen: boolean,
    nowMs: number
  ): TurnBufferPushResult {
    if (this.sessionStartedAt === null && samples.length > 0) {
      this.sessionStartedAt = nowMs;
    }

    if (!this.hasSpeech) {
      if (gateOpen) {
        // Gate just opened: trim leading silence to keep ~1s pre-roll before this frame
        this.trimChunksToTail(this.preRollSamples);
        if (samples.length > 0) {
          this.chunks.push(samples);
          this.totalSamples += samples.length;
        }
        this.hasSpeech = true;
        this.hasGateEverOpened = true;
        this.speechStartedAt = nowMs;
        this.lastSpeechAt = nowMs;
      } else if (samples.length > 0) {
        // Gate still closed: maintain rolling window capped at maxBufferSamples, never auto-send
        this.chunks.push(samples);
        this.totalSamples += samples.length;
        this.trimChunksToTail(this.maxBufferSamples);
      }
    } else {
      if (samples.length > 0) {
        this.chunks.push(samples);
        this.totalSamples += samples.length;
      }
      if (gateOpen) {
        this.lastSpeechAt = nowMs;
      }
    }

    let autoFlushReason: AutoFlushReason = null;
    if (this.hasSpeech) {
      if (this.totalSamples >= this.maxBufferSamples) {
        autoFlushReason = "max_cap";
      } else if (this.lastSpeechAt !== null) {
        const silenceMs = nowMs - this.lastSpeechAt;
        const speechMs =
          this.speechStartedAt !== null ? nowMs - this.speechStartedAt : 0;
        if (silenceMs >= this.silenceFlushMs) {
          autoFlushReason = "silence";
        } else if (speechMs >= this.maxSpeechTurnMs) {
          autoFlushReason = "max_turn";
        }
      }
    }

    const isQuietWarning =
      !this.hasGateEverOpened &&
      this.sessionStartedAt !== null &&
      nowMs - this.sessionStartedAt >= this.quietWarnMs;

    return {
      totalSamples: this.totalSamples,
      canManualSend: this.totalSamples >= this.minSendSamples,
      hasSpeech: this.hasSpeech,
      hasGateEverOpened: this.hasGateEverOpened,
      autoFlushReason,
      isQuietWarning,
    };
  }

  getTotalSamples(): number {
    return this.totalSamples;
  }

  hasGateOpenedInSession(): boolean {
    return this.hasGateEverOpened;
  }

  hasSpeechInCurrentTurn(): boolean {
    return this.hasSpeech;
  }

  canManualSend(): boolean {
    return this.totalSamples >= this.minSendSamples;
  }

  /**
   * Drains the current turn buffer if at least `minSamples` have been captured.
   * Preserves `hasGateEverOpened` across turns within the same session.
   */
  takeAudio(options?: {
    minSamples?: number;
    resetBelowMin?: boolean;
  }): Float32Array | null {
    const minSamples = options?.minSamples ?? this.minSendSamples;
    const resetBelowMin = options?.resetBelowMin ?? false;

    if (this.totalSamples === 0) {
      return null;
    }

    if (this.totalSamples < minSamples) {
      if (resetBelowMin) {
        this.clearCurrentTurn();
      }
      return null;
    }

    const merged = concatFloat32Arrays(this.chunks);
    const capped =
      merged.length > this.maxBufferSamples
        ? merged.subarray(merged.length - this.maxBufferSamples)
        : merged;
    this.clearCurrentTurn();
    return capped;
  }

  /**
   * Drains leftover audio when the user taps Stop:
   * Sends leftover audio ONLY if the speech gate opened in this leftover clip,
   * OR if the gate has never opened at all since Start (quiet mic).
   * Discards trailing silence after an already-sent sentence.
   */
  takeAudioForStop(minSamples = MIN_STOP_DRAIN_SAMPLES): Float32Array | null {
    const shouldSend = this.hasSpeech || !this.hasGateEverOpened;
    if (!shouldSend) {
      this.clearCurrentTurn();
      return null;
    }
    return this.takeAudio({ minSamples, resetBelowMin: true });
  }

  /**
   * Clears only the current buffered turn (keeps `hasGateEverOpened` and `sessionStartedAt`).
   */
  clearCurrentTurn(): void {
    this.chunks = [];
    this.totalSamples = 0;
    this.hasSpeech = false;
    this.speechStartedAt = null;
    this.lastSpeechAt = null;
  }

  /**
   * Resets both turn buffer and session-level gate/quiet tracking (used on Start / Stop).
   */
  resetSession(): void {
    this.clearCurrentTurn();
    this.hasGateEverOpened = false;
    this.sessionStartedAt = null;
  }

  /** Alias for resetSession() for callers clearing the entire session. */
  clear(): void {
    this.resetSession();
  }
}
