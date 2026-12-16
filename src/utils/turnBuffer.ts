import { concatFloat32Arrays } from "./audioPcm";

export const SAMPLE_RATE_16K = 16000;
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
  silenceFlushMs?: number;
  maxSpeechTurnMs?: number;
  minSendSamples?: number;
  quietWarnMs?: number;
}

export interface TurnBufferPushResult {
  totalSamples: number;
  canManualSend: boolean;
  hasSpeech: boolean;
  autoFlushReason: AutoFlushReason;
  isQuietWarning: boolean;
}

/**
 * Buffers all captured 16 kHz audio since the last send (up to maxBufferSeconds),
 * regardless of whether the speech gate has opened.
 *
 * - Enables manual "Translate Now" / "Send Now" as soon as >= 0.45 s is recorded,
 *   even if the gate never opened.
 * - Preserves automatic silence-based and max-turn sending when the gate opens.
 * - Forces an auto-send at maxBufferSeconds (45 s live / 30 s room) before hitting
 *   server base64 limits.
 */
export class TurnAudioBuffer {
  private readonly maxBufferSamples: number;
  private readonly silenceFlushMs: number;
  private readonly maxSpeechTurnMs: number;
  private readonly minSendSamples: number;
  private readonly quietWarnMs: number;

  private chunks: Float32Array[] = [];
  private totalSamples = 0;
  private hasSpeech = false;
  private bufferStartedAt: number | null = null;
  private speechStartedAt: number | null = null;
  private lastSpeechAt: number | null = null;

  constructor(options: TurnBufferOptions) {
    this.maxBufferSamples = Math.max(
      MIN_SEND_SAMPLES,
      Math.round(options.maxBufferSeconds * SAMPLE_RATE_16K)
    );
    this.silenceFlushMs = options.silenceFlushMs ?? DEFAULT_SILENCE_FLUSH_MS;
    this.maxSpeechTurnMs = options.maxSpeechTurnMs ?? DEFAULT_MAX_SPEECH_TURN_MS;
    this.minSendSamples = options.minSendSamples ?? MIN_SEND_SAMPLES;
    this.quietWarnMs = options.quietWarnMs ?? QUIET_RECORDING_WARN_MS;
  }

  pushFrame(
    samples: Float32Array,
    gateOpen: boolean,
    nowMs: number
  ): TurnBufferPushResult {
    if (samples.length > 0) {
      this.chunks.push(samples);
      this.totalSamples += samples.length;
      if (this.bufferStartedAt === null) {
        this.bufferStartedAt = nowMs;
      }
    }

    if (gateOpen) {
      if (!this.hasSpeech) {
        this.hasSpeech = true;
        this.speechStartedAt = nowMs;
      }
      this.lastSpeechAt = nowMs;
    }

    let autoFlushReason: AutoFlushReason = null;
    if (this.totalSamples >= this.maxBufferSamples) {
      autoFlushReason = "max_cap";
    } else if (this.hasSpeech && this.lastSpeechAt !== null) {
      const silenceMs = nowMs - this.lastSpeechAt;
      const speechMs =
        this.speechStartedAt !== null ? nowMs - this.speechStartedAt : 0;
      if (silenceMs >= this.silenceFlushMs) {
        autoFlushReason = "silence";
      } else if (speechMs >= this.maxSpeechTurnMs) {
        autoFlushReason = "max_turn";
      }
    }

    const isQuietWarning =
      !this.hasSpeech &&
      this.bufferStartedAt !== null &&
      nowMs - this.bufferStartedAt >= this.quietWarnMs;

    return {
      totalSamples: this.totalSamples,
      canManualSend: this.totalSamples >= this.minSendSamples,
      hasSpeech: this.hasSpeech,
      autoFlushReason,
      isQuietWarning,
    };
  }

  getTotalSamples(): number {
    return this.totalSamples;
  }

  canManualSend(): boolean {
    return this.totalSamples >= this.minSendSamples;
  }

  hasBufferedAudio(minSamples = this.minSendSamples): boolean {
    return this.totalSamples >= minSamples;
  }

  /**
   * Drains buffered audio if at least `minSamples` have been captured.
   * When `resetBelowMin` is true (default for auto-flush), clears tiny blips below
   * the threshold so silence detection resets cleanly.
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
        this.clear();
      }
      return null;
    }

    const merged = concatFloat32Arrays(this.chunks);
    const capped =
      merged.length > this.maxBufferSamples
        ? merged.subarray(merged.length - this.maxBufferSamples)
        : merged;
    this.clear();
    return capped;
  }

  clear(): void {
    this.chunks = [];
    this.totalSamples = 0;
    this.hasSpeech = false;
    this.bufferStartedAt = null;
    this.speechStartedAt = null;
    this.lastSpeechAt = null;
  }
}
