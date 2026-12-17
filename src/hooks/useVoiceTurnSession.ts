import { useCallback, useEffect, useRef, useState } from "react";
import {
  encodeFloat32ToWavBase64,
  type NoiseReductionLevel,
} from "../utils/audioPcm";
import {
  createTapAudioContext,
  listAudioInputDevices,
  startNoiseReducedCapture,
  type AudioInputOption,
  type NoiseReducedCapture,
} from "../utils/audioCapture";
import type { CaptureHealthIssue } from "../utils/captureHealth";
import {
  LIVE_MAX_BUFFER_SECONDS,
  MIN_SEND_SAMPLES,
  MIN_STOP_DRAIN_SAMPLES,
  TurnAudioBuffer,
} from "../utils/turnBuffer";
import { VoiceSessionCoordinator } from "../utils/voiceSessionQueue";
import {
  playBase64Audio,
  unlockSharedAudioPlayback,
  type ActiveAudioPlayback,
} from "../utils/audioPlayback";
import { publishPlayback } from "../utils/playbackProgress";
import type { LangCode } from "../utils/languagePairs";

export interface RecentContextItem {
  sourceText: string;
  translatedText: string;
}

export interface TranslateAudioRequest {
  audio: Float32Array;
  sourceLang: LangCode;
  targetLang: LangCode;
  glossary?: string;
  recentContext?: RecentContextItem[];
  voiceName?: string;
}

export interface TranslateAudioAutoDetectRequest {
  audio: Float32Array;
  candidateLanguages: [LangCode, LangCode];
  glossary?: string;
  recentContext?: RecentContextItem[];
  voiceName?: string;
}

export type TranslateAudioAutoDetectResult =
  | {
      status: "ok";
      hasSpeech: boolean;
      unsure: boolean;
      detectedLang: LangCode | null;
      targetLang: LangCode | null;
      confidence: "high" | "medium" | "low";
      sourceTranscript: string;
      translatedText: string;
      phoneticGuide: string;
    }
  | {
      status: "aborted";
    }
  | {
      status: "error";
      httpStatus: number | null;
      code?: string;
      error?: string;
    };

export type TranslateAudioResult =
  | {
      status: "ok";
      hasSpeech: boolean;
      sourceTranscript: string;
      translatedText: string;
      phoneticGuide: string;
    }
  | {
      status: "aborted";
    }
  | {
      status: "error";
      httpStatus: number | null;
      code?: string;
      error?: string;
    };

export interface SynthesizeVoiceRequest {
  text: string;
  targetLang: LangCode;
  voiceName?: string;
}

export type SynthesizeVoiceResult =
  | {
      status: "ok";
      audioBase64: string;
      mimeType: string;
    }
  | {
      status: "aborted";
    }
  | {
      status: "error";
      httpStatus: number | null;
      code?: string;
      error?: string;
    };

export interface StartCaptureParams {
  deviceId?: string;
  noiseReduction: NoiseReductionLevel;
  shouldIgnoreFrame?: () => boolean;
  onRawFrame?: (processed: Float32Array, gateOpen: boolean) => void;
  onSpeechDetected?: () => void;
  onAutoFlush?: (reason: "silence" | "max_turn" | "max_cap") => void;
  onFallbackToDefault?: () => void;
  onHealthIssue?: (issue: CaptureHealthIssue) => void;
  onHealthRecovered?: () => void;
  /** Optional pre-created AudioContext if the caller created one inside a tap. */
  context?: AudioContext;
}

export interface PlayAudioParams {
  audioBase64: string;
  mimeType?: string;
  playbackRate?: number;
  tailMs?: number;
  segmentId?: string;
  onStart?: () => void;
  onError?: (reason: string) => void;
}

export interface ReplaySegmentParams {
  id: string;
  text: string;
  targetLang: LangCode;
  voiceName?: string;
  playbackRate?: number;
  onPlaybackStart?: () => void;
  onPlaybackError?: (reason: string) => void;
  onRequestError?: (err: { code?: string; error?: string; message?: string }) => void;
}

export interface UseVoiceTurnSessionOptions {
  maxBufferSeconds?: number;
  onSpeakingChange?: (speaking: boolean) => void;
  onAbortExtraResources?: () => void;
}

/**
 * Shared hook encapsulating microphone capture (AudioWorklet/ScriptProcessor),
 * TurnAudioBuffer silence/cap buffering, /api/translate-audio requests,
 * /api/tts voice synthesis, playBase64Audio playback, replay, and the
 * decoupled VoiceSessionCoordinator queue. Used by both Lecture and
 * Face-to-Face Conversation modes.
 */
export function useVoiceTurnSession(options?: UseVoiceTurnSessionOptions) {
  const maxBufferSeconds = options?.maxBufferSeconds ?? LIVE_MAX_BUFFER_SECONDS;

  const [audioInputs, setAudioInputs] = useState<AudioInputOption[]>([]);
  const [hasBufferedSpeech, setHasBufferedSpeech] = useState(false);
  const [quietMicWarning, setQuietMicWarning] = useState(false);
  const [isTranslatingTurn, setIsTranslatingTurn] = useState(false);
  const [isSpeakingBack, setIsSpeakingBackState] = useState(false);
  const [replayingId, setReplayingId] = useState<string | null>(null);

  const isMountedRef = useRef(true);
  const captureRef = useRef<NoiseReducedCapture | null>(null);
  const captureSessionIdRef = useRef(0);
  const activePlaybackRef = useRef<ActiveAudioPlayback | null>(null);
  const translateAbortRef = useRef<AbortController | null>(null);
  const ttsAbortRef = useRef<AbortController | null>(null);
  const replayAbortRef = useRef<AbortController | null>(null);
  const isSpeakingBackRef = useRef(false);
  const replayingIdRef = useRef<string | null>(null);

  const turnBufferRef = useRef<TurnAudioBuffer>(
    new TurnAudioBuffer({ maxBufferSeconds })
  );
  const lastCanManualSendRef = useRef(false);
  const lastHasSpeechRef = useRef(false);
  const lastQuietWarnRef = useRef(false);
  const coordinatorRef = useRef<VoiceSessionCoordinator | null>(null);

  const onSpeakingChangeRef = useRef(options?.onSpeakingChange);
  const onAbortExtraResourcesRef = useRef(options?.onAbortExtraResources);

  useEffect(() => {
    onSpeakingChangeRef.current = options?.onSpeakingChange;
  }, [options?.onSpeakingChange]);

  useEffect(() => {
    onAbortExtraResourcesRef.current = options?.onAbortExtraResources;
  }, [options?.onAbortExtraResources]);

  const setSpeakingBack = useCallback((value: boolean) => {
    isSpeakingBackRef.current = value;
    if (isMountedRef.current) {
      setIsSpeakingBackState(value);
    }
    onSpeakingChangeRef.current?.(value);
  }, []);

  const refreshAudioInputs = useCallback(() => {
    void listAudioInputDevices().then((devices) => {
      if (isMountedRef.current) {
        setAudioInputs(devices);
      }
    });
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    refreshAudioInputs();
    const mediaDevices =
      typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
    if (!mediaDevices?.addEventListener) {
      return () => {
        isMountedRef.current = false;
      };
    }
    const handleDeviceChange = () => {
      refreshAudioInputs();
    };
    mediaDevices.addEventListener("devicechange", handleDeviceChange);
    return () => {
      isMountedRef.current = false;
      mediaDevices.removeEventListener("devicechange", handleDeviceChange);
    };
  }, [refreshAudioInputs]);

  const resetBufferUiFlags = useCallback(() => {
    lastCanManualSendRef.current = false;
    lastHasSpeechRef.current = false;
    lastQuietWarnRef.current = false;
    if (isMountedRef.current) {
      setHasBufferedSpeech(false);
      setQuietMicWarning(false);
    }
  }, []);

  const stopPlayback = useCallback(() => {
    if (activePlaybackRef.current) {
      activePlaybackRef.current.cancel();
      activePlaybackRef.current = null;
    }
    setSpeakingBack(false);
  }, [setSpeakingBack]);

  const stopVoiceOutput = useCallback(() => {
    ttsAbortRef.current?.abort();
    ttsAbortRef.current = null;
    replayAbortRef.current?.abort();
    replayAbortRef.current = null;
    replayingIdRef.current = null;
    if (isMountedRef.current) {
      setReplayingId(null);
    }
    stopPlayback();
  }, [stopPlayback]);

  const getCoordinator = useCallback((): VoiceSessionCoordinator => {
    if (!coordinatorRef.current) {
      coordinatorRef.current = new VoiceSessionCoordinator({
        onTranslatingChange: (translating) => {
          if (isMountedRef.current) {
            setIsTranslatingTurn(translating);
          }
        },
        onSpeakingChange: (speaking) => {
          setSpeakingBack(speaking);
        },
        onAbortResources: () => {
          translateAbortRef.current?.abort();
          translateAbortRef.current = null;
          ttsAbortRef.current?.abort();
          ttsAbortRef.current = null;
          stopPlayback();
          onAbortExtraResourcesRef.current?.();
        },
      });
    }
    return coordinatorRef.current;
  }, [setSpeakingBack, stopPlayback]);

  const stopCapture = useCallback(
    (isUnmounting = false) => {
      captureSessionIdRef.current += 1;
      if (captureRef.current) {
        captureRef.current.stop();
        captureRef.current = null;
      }
      turnBufferRef.current.resetSession();
      lastCanManualSendRef.current = false;
      lastHasSpeechRef.current = false;
      lastQuietWarnRef.current = false;
      if (!isUnmounting && isMountedRef.current) {
        setHasBufferedSpeech(false);
        setQuietMicWarning(false);
      }
    },
    []
  );

  const startCapture = useCallback(
    async (
      params: StartCaptureParams
    ): Promise<{ ok: true; capture: NoiseReducedCapture } | { ok: false; cancelled: boolean; error?: unknown }> => {
      unlockSharedAudioPlayback();
      const activeCaptureId = ++captureSessionIdRef.current;
      const tapCtx = params.context ?? createTapAudioContext();

      turnBufferRef.current.resetSession();
      lastCanManualSendRef.current = false;
      lastHasSpeechRef.current = false;
      lastQuietWarnRef.current = false;
      if (isMountedRef.current) {
        setHasBufferedSpeech(false);
        setQuietMicWarning(false);
      }

      try {
        const capture = await startNoiseReducedCapture({
          deviceId: params.deviceId || undefined,
          noiseReduction: params.noiseReduction,
          context: tapCtx,
          onFallbackToDefault: params.onFallbackToDefault,
          onHealthIssue: (issue) => {
            if (
              !isMountedRef.current ||
              activeCaptureId !== captureSessionIdRef.current
            ) {
              return;
            }
            params.onHealthIssue?.(issue);
          },
          onHealthRecovered: () => {
            if (
              !isMountedRef.current ||
              activeCaptureId !== captureSessionIdRef.current
            ) {
              return;
            }
            params.onHealthRecovered?.();
          },
          onAudioFrame: (frame) => {
            if (activeCaptureId !== captureSessionIdRef.current) return;
            if (params.shouldIgnoreFrame?.()) return;

            if (params.onRawFrame) {
              params.onRawFrame(frame.processed, frame.gateOpen);
              return;
            }

            const update = turnBufferRef.current.pushFrame(
              frame.processed,
              frame.gateOpen,
              Date.now()
            );

            if (update.canManualSend !== lastCanManualSendRef.current) {
              lastCanManualSendRef.current = update.canManualSend;
              if (isMountedRef.current) {
                setHasBufferedSpeech(update.canManualSend);
              }
            }

            if (update.hasSpeech && !lastHasSpeechRef.current) {
              lastHasSpeechRef.current = true;
              if (isMountedRef.current) {
                setQuietMicWarning(false);
              }
              params.onSpeechDetected?.();
            }

            if (update.isQuietWarning !== lastQuietWarnRef.current) {
              lastQuietWarnRef.current = update.isQuietWarning;
              if (isMountedRef.current) {
                setQuietMicWarning(update.isQuietWarning);
              }
            }

            if (update.autoFlushReason !== null) {
              params.onAutoFlush?.(update.autoFlushReason);
            }
          },
        });

        if (
          !isMountedRef.current ||
          activeCaptureId !== captureSessionIdRef.current
        ) {
          capture.stop();
          if (tapCtx && tapCtx.state !== "closed") {
            void tapCtx.close().catch(() => {});
          }
          return { ok: false, cancelled: true };
        }

        captureRef.current = capture;
        refreshAudioInputs();
        return { ok: true, capture };
      } catch (err) {
        if (tapCtx && tapCtx.state !== "closed") {
          void tapCtx.close().catch(() => {});
        }
        const cancelled =
          !isMountedRef.current ||
          activeCaptureId !== captureSessionIdRef.current;
        return { ok: false, cancelled, error: err };
      }
    },
    [refreshAudioInputs]
  );

  const takeBufferedAudio = useCallback(
    (opts?: { manual?: boolean; minSamples?: number; resetBelowMin?: boolean }) => {
      const merged = turnBufferRef.current.takeAudio({
        minSamples: opts?.minSamples ?? MIN_SEND_SAMPLES,
        resetBelowMin: opts?.resetBelowMin ?? !opts?.manual,
      });
      resetBufferUiFlags();
      return merged;
    },
    [resetBufferUiFlags]
  );

  const takeBufferedAudioForStop = useCallback(
    (minSamples = MIN_STOP_DRAIN_SAMPLES) => {
      const merged = turnBufferRef.current.takeAudioForStop(minSamples);
      resetBufferUiFlags();
      return merged;
    },
    [resetBufferUiFlags]
  );

  const hasSpeechInCurrentTurn = useCallback(
    () => turnBufferRef.current.hasSpeechInCurrentTurn(),
    []
  );

  const clearCurrentTurn = useCallback(() => {
    turnBufferRef.current.clearCurrentTurn();
    lastCanManualSendRef.current = false;
    lastHasSpeechRef.current = false;
    if (isMountedRef.current) {
      setHasBufferedSpeech(false);
    }
  }, []);

  const setNoiseReduction = useCallback((level: NoiseReductionLevel) => {
    captureRef.current?.setNoiseReduction(level);
  }, []);

  const getAnalyser = useCallback(() => captureRef.current?.analyser ?? null, []);

  const translateAudioTurn = useCallback(
    async (req: TranslateAudioRequest): Promise<TranslateAudioResult> => {
      const wavBase64 = encodeFloat32ToWavBase64(req.audio, 16000);
      const controller = new AbortController();
      translateAbortRef.current = controller;

      try {
        const res = await fetch("/api/translate-audio", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            audioBase64: wavBase64,
            mimeType: "audio/wav",
            sourceLang: req.sourceLang,
            targetLang: req.targetLang,
            glossary: req.glossary?.trim() ?? "",
            recentContext: req.recentContext ?? [],
            speakOutput: false,
            voiceName: req.voiceName ?? "Kore",
          }),
        });

        const data = (await res.json().catch(() => ({}))) as {
          hasSpeech?: boolean;
          sourceTranscript?: string;
          translatedText?: string;
          phoneticGuide?: string;
          error?: string;
          code?: string;
        };

        if (controller.signal.aborted || !isMountedRef.current) {
          return { status: "aborted" };
        }

        if (!res.ok) {
          return {
            status: "error",
            httpStatus: res.status,
            code: data.code,
            error: data.error,
          };
        }

        return {
          status: "ok",
          hasSpeech: Boolean(data.hasSpeech && data.translatedText),
          sourceTranscript: data.sourceTranscript ?? "",
          translatedText: data.translatedText ?? "",
          phoneticGuide: data.phoneticGuide ?? "",
        };
      } catch (err) {
        if (
          controller.signal.aborted ||
          !isMountedRef.current ||
          (err instanceof DOMException && err.name === "AbortError")
        ) {
          return { status: "aborted" };
        }
        return {
          status: "error",
          httpStatus: null,
          error: err instanceof Error ? err.message : undefined,
        };
      } finally {
        if (translateAbortRef.current === controller) {
          translateAbortRef.current = null;
        }
      }
    },
    []
  );

  const translateAudioAutoDetectTurn = useCallback(
    async (
      req: TranslateAudioAutoDetectRequest
    ): Promise<TranslateAudioAutoDetectResult> => {
      const wavBase64 = encodeFloat32ToWavBase64(req.audio, 16000);
      const controller = new AbortController();
      translateAbortRef.current = controller;

      try {
        const res = await fetch("/api/translate-audio", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            audioBase64: wavBase64,
            mimeType: "audio/wav",
            candidateLanguages: req.candidateLanguages,
            glossary: req.glossary?.trim() ?? "",
            recentContext: req.recentContext ?? [],
            speakOutput: false,
            voiceName: req.voiceName ?? "Kore",
          }),
        });

        const data = (await res.json().catch(() => ({}))) as {
          hasSpeech?: boolean;
          unsure?: boolean;
          detectedLang?: LangCode | null;
          targetLang?: LangCode | null;
          confidence?: "high" | "medium" | "low";
          sourceTranscript?: string;
          translatedText?: string;
          phoneticGuide?: string;
          error?: string;
          code?: string;
        };

        if (controller.signal.aborted || !isMountedRef.current) {
          return { status: "aborted" };
        }

        if (!res.ok) {
          return {
            status: "error",
            httpStatus: res.status,
            code: data.code,
            error: data.error,
          };
        }

        return {
          status: "ok",
          hasSpeech: Boolean(data.hasSpeech),
          unsure: Boolean(data.unsure),
          detectedLang: data.detectedLang ?? null,
          targetLang: data.targetLang ?? null,
          confidence: data.confidence ?? "low",
          sourceTranscript: data.sourceTranscript ?? "",
          translatedText: data.translatedText ?? "",
          phoneticGuide: data.phoneticGuide ?? "",
        };
      } catch (err) {
        if (
          controller.signal.aborted ||
          !isMountedRef.current ||
          (err instanceof DOMException && err.name === "AbortError")
        ) {
          return { status: "aborted" };
        }
        return {
          status: "error",
          httpStatus: null,
          error: err instanceof Error ? err.message : undefined,
        };
      } finally {
        if (translateAbortRef.current === controller) {
          translateAbortRef.current = null;
        }
      }
    },
    []
  );

  const synthesizeVoice = useCallback(
    async (req: SynthesizeVoiceRequest): Promise<SynthesizeVoiceResult> => {
      const controller = new AbortController();
      ttsAbortRef.current = controller;

      try {
        const res = await fetch("/api/tts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            text: req.text,
            targetLang: req.targetLang,
            voiceName:
              req.voiceName && req.voiceName !== "mirror"
                ? req.voiceName
                : "Kore",
          }),
        });

        const data = (await res.json().catch(() => ({}))) as {
          audioBase64?: string;
          mimeType?: string;
          error?: string;
          code?: string;
        };

        if (controller.signal.aborted || !isMountedRef.current) {
          return { status: "aborted" };
        }

        if (!res.ok || !data.audioBase64) {
          return {
            status: "error",
            httpStatus: res.status,
            code: data.code,
            error: data.error,
          };
        }

        return {
          status: "ok",
          audioBase64: data.audioBase64,
          mimeType: data.mimeType ?? "audio/wav",
        };
      } catch (err) {
        if (
          controller.signal.aborted ||
          !isMountedRef.current ||
          (err instanceof DOMException && err.name === "AbortError")
        ) {
          return { status: "aborted" };
        }
        return {
          status: "error",
          httpStatus: null,
          error: err instanceof Error ? err.message : undefined,
        };
      } finally {
        if (ttsAbortRef.current === controller) {
          ttsAbortRef.current = null;
        }
      }
    },
    []
  );

  const playAudioClip = useCallback((params: PlayAudioParams): Promise<void> => {
    if (!isMountedRef.current) return Promise.resolve();

    if (activePlaybackRef.current) {
      activePlaybackRef.current.cancel();
      activePlaybackRef.current = null;
    }

    const playback = playBase64Audio({
      audioBase64: params.audioBase64,
      mimeType: params.mimeType ?? "audio/wav",
      playbackRate: params.playbackRate ?? 1.0,
      tailMs: params.tailMs ?? 220,
      onStart: params.onStart,
      onError: params.onError,
      onProgress: params.segmentId
        ? (progress) => {
            publishPlayback(params.segmentId!, progress, true);
          }
        : undefined,
    });
    activePlaybackRef.current = playback;

    return playback.finished.finally(() => {
      if (params.segmentId) {
        publishPlayback(params.segmentId, 1, false);
      }
      if (activePlaybackRef.current === playback) {
        activePlaybackRef.current = null;
      }
    });
  }, []);

  const replaySegment = useCallback(
    async (params: ReplaySegmentParams): Promise<void> => {
      if (replayingIdRef.current) return;
      unlockSharedAudioPlayback();
      stopPlayback();

      replayAbortRef.current?.abort();
      const controller = new AbortController();
      replayAbortRef.current = controller;

      replayingIdRef.current = params.id;
      if (isMountedRef.current) {
        setReplayingId(params.id);
      }

      try {
        const res = await fetch("/api/tts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            text: params.text,
            targetLang: params.targetLang,
            voiceName:
              params.voiceName && params.voiceName !== "mirror"
                ? params.voiceName
                : "Kore",
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          audioBase64?: string;
          mimeType?: string;
          error?: string;
          code?: string;
        };
        if (controller.signal.aborted || !isMountedRef.current) {
          return;
        }
        if (!res.ok || !data.audioBase64) {
          params.onRequestError?.({ code: data.code, error: data.error });
          return;
        }

        setSpeakingBack(true);
        try {
          await playAudioClip({
            audioBase64: data.audioBase64,
            mimeType: data.mimeType ?? "audio/wav",
            playbackRate: params.playbackRate ?? (params.targetLang === "km" ? 1.15 : 1.0),
            tailMs: 220,
            segmentId: params.id,
            onStart: params.onPlaybackStart,
            onError: params.onPlaybackError,
          });
        } finally {
          if (isMountedRef.current && activePlaybackRef.current === null) {
            setSpeakingBack(false);
          }
        }
      } catch (err) {
        if (
          controller.signal.aborted ||
          !isMountedRef.current ||
          (err instanceof DOMException && err.name === "AbortError")
        ) {
          return;
        }
        params.onRequestError?.({
          message: err instanceof Error ? err.message : undefined,
        });
      } finally {
        if (replayAbortRef.current === controller) {
          replayAbortRef.current = null;
        }
        if (replayingIdRef.current === params.id) {
          replayingIdRef.current = null;
          if (isMountedRef.current) {
            setReplayingId(null);
          }
        }
      }
    },
    [playAudioClip, setSpeakingBack, stopPlayback]
  );

  const abortPendingWork = useCallback(() => {
    coordinatorRef.current?.abort();
    translateAbortRef.current?.abort();
    translateAbortRef.current = null;
    ttsAbortRef.current?.abort();
    ttsAbortRef.current = null;
    replayAbortRef.current?.abort();
    replayAbortRef.current = null;
    stopPlayback();
    if (isMountedRef.current) {
      setIsTranslatingTurn(false);
      setReplayingId(null);
    }
    replayingIdRef.current = null;
  }, [stopPlayback]);

  const abortAll = useCallback(
    (isUnmounting = false) => {
      stopCapture(isUnmounting);
      coordinatorRef.current?.abort();
      translateAbortRef.current?.abort();
      translateAbortRef.current = null;
      ttsAbortRef.current?.abort();
      ttsAbortRef.current = null;
      replayAbortRef.current?.abort();
      replayAbortRef.current = null;
      if (activePlaybackRef.current) {
        activePlaybackRef.current.cancel();
        activePlaybackRef.current = null;
      }
      isSpeakingBackRef.current = false;
      replayingIdRef.current = null;
      if (!isUnmounting && isMountedRef.current) {
        setIsSpeakingBackState(false);
        setIsTranslatingTurn(false);
        setReplayingId(null);
      }
    },
    [stopCapture]
  );

  useEffect(() => {
    return () => {
      abortAll(true);
    };
  }, [abortAll]);

  return {
    audioInputs,
    refreshAudioInputs,
    hasBufferedSpeech,
    quietMicWarning,
    setQuietMicWarning,
    isTranslatingTurn,
    isSpeakingBack,
    isSpeakingBackRef,
    setSpeakingBack,
    replayingId,
    activePlaybackRef,
    startCapture,
    stopCapture,
    takeBufferedAudio,
    takeBufferedAudioForStop,
    hasSpeechInCurrentTurn,
    clearCurrentTurn,
    setNoiseReduction,
    getAnalyser,
    translateAudioTurn,
    translateAudioAutoDetectTurn,
    synthesizeVoice,
    playAudioClip,
    stopPlayback,
    stopVoiceOutput,
    replaySegment,
    getCoordinator,
    abortPendingWork,
    abortAll,
  };
}
