import { subscribePlayback, trackAudioPlayback } from "./playbackProgress";

export interface ActiveAudioPlayback {
  finished: Promise<void>;
  cancel: () => void;
}

export interface PlayBase64AudioOptions {
  audioBase64: string;
  mimeType?: string;
  onStart?: (audio: HTMLAudioElement | null, durationSec: number) => void;
  onProgress?: (progress: number) => void;
  tailMs?: number;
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
    const ctx = getSharedAudioContext();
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
          resumeTimer = setTimeout(finish, 150);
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
          const copy = bytes.buffer.slice(
            bytes.byteOffset,
            bytes.byteOffset + bytes.byteLength
          );
          const buffer = await ctx.decodeAudioData(copy);
          if (cancelled || settled) return;

          const source = ctx.createBufferSource();
          source.buffer = buffer;
          source.connect(ctx.destination);
          activeSource = source;

          const onContextStateChange = () => {
            if (ctx.state === "closed") {
              settle();
            }
          };
          ctx.addEventListener?.("statechange", onContextStateChange);
          removeStateChange = () => {
            ctx.removeEventListener?.("statechange", onContextStateChange);
          };

          const startTime = ctx.currentTime;
          const duration = buffer.duration;

          source.onended = () => {
            finishNaturally();
          };

          source.start(0);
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

      const audio = new Audio(blobUrl);
      activeAudio = audio;

      audio.onended = () => {
        finishNaturally();
      };
      audio.onerror = () => {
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

      options.onStart?.(
        audio,
        Number.isFinite(audio.duration) ? audio.duration : 0
      );
    } catch {
      settle();
    }
  })();

  return { finished, cancel };
}
