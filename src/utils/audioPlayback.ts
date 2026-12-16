import { subscribePlayback, trackAudioPlayback } from "./playbackProgress";

export const PLAYBACK_SAFETY_MARGIN_MS = 2000;
const DEFAULT_FALLBACK_DURATION_SEC = 2;
const DEFAULT_INTERRUPT_GRACE_MS = 300;

export interface ActiveAudioPlayback {
  finished: Promise<void>;
  cancel: () => void;
}

export interface PlayBase64AudioOptions {
  audioBase64: string;
  mimeType?: string;
  playbackRate?: number;
  onStart?: (audio: HTMLAudioElement | null, durationSec: number) => void;
  onProgress?: (progress: number) => void;
  onError?: (reason: string) => void;
  tailMs?: number;
  /** Safety margin added to expected duration before forcing settlement (default 2000ms). */
  safetyMarginMs?: number;
  /** Grace window before settling when AudioContext enters suspended/interrupted (default 300ms). */
  interruptGraceMs?: number;
}

export function clampPlaybackRate(rate: number | undefined): number {
  if (typeof rate !== "number" || !Number.isFinite(rate)) return 1;
  return Math.min(1.5, Math.max(0.75, Math.round(rate * 100) / 100));
}

/**
 * Computes the maximum time to wait before settling playback when no end event
 * arrives: expected playback duration + 2 seconds (configurable for tests).
 */
export function computePlaybackSafetyTimeoutMs(
  expectedDurationSec: number,
  safetyMarginMs = PLAYBACK_SAFETY_MARGIN_MS
): number {
  const safeMargin =
    typeof safetyMarginMs === "number" && Number.isFinite(safetyMarginMs) && safetyMarginMs >= 0
      ? safetyMarginMs
      : PLAYBACK_SAFETY_MARGIN_MS;
  const durationMs =
    typeof expectedDurationSec === "number" &&
    Number.isFinite(expectedDurationSec) &&
    expectedDurationSec > 0
      ? Math.ceil(expectedDurationSec * 1000)
      : DEFAULT_FALLBACK_DURATION_SEC * 1000;
  return durationMs + safeMargin;
}

/**
 * Estimates audio duration in seconds from a RIFF WAV header or raw PCM16 byte length.
 */
export function estimateAudioDurationSec(
  bytes: Uint8Array,
  mimeType?: string
): number | null {
  if (bytes.byteLength === 0) return null;
  if (hasRiffHeader(bytes) && bytes.byteLength >= 44) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, 44);
    const byteRate = view.getUint32(28, true);
    if (byteRate > 0) {
      const dataBytes = Math.max(0, bytes.byteLength - 44);
      const sec = dataBytes / byteRate;
      return Number.isFinite(sec) && sec > 0 ? sec : null;
    }
  }
  if (/audio\/(l16|pcm)\b/i.test(mimeType ?? "")) {
    const sampleRate = parsePcmSampleRate(mimeType, 24_000);
    const samples = Math.floor(bytes.byteLength / 2);
    const sec = samples / sampleRate;
    return Number.isFinite(sec) && sec > 0 ? sec : null;
  }
  return null;
}

function parsePcmSampleRate(mimeType: string | undefined, fallback = 24_000): number {
  if (!mimeType) return fallback;
  const match = mimeType.match(/rate\s*=\s*(\d{4,6})/i);
  if (!match) return fallback;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed >= 8_000 && parsed <= 96_000
    ? parsed
    : fallback;
}

function hasRiffHeader(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46
  );
}

function decodeRawPcm16ToAudioBuffer(
  ctx: AudioContext,
  bytes: Uint8Array,
  sampleRate: number
): AudioBuffer | null {
  const sampleCount = Math.floor(bytes.byteLength / 2);
  if (sampleCount <= 0) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, sampleCount * 2);
  const float32 = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i += 1) {
    float32[i] = view.getInt16(i * 2, true) / 32768;
  }
  const buffer = ctx.createBuffer(1, sampleCount, sampleRate);
  buffer.copyToChannel(float32, 0);
  return buffer;
}

let sharedAudioContext: AudioContext | null = null;
let playbackTrackingCounter = 0;

function getAudioContextCtor(): (typeof AudioContext) | null {
  if (typeof globalThis === "undefined") return null;
  const g = globalThis as typeof globalThis & {
    webkitAudioContext?: typeof AudioContext;
  };
  return g.AudioContext ?? g.webkitAudioContext ?? null;
}

/**
 * Decodes a standard base64 string into a Uint8Array backed by an ArrayBuffer.
 */
export function base64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  if (!base64) {
    return new Uint8Array(new ArrayBuffer(0));
  }
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(new ArrayBuffer(len));
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Creates or returns a singleton playback AudioContext and calls `resume()`
 * synchronously inside a user gesture to unlock audio playback on iOS Safari
 * and mobile browsers. Safe no-op when AudioContext is unavailable.
 */
export function unlockSharedAudioPlayback(): AudioContext | null {
  const Ctor = getAudioContextCtor();
  if (!Ctor) return null;

  if (!sharedAudioContext || sharedAudioContext.state === "closed") {
    try {
      sharedAudioContext = new Ctor();
    } catch {
      return null;
    }
  }

  if (sharedAudioContext.state !== "running") {
    try {
      void sharedAudioContext.resume().catch(() => {
        // Ignore autoplay rejection outside gesture; fallback handles playback
      });
    } catch {
      // Ignore synchronous resume errors
    }
  }

  return sharedAudioContext;
}

/**
 * Returns the cached singleton playback AudioContext if open, or null.
 */
export function getSharedAudioContext(): AudioContext | null {
  if (!sharedAudioContext || sharedAudioContext.state === "closed") {
    return null;
  }
  return sharedAudioContext;
}

/**
 * Plays base64-encoded audio using the unlocked shared AudioContext when
 * available, falling back to an HTMLAudioElement backed by a revoked Blob URL.
 * Guarantees deadlock-free settlement on natural end, error, external OS/headset
 * pause, or explicit `cancel()`.
 */
export function playBase64Audio(
  options: PlayBase64AudioOptions
): ActiveAudioPlayback {
  let settled = false;
  let cancelled = false;
  let playbackEnded = false;
  let resolveFinished!: () => void;

  const finished = new Promise<void>((resolve) => {
    resolveFinished = resolve;
  });

  let activeSource: AudioBufferSourceNode | null = null;
  let activeAudio: HTMLAudioElement | null = null;
  let blobUrl: string | null = null;
  let rafId: number | null = null;
  let tailTimer: ReturnType<typeof setTimeout> | null = null;
  let resumeTimer: ReturnType<typeof setTimeout> | null = null;
  let safetyTimer: ReturnType<typeof setTimeout> | null = null;
  let interruptGraceTimer: ReturnType<typeof setTimeout> | null = null;
  let stopTracking: (() => void) | null = null;
  let stopProgressSub: (() => void) | null = null;
  let removeStateChange: (() => void) | null = null;

  const clearRaf = () => {
    if (rafId !== null) {
      if (typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId);
      }
      rafId = null;
    }
  };

  const clearTailTimer = () => {
    if (tailTimer !== null) {
      clearTimeout(tailTimer);
      tailTimer = null;
    }
  };

  const clearResumeTimer = () => {
    if (resumeTimer !== null) {
      clearTimeout(resumeTimer);
      resumeTimer = null;
    }
  };

  const clearSafetyTimer = () => {
    if (safetyTimer !== null) {
      clearTimeout(safetyTimer);
      safetyTimer = null;
    }
  };

  const clearInterruptGraceTimer = () => {
    if (interruptGraceTimer !== null) {
      clearTimeout(interruptGraceTimer);
      interruptGraceTimer = null;
    }
  };

  const armSafetyTimer = (expectedDurationSec: number) => {
    clearSafetyTimer();
    const timeoutMs = computePlaybackSafetyTimeoutMs(
      expectedDurationSec,
      options.safetyMarginMs
    );
    safetyTimer = setTimeout(() => {
      safetyTimer = null;
      settle();
    }, timeoutMs);
  };

  const revokeBlobUrl = () => {
    if (blobUrl) {
      try {
        URL.revokeObjectURL(blobUrl);
      } catch {
        // Ignore URL revocation errors
      }
      blobUrl = null;
    }
  };

  const cleanupPlaybackResources = () => {
    clearRaf();
    clearResumeTimer();
    clearSafetyTimer();
    clearInterruptGraceTimer();

    if (removeStateChange) {
      removeStateChange();
      removeStateChange = null;
    }

    if (activeSource) {
      const source = activeSource;
      activeSource = null;
      source.onended = null;
      try {
        source.stop();
      } catch {
        // Source may have already stopped
      }
      try {
        source.disconnect();
      } catch {
        // Ignore disconnect errors
      }
    }

    if (stopTracking) {
      const stop = stopTracking;
      stopTracking = null;
      stop();
    }

    if (stopProgressSub) {
      const unsub = stopProgressSub;
      stopProgressSub = null;
      unsub();
    }

    if (activeAudio) {
      const audio = activeAudio;
      activeAudio = null;
      audio.onended = null;
      audio.onerror = null;
      audio.onpause = null;
      audio.onloadedmetadata = null;
      try {
        audio.pause();
      } catch {
        // Ignore pause errors
      }
    }

    revokeBlobUrl();
  };

  const settle = () => {
    if (settled) return;
    settled = true;
    clearTailTimer();
    cleanupPlaybackResources();
    resolveFinished();
  };

  const finishNaturally = () => {
    if (playbackEnded || cancelled || settled) return;
    playbackEnded = true;
    cleanupPlaybackResources();
    const delay = options.tailMs && options.tailMs > 0 ? options.tailMs : 0;
    if (delay > 0) {
      tailTimer = setTimeout(() => {
        tailTimer = null;
        settle();
      }, delay);
    } else {
      settle();
    }
  };

  const cancel = () => {
    if (settled) return;
    cancelled = true;
    settle();
  };

  void (async () => {
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = base64ToUint8Array(options.audioBase64);
    } catch {
      settle();
      return;
    }

    if (cancelled || settled || bytes.byteLength === 0) {
      settle();
      return;
    }

    // 1. Preferred path: unlocked shared Web Audio context (iOS-safe, zero Blob churn)
    const ctx = getSharedAudioContext() ?? unlockSharedAudioPlayback();
    if (ctx) {
      if (ctx.state !== "running") {
        await new Promise<void>((resolve) => {
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            clearResumeTimer();
            resolve();
          };
          resumeTimer = setTimeout(finish, 250);
          try {
            ctx.resume().then(finish, finish);
          } catch {
            finish();
          }
        });
      }

      if (cancelled || settled) return;

      if (ctx.state === "running") {
        try {
          const isExplicitPcm = /audio\/(l16|pcm)\b/i.test(
            options.mimeType ?? ""
          );
          let buffer: AudioBuffer | null = null;

          if (!isExplicitPcm) {
            try {
              const copy = bytes.buffer.slice(
                bytes.byteOffset,
                bytes.byteOffset + bytes.byteLength
              );
              buffer = await ctx.decodeAudioData(copy);
            } catch {
              // Fall back to direct PCM16 decoding if the server returned headerless PCM
              if (!hasRiffHeader(bytes)) {
                buffer = decodeRawPcm16ToAudioBuffer(
                  ctx,
                  bytes,
                  parsePcmSampleRate(options.mimeType, 24_000)
                );
              }
            }
          } else {
            buffer = decodeRawPcm16ToAudioBuffer(
              ctx,
              bytes,
              parsePcmSampleRate(options.mimeType, 24_000)
            );
          }

          if (!buffer) {
            throw new Error("Could not decode audio buffer");
          }
          if (cancelled || settled) return;

          const rate = clampPlaybackRate(options.playbackRate);
          const source = ctx.createBufferSource();
          source.buffer = buffer;
          source.playbackRate.value = rate;
          source.connect(ctx.destination);
          activeSource = source;

          const interruptGraceMs =
            typeof options.interruptGraceMs === "number" &&
            Number.isFinite(options.interruptGraceMs) &&
            options.interruptGraceMs >= 0
              ? options.interruptGraceMs
              : DEFAULT_INTERRUPT_GRACE_MS;

          const onContextStateChange = () => {
            if (cancelled || settled || playbackEnded) return;
            const state = String(ctx.state);
            if (state === "closed") {
              settle();
              return;
            }
            if (state === "running") {
              clearInterruptGraceTimer();
              return;
            }
            if (state === "suspended" || state === "interrupted") {
              if (state === "suspended") {
                try {
                  void ctx.resume().catch(() => {});
                } catch {
                  // Ignore resume error; grace timer will settle cleanly
                }
              }
              if (interruptGraceTimer === null) {
                interruptGraceTimer = setTimeout(() => {
                  interruptGraceTimer = null;
                  if (cancelled || settled || playbackEnded) return;
                  if (String(ctx.state) !== "running") {
                    options.onError?.(
                      "Browser paused or interrupted sound playback. Tap Enable Sound or Hear Again."
                    );
                    settle();
                  }
                }, interruptGraceMs);
              }
            }
          };
          ctx.addEventListener?.("statechange", onContextStateChange);
          removeStateChange = () => {
            ctx.removeEventListener?.("statechange", onContextStateChange);
          };

          const startTime = ctx.currentTime;
          const duration = buffer.duration / rate;

          source.onended = () => {
            finishNaturally();
          };

          source.start(0);
          armSafetyTimer(duration);
          options.onStart?.(null, duration);

          if (
            options.onProgress &&
            typeof requestAnimationFrame === "function"
          ) {
            const tick = () => {
              if (cancelled || settled || playbackEnded) return;
              const progress =
                Number.isFinite(duration) && duration > 0
                  ? Math.min(
                      1,
                      Math.max(0, (ctx.currentTime - startTime) / duration)
                    )
                  : 1;
              options.onProgress?.(progress);
              rafId = requestAnimationFrame(tick);
            };
            rafId = requestAnimationFrame(tick);
          }
          return;
        } catch {
          if (cancelled || settled) return;
          cleanupPlaybackResources();
        }
      }
    }

    if (cancelled || settled) return;

    // 2. Fallback path: Blob URL + HTMLAudioElement with full pause/error/end guards
    if (
      typeof Audio === "undefined" ||
      typeof Blob === "undefined" ||
      typeof URL === "undefined" ||
      typeof URL.createObjectURL !== "function"
    ) {
      settle();
      return;
    }

    try {
      const copy = bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength
      );
      const blob = new Blob([copy], {
        type: options.mimeType ?? "audio/wav",
      });
      blobUrl = URL.createObjectURL(blob);

      const rate = clampPlaybackRate(options.playbackRate);
      const audio = new Audio(blobUrl);
      audio.playbackRate = rate;
      activeAudio = audio;

      const estimatedRawSec = estimateAudioDurationSec(bytes, options.mimeType);
      const resolveExpectedSec = () => {
        if (Number.isFinite(audio.duration) && audio.duration > 0) {
          return audio.duration / rate;
        }
        if (estimatedRawSec !== null && estimatedRawSec > 0) {
          return estimatedRawSec / rate;
        }
        return DEFAULT_FALLBACK_DURATION_SEC;
      };

      audio.onloadedmetadata = () => {
        if (!cancelled && !settled && !playbackEnded) {
          if (Number.isFinite(audio.duration) && audio.duration > 0) {
            armSafetyTimer(audio.duration / rate);
          }
        }
      };
      audio.onended = () => {
        finishNaturally();
      };
      audio.onerror = () => {
        options.onError?.("Could not play translated audio on this device.");
        settle();
      };
      audio.onpause = () => {
        if (audio.ended) {
          finishNaturally();
        } else {
          settle();
        }
      };

      if (options.onProgress) {
        const trackingId = `__audio_playback_${++playbackTrackingCounter}`;
        stopProgressSub = subscribePlayback(trackingId, (progress, active) => {
          if (active && !cancelled && !settled && !playbackEnded) {
            options.onProgress?.(progress);
          }
        });
        stopTracking = trackAudioPlayback(trackingId, audio);
      }

      await Promise.resolve(audio.play());

      if (cancelled || settled || playbackEnded) {
        try {
          audio.pause();
        } catch {
          // Ignore pause errors
        }
        return;
      }

      armSafetyTimer(resolveExpectedSec());
      options.onStart?.(
        audio,
        Number.isFinite(audio.duration) ? audio.duration : (estimatedRawSec ?? 0)
      );
    } catch (err) {
      const msg =
        err instanceof Error && err.name === "NotAllowedError"
          ? "Browser blocked automatic sound playback. Tap Sound On or Hear Again."
          : "Could not play translated audio on this device.";
      options.onError?.(msg);
      settle();
    }
  })();

  return { finished, cancel };
}
