export const NO_FRAMES_TIMEOUT_MS = 2000;
export const ZERO_AUDIO_TIMEOUT_MS = 3000;

export type CaptureHealthIssueCode =
  | "context_not_running"
  | "context_interrupted"
  | "context_suspended"
  | "track_muted"
  | "track_ended"
  | "no_frames"
  | "silent_zeros";

export interface CaptureHealthIssue {
  code: CaptureHealthIssueCode;
  message: string;
  fatal: boolean;
}

export interface CaptureHealthCheckOptions {
  noFramesTimeoutMs?: number;
  zeroAudioTimeoutMs?: number;
}

/**
 * Pure, deterministic health tracker for active microphone capture.
 * Detects missing audio frames (2s), all-zero frames (3s), track mute/end,
 * and AudioContext suspension/interruption so the UI never fails silently.
 */
export class CaptureHealthTracker {
  private readonly noFramesTimeoutMs: number;
  private readonly zeroAudioTimeoutMs: number;
  private startedAt: number;
  private lastFrameAt: number | null = null;
  private zeroStreakStartedAt: number | null = null;
  private activeIssueCode: CaptureHealthIssueCode | null = null;
  private trackEnded = false;
  private trackMuted = false;

  constructor(nowMs: number, options?: CaptureHealthCheckOptions) {
    this.startedAt = nowMs;
    this.noFramesTimeoutMs = options?.noFramesTimeoutMs ?? NO_FRAMES_TIMEOUT_MS;
    this.zeroAudioTimeoutMs =
      options?.zeroAudioTimeoutMs ?? ZERO_AUDIO_TIMEOUT_MS;
  }

  /**
   * Resets the frame-arrival watchdog clock (used after async AudioWorklet load
   * or when hot-swapping from a stalled AudioWorklet to ScriptProcessorNode).
   */
  resetClock(nowMs: number): void {
    this.startedAt = nowMs;
    this.lastFrameAt = null;
    this.zeroStreakStartedAt = null;
    if (
      this.activeIssueCode === "no_frames" ||
      this.activeIssueCode === "silent_zeros"
    ) {
      this.activeIssueCode = null;
    }
  }

  onFrame(rawRms: number, nowMs: number): {
    issue: CaptureHealthIssue | null;
    recovered: boolean;
  } {
    this.lastFrameAt = nowMs;

    if (rawRms === 0) {
      if (this.zeroStreakStartedAt === null) {
        this.zeroStreakStartedAt = nowMs;
      }
      if (nowMs - this.zeroStreakStartedAt >= this.zeroAudioTimeoutMs) {
        return {
          issue: this.emitOnce({
            code: "silent_zeros",
            message:
              "Microphone is sending only silent zeros for 3 seconds. Check device mic access or tap Retry.",
            fatal: false,
          }),
          recovered: false,
        };
      }
      return { issue: null, recovered: false };
    }

    // Real non-zero audio arrived!
    this.zeroStreakStartedAt = null;
    const recovered =
      this.activeIssueCode === "no_frames" ||
      this.activeIssueCode === "silent_zeros" ||
      this.activeIssueCode === "track_muted";
    if (recovered) {
      this.activeIssueCode = null;
    }
    return { issue: null, recovered };
  }

  checkTimers(nowMs: number): CaptureHealthIssue | null {
    if (this.trackEnded) return null;

    const referenceTime = this.lastFrameAt ?? this.startedAt;
    if (nowMs - referenceTime >= this.noFramesTimeoutMs) {
      return this.emitOnce({
        code: "no_frames",
        message:
          "No audio arrived from your microphone for 2 seconds. Tap Retry to restart the mic.",
        fatal: false,
      });
    }

    if (
      this.zeroStreakStartedAt !== null &&
      nowMs - this.zeroStreakStartedAt >= this.zeroAudioTimeoutMs
    ) {
      return this.emitOnce({
        code: "silent_zeros",
        message:
          "Microphone is sending only silent zeros for 3 seconds. Check device mic access or tap Retry.",
        fatal: false,
      });
    }

    return null;
  }

  onTrackMute(): CaptureHealthIssue | null {
    this.trackMuted = true;
    return this.emitOnce({
      code: "track_muted",
      message:
        "Your microphone was muted by the browser or device. Check your mic or tap Retry.",
      fatal: false,
    });
  }

  onTrackUnmute(): boolean {
    this.trackMuted = false;
    if (this.activeIssueCode === "track_muted") {
      this.activeIssueCode = null;
      return true;
    }
    return false;
  }

  onTrackEnded(): CaptureHealthIssue | null {
    this.trackEnded = true;
    return this.emitOnce({
      code: "track_ended",
      message:
        "Your microphone stopped or disconnected. Tap Retry to turn it back on.",
      fatal: true,
    });
  }

  onContextStateChange(state: string): {
    issue: CaptureHealthIssue | null;
    recovered: boolean;
  } {
    if (state === "running") {
      const recovered =
        this.activeIssueCode === "context_interrupted" ||
        this.activeIssueCode === "context_suspended";
      if (recovered) {
        this.activeIssueCode = null;
      }
      return { issue: null, recovered };
    }

    if (state === "interrupted") {
      return {
        issue: this.emitOnce({
          code: "context_interrupted",
          message:
            "Microphone audio was interrupted by the browser or another app. Tap Retry to resume.",
          fatal: false,
        }),
        recovered: false,
      };
    }

    if (state === "suspended" || state === "closed") {
      return {
        issue: this.emitOnce({
          code: "context_suspended",
          message: `Microphone audio paused by the browser (AudioContext state: ${state}). Tap Retry to resume.`,
          fatal: state === "closed",
        }),
        recovered: false,
      };
    }

    return { issue: null, recovered: false };
  }

  isTrackMuted(): boolean {
    return this.trackMuted;
  }

  private emitOnce(issue: CaptureHealthIssue): CaptureHealthIssue | null {
    if (this.activeIssueCode === issue.code) {
      return null;
    }
    this.activeIssueCode = issue.code;
    return issue;
  }
}
