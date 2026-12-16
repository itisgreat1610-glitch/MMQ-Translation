import { memo, useCallback, useEffect, useRef, useState } from "react";
import {
  Mic,
  MicOff,
  Square,
  Volume2,
  VolumeX,
  Save,
  Trash2,
  RefreshCw,
  AlertCircle,
  Send,
  Loader2,
  SlidersHorizontal,
  ChevronDown,
  Activity,
} from "lucide-react";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import {
  LANGUAGES,
  type PairId,
  type TranslationDirection,
} from "../utils/languagePairs";
import {
  formatClock,
  type TranscriptSegment,
  type TranslationSession,
} from "../utils/transcriptExport";
import {
  base64ToPcm16,
  concatFloat32Arrays,
  encodeFloat32ToWavBase64,
  float32ToPcm16,
  pcm16ToBase64,
  pcm16ToFloat32,
  type NoiseReductionLevel,
} from "../utils/audioPcm";
import {
  listAudioInputDevices,
  startNoiseReducedCapture,
  type AudioInputOption,
  type NoiseReducedCapture,
} from "../utils/audioCapture";
import {
  playBase64Audio,
  unlockSharedAudioPlayback,
  type ActiveAudioPlayback,
} from "../utils/audioPlayback";
import {
  SpeakWavesSymbol,
  VoiceSpeedSymbol,
} from "./UniversalSymbols";
import {
  computeVoiceBandEnergy,
  mapSpectrumToWaveformBars,
  publishVoiceEnergy,
  smoothVoiceEnergy,
} from "../utils/voiceEnergy";
import { directionColors, LANGUAGE_THEME } from "../utils/languageTheme";
import {
  buildBridgeWaveformColors,
  mapWaveformLevel,
} from "../utils/waveformPalette";
import { LanguagePairBar } from "./LanguagePairBar";
import { CaptionList } from "./CaptionList";
import {
  GhostGreeting,
  LiveOrb,
  StateHeadline,
  headlineText,
  resolveHeadlineState,
} from "./LiveHeader";
import { publishPlayback } from "../utils/playbackProgress";
import type { DemoOverrideState } from "../dev/demoState";

interface LiveInterpreterViewProps {
  direction: TranslationDirection;
  onSelectPair: (pairId: PairId) => void;
  onSwap: () => void;
  onSaveSession: (session: TranslationSession) => void;
  onOpenDirectText: () => void;
  onOpenMicCheck?: () => void;
}

type ConnectionState = "idle" | "connecting" | "live" | "reconnecting" | "error";
type LiveEngineMode = "precision" | "stream";

const MAX_SESSION_SECONDS = 3600; // 1 hour per session

const SILENCE_FLUSH_MS = 1150;
const MAX_TURN_MS = 14000;
const MIN_TURN_SAMPLES = 16000 * 0.45; // >= 450ms of speech
// Status notes that merely repeat the headline are replaced by the instruction line.
const HEADLINE_ECHO = /^(Listening in|Translating into|Speaking)\b/;
const WAVEFORM_BAR_COUNT = 44;
const IDLE_WAVEFORM_LEVELS: readonly number[] = new Array<number>(
  WAVEFORM_BAR_COUNT
).fill(0);

const VOICE_OPTIONS = [
  { value: "Kore", label: "Kore (Clear & natural)" },
  { value: "Puck", label: "Puck (Warm & friendly)" },
  { value: "Zephyr", label: "Zephyr (Calm & steady)" },
  { value: "Charon", label: "Charon (Deep & formal)" },
  { value: "Fenrir", label: "Fenrir (Crisp & bright)" },
  { value: "mirror", label: "Match speaker (Stream)" },
];

const NOISE_OPTIONS: { id: NoiseReductionLevel; label: string }[] = [
  { id: "off", label: "Off" },
  { id: "balanced", label: "Normal" },
  { id: "strong", label: "Strong" },
];

interface SessionTimerBarProps {
  startTimeMs: number | null;
  isActive: boolean;
  maxSeconds: number;
  onLimitReached: () => void;
  demoElapsedSeconds: number | null;
}

const SessionTimerBar = memo(function SessionTimerBar({
  startTimeMs,
  isActive,
  maxSeconds,
  onLimitReached,
  demoElapsedSeconds,
}: SessionTimerBarProps) {
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const onLimitReachedRef = useRef(onLimitReached);

  useEffect(() => {
    onLimitReachedRef.current = onLimitReached;
  }, [onLimitReached]);

  useEffect(() => {
    if (!isActive || startTimeMs === null || demoElapsedSeconds !== null) {
      return;
    }

    const computeElapsed = () =>
      Math.max(0, Math.floor((Date.now() - startTimeMs) / 1000));

    const initial = computeElapsed();
    setElapsedSeconds(Math.min(maxSeconds, initial));

    const intervalId = window.setInterval(() => {
      const next = computeElapsed();
      if (next >= maxSeconds) {
        setElapsedSeconds(maxSeconds);
        window.clearInterval(intervalId);
        onLimitReachedRef.current();
      } else {
        setElapsedSeconds(next);
      }
    }, 1000);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [isActive, startTimeMs, maxSeconds, demoElapsedSeconds]);

  const displaySeconds =
    demoElapsedSeconds !== null ? demoElapsedSeconds : elapsedSeconds;
  const progressPct = Math.min(100, (displaySeconds / maxSeconds) * 100);

  return (
    <div className="flex items-center gap-3 text-sm text-[#524E46]">
      <span className="font-mono font-medium tabular-nums text-[#181613]">
        {formatClock(displaySeconds)}
      </span>
      <div className="h-2 w-24 sm:w-28 overflow-hidden rounded-full bg-[#EFECE4]">
        <div
          className="h-full rounded-full bg-[#0D5C4B] transition-all duration-300"
          style={{ width: `${progressPct}%` }}
        />
      </div>
      <span className="text-xs font-medium text-[#635D54]">60m max</span>
    </div>
  );
});

export function LiveInterpreterView({
  direction,
  onSelectPair,
  onSwap,
  onSaveSession,
  onOpenDirectText,
  onOpenMicCheck,
}: LiveInterpreterViewProps) {
  const [engineMode, setEngineMode] = useState<LiveEngineMode>("precision");
  const [noiseReduction, setNoiseReduction] =
    useState<NoiseReductionLevel>("balanced");
  const [audioInputs, setAudioInputs] = useState<AudioInputOption[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>("");
  const [status, setStatus] = useState<ConnectionState>("idle");
  const [statusNote, setStatusNote] = useState<string>("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [audioNotice, setAudioNotice] = useState<string | null>(null);
  const [isMicPaused, setIsMicPaused] = useState(false);
  const [isOutputMuted, setIsOutputMuted] = useState(false);
  const [speechRate, setSpeechRate] = useState<number>(() =>
    direction.target === "km" ? 1.15 : 1.0
  );
  const [voice, setVoice] = useState("Kore");
  const [glossary, setGlossary] = useState("");
  const [sessionStartMs, setSessionStartMs] = useState<number | null>(null);
  const [isTimerActive, setIsTimerActive] = useState(false);
  const [segments, setSegments] = useState<TranscriptSegment[]>([]);
  const [liveInputDraft, setLiveInputDraft] = useState("");
  const [liveOutputDraft, setLiveOutputDraft] = useState("");
  const [isTranslatingTurn, setIsTranslatingTurn] = useState(false);
  const [hasBufferedSpeech, setHasBufferedSpeech] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [replayingId, setReplayingId] = useState<string | null>(null);
  const [demoOverride, setDemoOverride] = useState<DemoOverrideState | null>(null);

  const isMountedRef = useRef(true);
  const isStartingRef = useRef(false);
  const wsRef = useRef<WebSocket | null>(null);
  const wsPingIntervalRef = useRef<number | null>(null);
  const captureRef = useRef<NoiseReducedCapture | null>(null);
  const outputCtxRef = useRef<AudioContext | null>(null);
  const scheduledSourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const streamSpeakingTailTimerRef = useRef<number | null>(null);
  const nextStartTimeRef = useRef<number>(0);
  const activePlaybackRef = useRef<ActiveAudioPlayback | null>(null);
  const translateAbortRef = useRef<AbortController | null>(null);
  const replayAbortRef = useRef<AbortController | null>(null);
  const rafRef = useRef<number | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const canvasCtxRef = useRef<CanvasRenderingContext2D | null>(null);
  const paintedIdleRef = useRef(false);
  const energyRef = useRef<number>(0);
  const lastWrittenEnergyRef = useRef<number>(0);
  const waveformColorsRef = useRef<string[]>(
    (() => {
      const initial = directionColors(direction);
      return buildBridgeWaveformColors(initial.a, initial.b, WAVEFORM_BAR_COUNT);
    })()
  );
  const canvasMetricsRef = useRef<{ width: number; height: number; dpr: number }>({
    width: 261,
    height: 28,
    dpr: 1,
  });
  const lastWaveformLevelsRef = useRef<readonly number[] | null>(null);
  const waveformLevelsBufferRef = useRef<number[]>(
    new Array<number>(WAVEFORM_BAR_COUNT).fill(0)
  );
  const freqDataBufferRef = useRef<Uint8Array<ArrayBuffer> | null>(null);

  // Refs synced for audio callbacks to avoid stale closures
  const isMicPausedRef = useRef(false);
  const isOutputMutedRef = useRef(false);
  const speechRateRef = useRef<number>(direction.target === "km" ? 1.15 : 1.0);
  const isSpeakingBackRef = useRef(false);
  const replayingIdRef = useRef<string | null>(null);
  // State mirror of isSpeakingBackRef so the headline can react (the ref alone never re-renders).
  const [isSpeakingBack, setIsSpeakingBackState] = useState(false);

  const sessionStartMsRef = useRef<number | null>(null);
  const elapsedRef = useRef(0);
  const inputDraftRef = useRef("");
  const outputDraftRef = useRef("");
  const directionRef = useRef(direction);
  const segmentsRef = useRef<TranscriptSegment[]>([]);
  const voiceRef = useRef(voice);
  const glossaryRef = useRef(glossary);
  const engineModeRef = useRef<LiveEngineMode>(engineMode);
  const sessionIdRef = useRef(0);

  // Precision-mode VAD turn buffers
  const preRollChunksRef = useRef<Float32Array[]>([]);
  const turnChunksRef = useRef<Float32Array[]>([]);
  const isSpeechActiveRef = useRef(false);
  const speechStartedAtRef = useRef<number>(0);
  const lastSpeechAtRef = useRef<number>(0);
  const pendingQueueRef = useRef<Promise<void>>(Promise.resolve());
  const sessionActiveRef = useRef(false);

  const getElapsedSeconds = useCallback(() => {
    if (sessionStartMsRef.current !== null) {
      elapsedRef.current = Math.max(
        0,
        Math.floor((Date.now() - sessionStartMsRef.current) / 1000)
      );
    }
    return elapsedRef.current;
  }, []);

  const refreshAudioInputs = useCallback(() => {
    void listAudioInputDevices().then((devices) => {
      if (isMountedRef.current) {
        setAudioInputs(devices);
      }
    });
  }, []);

  useEffect(() => {
    refreshAudioInputs();
    const mediaDevices = navigator.mediaDevices;
    if (!mediaDevices?.addEventListener) return;
    const handleDeviceChange = () => {
      refreshAudioInputs();
    };
    mediaDevices.addEventListener("devicechange", handleDeviceChange);
    return () => {
      mediaDevices.removeEventListener("devicechange", handleDeviceChange);
    };
  }, [refreshAudioInputs]);

  useEffect(() => {
    segmentsRef.current = segments;
  }, [segments]);

  useEffect(() => {
    isOutputMutedRef.current = isOutputMuted;
  }, [isOutputMuted]);

  useEffect(() => {
    speechRateRef.current = speechRate;
  }, [speechRate]);

  useEffect(() => {
    voiceRef.current = voice;
  }, [voice]);

  useEffect(() => {
    glossaryRef.current = glossary;
  }, [glossary]);

  useEffect(() => {
    engineModeRef.current = engineMode;
  }, [engineMode]);

  useEffect(() => {
    captureRef.current?.setNoiseReduction(noiseReduction);
  }, [noiseReduction]);

  const refreshWaveformPalette = useCallback(() => {
    const palette = directionColors(directionRef.current);
    waveformColorsRef.current = buildBridgeWaveformColors(
      palette.a,
      palette.b,
      WAVEFORM_BAR_COUNT
    );
  }, []);

  const getCanvasContext = useCallback((): CanvasRenderingContext2D | null => {
    const canvas = canvasRef.current;
    if (!canvas) {
      canvasCtxRef.current = null;
      return null;
    }
    if (canvasCtxRef.current && canvasCtxRef.current.canvas === canvas) {
      return canvasCtxRef.current;
    }
    const ctx = canvas.getContext("2d");
    canvasCtxRef.current = ctx;
    return ctx;
  }, []);

  const syncCanvasBackingStore = useCallback((canvas: HTMLCanvasElement) => {
    const rect = canvas.getBoundingClientRect();
    const cssWidth = Math.max(60, Math.round(rect.width) || 261);
    const cssHeight = Math.max(20, Math.round(rect.height) || 28);
    const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
    const backingW = Math.round(cssWidth * dpr);
    const backingH = Math.round(cssHeight * dpr);

    if (canvas.width !== backingW) {
      canvas.width = backingW;
    }
    if (canvas.height !== backingH) {
      canvas.height = backingH;
    }
    canvasMetricsRef.current = { width: cssWidth, height: cssHeight, dpr };
  }, []);

  const drawWaveformBars = useCallback(
    (levels: readonly number[], isIdle = false) => {
      const ctx = getCanvasContext();
      if (!ctx) return;

      const { width, height, dpr } = canvasMetricsRef.current;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const barCount = WAVEFORM_BAR_COUNT;
      const exactWidth = barCount * 3 + (barCount - 1) * 3; // 261px (3px bar + 3px gap)
      let barWidth = 3;
      let gap = 3;
      let startX = 0;

      if (width >= exactWidth) {
        startX = (width - exactWidth) / 2;
      } else {
        const unit = width / (barCount * 2 - 1);
        barWidth = unit;
        gap = unit;
      }

      const radius = barWidth / 2;
      const minH = 4.5;
      const maxH = Math.max(minH, height - 4);
      const colors = waveformColorsRef.current;
      const hasRoundRect = typeof ctx.roundRect === "function";

      lastWaveformLevelsRef.current = isIdle ? null : levels;
      paintedIdleRef.current = isIdle;

      for (let i = 0; i < barCount; i++) {
        const { normalized, alpha } = mapWaveformLevel(levels[i] ?? 0);
        const barH = minH + normalized * (maxH - minH);
        const x = startX + i * (barWidth + gap);
        const y = (height - barH) / 2;

        ctx.fillStyle = colors[i] ?? "#0D5C4B";
        ctx.globalAlpha = alpha;
        if (hasRoundRect) {
          ctx.beginPath();
          ctx.roundRect(x, y, barWidth, barH, radius);
          ctx.fill();
        } else {
          ctx.fillRect(x, y, barWidth, barH);
        }
      }
      ctx.globalAlpha = 1;
    },
    [getCanvasContext]
  );

  const drawIdleWaveform = useCallback(() => {
    drawWaveformBars(IDLE_WAVEFORM_LEVELS, true);
  }, [drawWaveformBars]);

  const drawWaveformRef = useRef<() => void>(() => {});

  const drawWaveform = useCallback(() => {
    const analyser = captureRef.current?.analyser;
    const isLiveListening =
      Boolean(analyser) &&
      sessionActiveRef.current &&
      !isMicPausedRef.current &&
      !isSpeakingBackRef.current;

    if (!isLiveListening) {
      const nextEnergy = smoothVoiceEnergy(energyRef.current, 0);
      energyRef.current = nextEnergy;

      if (Math.abs(nextEnergy - lastWrittenEnergyRef.current) > 0.01) {
        publishVoiceEnergy(nextEnergy);
        lastWrittenEnergyRef.current = nextEnergy;
      }

      if (!paintedIdleRef.current) {
        drawIdleWaveform();
      }

      if (nextEnergy === 0) {
        if (lastWrittenEnergyRef.current !== 0) {
          publishVoiceEnergy(0);
          lastWrittenEnergyRef.current = 0;
        }
        rafRef.current = null;
        return;
      }

      rafRef.current = requestAnimationFrame(drawWaveformRef.current);
      return;
    }

    const binCount = analyser!.frequencyBinCount;
    if (
      !freqDataBufferRef.current ||
      freqDataBufferRef.current.length !== binCount
    ) {
      freqDataBufferRef.current = new Uint8Array(binCount);
    }
    const data = freqDataBufferRef.current;
    analyser!.getByteFrequencyData(data);

    const buf = waveformLevelsBufferRef.current;
    mapSpectrumToWaveformBars(data, WAVEFORM_BAR_COUNT, buf);
    const rawEnergy = computeVoiceBandEnergy(data);

    // Exponential smoothing (attack 0.35, release 0.08) written directly to --energy
    const nextEnergy = smoothVoiceEnergy(energyRef.current, rawEnergy);
    energyRef.current = nextEnergy;

    if (Math.abs(nextEnergy - lastWrittenEnergyRef.current) > 0.01) {
      publishVoiceEnergy(nextEnergy);
      lastWrittenEnergyRef.current = nextEnergy;
    }

    drawWaveformBars(buf, false);
    rafRef.current = requestAnimationFrame(drawWaveformRef.current);
  }, [drawIdleWaveform, drawWaveformBars]);

  drawWaveformRef.current = drawWaveform;

  const ensureWaveformLoop = useCallback(() => {
    if (
      rafRef.current === null &&
      sessionActiveRef.current &&
      captureRef.current?.analyser &&
      !isMicPausedRef.current &&
      !isSpeakingBackRef.current
    ) {
      rafRef.current = requestAnimationFrame(drawWaveformRef.current);
    }
  }, []);

  const setSpeakingBack = useCallback(
    (value: boolean) => {
      isSpeakingBackRef.current = value;
      if (isMountedRef.current) {
        setIsSpeakingBackState(value);
      }
      if (!value) {
        ensureWaveformLoop();
      }
    },
    [ensureWaveformLoop]
  );

  useEffect(() => {
    isMicPausedRef.current = isMicPaused;
    if (!isMicPaused) {
      ensureWaveformLoop();
    }
  }, [isMicPaused, ensureWaveformLoop]);

  useEffect(() => {
    directionRef.current = direction;
    if (direction.source === "km" || direction.target === "km") {
      setEngineMode("precision");
    }
    setSpeechRate(direction.target === "km" ? 1.15 : 1.0);
    refreshWaveformPalette();
    if (!sessionActiveRef.current || paintedIdleRef.current) {
      drawIdleWaveform();
    }
  }, [direction, refreshWaveformPalette, drawIdleWaveform]);

  const clearStreamSpeakingTailTimer = useCallback(() => {
    if (streamSpeakingTailTimerRef.current !== null) {
      window.clearTimeout(streamSpeakingTailTimerRef.current);
      streamSpeakingTailTimerRef.current = null;
    }
  }, []);

  const clearWsPing = useCallback(() => {
    if (wsPingIntervalRef.current !== null) {
      window.clearInterval(wsPingIntervalRef.current);
      wsPingIntervalRef.current = null;
    }
  }, []);

  const stopScheduledAudio = useCallback(() => {
    clearStreamSpeakingTailTimer();
    for (const src of scheduledSourcesRef.current) {
      src.onended = null;
      try {
        src.stop();
      } catch {
        // Ignore already stopped nodes
      }
    }
    scheduledSourcesRef.current = [];
    if (outputCtxRef.current) {
      nextStartTimeRef.current = outputCtxRef.current.currentTime;
    } else {
      nextStartTimeRef.current = 0;
    }
    if (activePlaybackRef.current) {
      activePlaybackRef.current.cancel();
      activePlaybackRef.current = null;
    }
    setSpeakingBack(false);
  }, [clearStreamSpeakingTailTimer, setSpeakingBack]);

  const playPcmChunk = (base64Data: string) => {
    if (isOutputMutedRef.current) return;
    const ctx = outputCtxRef.current;
    if (!ctx || ctx.state === "closed") return;

    if (ctx.state !== "running") {
      void ctx.resume().catch(() => {
        if (isMountedRef.current) {
          setAudioNotice(
            "Audio output was paused by the browser. Tap Sound On to resume voice."
          );
        }
      });
    }

    const pcm16 = base64ToPcm16(base64Data);
    const float32 = pcm16ToFloat32(pcm16);
    if (float32.length === 0) return;
    const audioBuffer = ctx.createBuffer(1, float32.length, 24000);
    audioBuffer.copyToChannel(float32, 0);

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(ctx.destination);

    clearStreamSpeakingTailTimer();
    const wasEmpty = scheduledSourcesRef.current.length === 0;

    const now = ctx.currentTime;
    const startAt = Math.max(now + 0.01, nextStartTimeRef.current);
    source.start(startAt);
    nextStartTimeRef.current = startAt + audioBuffer.duration;
    scheduledSourcesRef.current.push(source);

    if (wasEmpty) {
      setSpeakingBack(true);
    }

    source.onended = () => {
      scheduledSourcesRef.current = scheduledSourcesRef.current.filter(
        (n) => n !== source
      );
      if (scheduledSourcesRef.current.length === 0) {
        clearStreamSpeakingTailTimer();
        streamSpeakingTailTimerRef.current = window.setTimeout(() => {
          streamSpeakingTailTimerRef.current = null;
          if (
            scheduledSourcesRef.current.length === 0 &&
            activePlaybackRef.current === null
          ) {
            setSpeakingBack(false);
          }
        }, 150);
      }
    };
  };

  const playWavReply = (
    base64Wav: string,
    turnSessionId: number,
    segmentId?: string,
    mimeType?: string
  ): Promise<void> => {
    if (
      !isMountedRef.current ||
      isOutputMutedRef.current ||
      turnSessionId !== sessionIdRef.current
    ) {
      return Promise.resolve();
    }

    if (activePlaybackRef.current) {
      activePlaybackRef.current.cancel();
      activePlaybackRef.current = null;
    }

    setSpeakingBack(true);
    const playback = playBase64Audio({
      audioBase64: base64Wav,
      mimeType: mimeType ?? "audio/wav",
      playbackRate: speechRateRef.current,
      tailMs: 220,
      onStart: () => {
        if (isMountedRef.current) {
          setAudioNotice(null);
        }
      },
      onError: (reason) => {
        if (isMountedRef.current) {
          setAudioNotice(reason);
        }
      },
      onProgress: segmentId
        ? (progress) => {
            publishPlayback(segmentId, progress, true);
          }
        : undefined,
    });
    activePlaybackRef.current = playback;

    return playback.finished.finally(() => {
      if (segmentId) {
        publishPlayback(segmentId, 1, false);
      }
      if (activePlaybackRef.current === playback) {
        activePlaybackRef.current = null;
        setSpeakingBack(false);
      }
    });
  };

  const handleReplaySegment = useCallback(
    async (seg: TranscriptSegment) => {
      if (replayingIdRef.current) return;
      unlockSharedAudioPlayback();
      stopScheduledAudio();

      replayAbortRef.current?.abort();
      const controller = new AbortController();
      replayAbortRef.current = controller;

      replayingIdRef.current = seg.id;
      setErrorMsg(null);
      setReplayingId(seg.id);

      try {
        const currentVoice = voiceRef.current;
        const response = await fetch("/api/tts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            text: seg.translatedText,
            targetLang: seg.targetLang,
            voiceName: currentVoice === "mirror" ? "Kore" : currentVoice,
          }),
        });
        const data = (await response.json()) as {
          audioBase64?: string;
          mimeType?: string;
          error?: string;
        };
        if (
          controller.signal.aborted ||
          !isMountedRef.current ||
          isOutputMutedRef.current
        ) {
          return;
        }
        if (!response.ok || !data.audioBase64) {
          throw new Error(data.error ?? "Could not play voice replay.");
        }

        setSpeakingBack(true);
        const playback = playBase64Audio({
          audioBase64: data.audioBase64,
          mimeType: data.mimeType ?? "audio/wav",
          playbackRate: speechRateRef.current,
          tailMs: 220,
          onProgress: (progress) => {
            publishPlayback(seg.id, progress, true);
          },
        });
        activePlaybackRef.current = playback;
        try {
          await playback.finished;
        } finally {
          publishPlayback(seg.id, 1, false);
          if (activePlaybackRef.current === playback) {
            activePlaybackRef.current = null;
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
        setErrorMsg(
          err instanceof Error ? err.message : "Could not replay voice."
        );
      } finally {
        if (replayAbortRef.current === controller) {
          replayAbortRef.current = null;
        }
        if (replayingIdRef.current === seg.id) {
          replayingIdRef.current = null;
          if (isMountedRef.current) {
            setReplayingId(null);
          }
        }
      }
    },
    [setSpeakingBack, stopScheduledAudio]
  );

  const commitDraftSegment = useCallback(() => {
    const srcText = inputDraftRef.current.trim();
    const tgtText = outputDraftRef.current.trim();
    if (!srcText && !tgtText) return;

    const currentDir = directionRef.current;
    const seg: TranscriptSegment = {
      id: `live-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      offsetSeconds: getElapsedSeconds(),
      sourceText: srcText || "(Spoken input)",
      translatedText: tgtText || "(Spoken translation)",
      sourceLang: currentDir.source,
      targetLang: currentDir.target,
    };
    inputDraftRef.current = "";
    outputDraftRef.current = "";
    if (isMountedRef.current) {
      setSegments((prev) => [...prev, seg]);
      setLiveInputDraft("");
      setLiveOutputDraft("");
    }
  }, [getElapsedSeconds]);

  const flushPrecisionTurn = (force = false) => {
    const chunks = turnChunksRef.current;
    if (chunks.length === 0) return;

    const merged = concatFloat32Arrays(chunks);
    turnChunksRef.current = [];
    isSpeechActiveRef.current = false;
    if (isMountedRef.current) {
      setHasBufferedSpeech(false);
    }

    if (!force && merged.length < MIN_TURN_SAMPLES) {
      return;
    }

    const offsetAtTurn = getElapsedSeconds();
    const dir = directionRef.current;
    const wavBase64 = encodeFloat32ToWavBase64(merged, 16000);
    const turnSessionId = sessionIdRef.current;

    pendingQueueRef.current = pendingQueueRef.current.then(async () => {
      if (
        !isMountedRef.current ||
        turnSessionId !== sessionIdRef.current ||
        (!sessionActiveRef.current && !force)
      ) {
        return;
      }

      const controller = new AbortController();
      translateAbortRef.current = controller;

      setIsTranslatingTurn(true);
      setStatusNote(`Translating into ${LANGUAGES[dir.target].name}...`);

      try {
        const recentContext = segmentsRef.current.slice(-3).map((seg) => ({
          sourceText: seg.sourceText,
          translatedText: seg.translatedText,
        }));

        const res = await fetch("/api/translate-audio", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            audioBase64: wavBase64,
            mimeType: "audio/wav",
            sourceLang: dir.source,
            targetLang: dir.target,
            glossary: glossaryRef.current.trim(),
            recentContext,
            // Decouple captions from TTS so Khmer text renders immediately (~1–2s), then speaks right away
            speakOutput: false,
            voiceName: voiceRef.current,
          }),
        });

        const data = (await res.json()) as {
          hasSpeech?: boolean;
          sourceTranscript?: string;
          translatedText?: string;
          phoneticGuide?: string;
          audioBase64?: string | null;
          mimeType?: string;
          ttsError?: string | null;
          error?: string;
        };

        if (
          controller.signal.aborted ||
          !isMountedRef.current ||
          turnSessionId !== sessionIdRef.current
        ) {
          return;
        }

        if (!res.ok) {
          throw new Error(
            data.error ?? `Audio translation failed (${res.status})`
          );
        }

        if (data.hasSpeech && data.translatedText) {
          const segmentId = `prec-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          setSegments((prev) => [
            ...prev,
            {
              id: segmentId,
              offsetSeconds: offsetAtTurn,
              sourceText: data.sourceTranscript || "(Spoken audio)",
              translatedText: data.translatedText || "",
              phoneticGuide: data.phoneticGuide || undefined,
              sourceLang: dir.source,
              targetLang: dir.target,
            },
          ]);

          if (
            !isOutputMutedRef.current &&
            turnSessionId === sessionIdRef.current &&
            sessionActiveRef.current
          ) {
            setStatusNote(
              `Preparing ${LANGUAGES[dir.target].name} voice...`
            );
            try {
              const ttsRes = await fetch("/api/tts", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                signal: controller.signal,
                body: JSON.stringify({
                  text: data.translatedText,
                  targetLang: dir.target,
                  voiceName:
                    voiceRef.current === "mirror" ? "Kore" : voiceRef.current,
                }),
              });
              const ttsData = (await ttsRes.json().catch(() => ({}))) as {
                audioBase64?: string;
                mimeType?: string;
                error?: string;
              };
              if (
                controller.signal.aborted ||
                !isMountedRef.current ||
                turnSessionId !== sessionIdRef.current ||
                !sessionActiveRef.current ||
                isOutputMutedRef.current
              ) {
                return;
              }
              if (ttsRes.ok && ttsData.audioBase64) {
                setAudioNotice(null);
                setStatusNote(
                  `Speaking ${LANGUAGES[dir.target].name} translation...`
                );
                await playWavReply(
                  ttsData.audioBase64,
                  turnSessionId,
                  segmentId,
                  ttsData.mimeType
                );
              } else {
                setAudioNotice(
                  ttsData.error ??
                    "Voice could not be synthesized for this sentence — tap Hear Again to retry."
                );
              }
            } catch (ttsErr) {
              if (
                !controller.signal.aborted &&
                !(ttsErr instanceof DOMException && ttsErr.name === "AbortError") &&
                isMountedRef.current
              ) {
                setAudioNotice(
                  "Voice synthesis timed out — tap Hear Again on any caption to play sound."
                );
              }
            }
          }
        }

        if (
          isMountedRef.current &&
          sessionActiveRef.current &&
          turnSessionId === sessionIdRef.current
        ) {
          setStatusNote(
            `Listening in ${LANGUAGES[dir.source].name} — speak naturally and pause after each sentence.`
          );
        }
      } catch (err) {
        if (
          controller.signal.aborted ||
          !isMountedRef.current ||
          turnSessionId !== sessionIdRef.current ||
          (err instanceof DOMException && err.name === "AbortError")
        ) {
          return;
        }
        setErrorMsg(
          err instanceof Error
            ? err.message
            : "Could not translate spoken phrase."
        );
      } finally {
        if (translateAbortRef.current === controller) {
          translateAbortRef.current = null;
        }
        if (isMountedRef.current && turnSessionId === sessionIdRef.current) {
          setIsTranslatingTurn(false);
        }
      }
    });
  };

  const resetEnergy = useCallback(() => {
    energyRef.current = 0;
    lastWrittenEnergyRef.current = 0;
    publishVoiceEnergy(0);
  }, []);

  const cleanupSession = useCallback(
    (keepIdle = true, isUnmounting = false) => {
      sessionActiveRef.current = false;
      sessionIdRef.current += 1;

      if (sessionStartMsRef.current !== null) {
        getElapsedSeconds();
        sessionStartMsRef.current = null;
      }

      pendingQueueRef.current = Promise.resolve();
      translateAbortRef.current?.abort();
      translateAbortRef.current = null;
      replayAbortRef.current?.abort();
      replayAbortRef.current = null;

      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      resetEnergy();
      stopScheduledAudio();

      if (captureRef.current) {
        captureRef.current.stop();
        captureRef.current = null;
      }

      if (outputCtxRef.current) {
        void outputCtxRef.current.close().catch(() => {});
        outputCtxRef.current = null;
      }

      clearWsPing();
      if (wsRef.current) {
        const oldWs = wsRef.current;
        wsRef.current = null;
        oldWs.onopen = null;
        oldWs.onmessage = null;
        oldWs.onerror = null;
        oldWs.onclose = null;
        try {
          oldWs.close();
        } catch {
          // Ignore close errors
        }
      }

      preRollChunksRef.current = [];
      turnChunksRef.current = [];
      isSpeechActiveRef.current = false;

      if (!isUnmounting && isMountedRef.current) {
        setIsTimerActive(false);
        setHasBufferedSpeech(false);
        setIsTranslatingTurn(false);
        commitDraftSegment();
        setIsMicPaused(false);
        drawIdleWaveform();
        if (keepIdle) {
          setStatus("idle");
          setStatusNote("");
        }
      }
    },
    [
      clearWsPing,
      commitDraftSegment,
      drawIdleWaveform,
      getElapsedSeconds,
      resetEnergy,
      stopScheduledAudio,
    ]
  );

  const handleTimeLimitReached = useCallback(() => {
    cleanupSession(true);
    setStatusNote("Reached 60-minute limit. Save your conversation below.");
  }, [cleanupSession]);

  useEffect(() => {
    isMountedRef.current = true;
    const canvas = canvasRef.current;
    refreshWaveformPalette();
    if (canvas) {
      syncCanvasBackingStore(canvas);
    }
    drawIdleWaveform();

    let observer: ResizeObserver | null = null;
    if (canvas && typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => {
        syncCanvasBackingStore(canvas);
        if (lastWaveformLevelsRef.current) {
          drawWaveformBars(lastWaveformLevelsRef.current, false);
        } else {
          drawIdleWaveform();
        }
      });
      observer.observe(canvas);
    }

    return () => {
      isMountedRef.current = false;
      observer?.disconnect();
      cleanupSession(false, true);
    };
  }, [
    cleanupSession,
    drawIdleWaveform,
    drawWaveformBars,
    refreshWaveformPalette,
    syncCanvasBackingStore,
  ]);

  // Dev-only presentational demo harness (?demo=<mode>); stripped from production builds
  useEffect(() => {
    if (!import.meta.env.DEV) return;

    const params = new URLSearchParams(window.location.search);
    const rawMode = params.get("demo");
    if (!rawMode) {
      setDemoOverride(null);
      return;
    }

    let cancelled = false;
    let stopSimulation: (() => void) | null = null;

    void import("../dev/demoState").then((mod) => {
      if (cancelled) return;
      const mode = mod.parseDemoMode(rawMode);
      if (!mode) {
        setDemoOverride(null);
        return;
      }
      const demoState = mod.buildDemoState(mode, direction);
      setDemoOverride(demoState);
      if (mode === "speaking" && demoState.speakingSegmentId) {
        // Dev only: loop a simulated playback so the karaoke fill can be reviewed.
        stopSimulation = mod.startDemoPlaybackSimulation(demoState.speakingSegmentId);
        publishVoiceEnergy(0);
        drawIdleWaveform();
      } else if (mode === "live") {
        stopSimulation = mod.startDemoEnergySimulation((levels) => {
          drawWaveformBars(levels);
        });
      } else {
        publishVoiceEnergy(0);
        drawIdleWaveform();
      }
    });

    return () => {
      cancelled = true;
      stopSimulation?.();
      publishVoiceEnergy(0);
      drawIdleWaveform();
    };
  }, [direction, drawIdleWaveform, drawWaveformBars]);

  const handleStartLive = async () => {
    if (isStartingRef.current) return;
    isStartingRef.current = true;

    unlockSharedAudioPlayback();
    cleanupSession(false);
    const activeSessionId = sessionIdRef.current;
    const activeMode = engineModeRef.current;

    let captureCtx: AudioContext | undefined;
    let streamOutputCtx: AudioContext | null = null;

    setErrorMsg(null);
    setAudioNotice(null);
    setSavedNotice(null);
    setStatus("connecting");
    setStatusNote("Turning on microphone...");

    try {
      sessionActiveRef.current = true;
      preRollChunksRef.current = [];
      turnChunksRef.current = [];
      isSpeechActiveRef.current = false;

      if (typeof AudioContext !== "undefined") {
        captureCtx = new AudioContext();
        void captureCtx.resume().catch(() => {});
        if (activeMode === "stream") {
          streamOutputCtx = new AudioContext({ sampleRate: 24000 });
          streamOutputCtx.onstatechange = () => {
            if (
              streamOutputCtx &&
              streamOutputCtx.state === "suspended" &&
              sessionActiveRef.current &&
              !isOutputMutedRef.current
            ) {
              void streamOutputCtx.resume().catch(() => {});
            }
          };
          void streamOutputCtx.resume().catch(() => {});
          outputCtxRef.current = streamOutputCtx;
        }
      }

      const capture = await startNoiseReducedCapture({
        deviceId: selectedDeviceId || undefined,
        noiseReduction,
        context: captureCtx,
        onFallbackToDefault: () => {
          if (isMountedRef.current) {
            setSelectedDeviceId("");
          }
        },
        onAudioFrame: (frame) => {
          if (
            !sessionActiveRef.current ||
            isMicPausedRef.current ||
            isSpeakingBackRef.current ||
            activeSessionId !== sessionIdRef.current
          ) {
            return;
          }

          if (engineModeRef.current === "precision") {
            const now = Date.now();
            if (!isSpeechActiveRef.current) {
              preRollChunksRef.current.push(frame.processed);
              if (preRollChunksRef.current.length > 3) {
                preRollChunksRef.current.shift();
              }
              if (frame.gateOpen) {
                isSpeechActiveRef.current = true;
                speechStartedAtRef.current = now;
                lastSpeechAtRef.current = now;
                turnChunksRef.current = [...preRollChunksRef.current];
                preRollChunksRef.current = [];
                setHasBufferedSpeech(true);
                setStatusNote(
                  `Hearing ${LANGUAGES[directionRef.current.source].name}...`
                );
              }
            } else {
              turnChunksRef.current.push(frame.processed);
              if (frame.gateOpen) {
                lastSpeechAtRef.current = now;
              }
              const silenceDuration = now - lastSpeechAtRef.current;
              const totalDuration = now - speechStartedAtRef.current;
              if (
                silenceDuration >= SILENCE_FLUSH_MS ||
                totalDuration >= MAX_TURN_MS
              ) {
                flushPrecisionTurn(false);
              }
            }
          } else {
            const socket = wsRef.current;
            if (!socket || socket.readyState !== WebSocket.OPEN) return;
            const pcm16 = float32ToPcm16(frame.processed);
            const base64 = pcm16ToBase64(pcm16);
            socket.send(JSON.stringify({ audio: base64 }));
          }
        },
      });

      if (
        !isMountedRef.current ||
        activeSessionId !== sessionIdRef.current ||
        !sessionActiveRef.current
      ) {
        capture.stop();
        if (captureCtx && captureCtx.state !== "closed") {
          void captureCtx.close().catch(() => {});
        }
        if (streamOutputCtx) {
          void streamOutputCtx.close().catch(() => {});
          if (outputCtxRef.current === streamOutputCtx) {
            outputCtxRef.current = null;
          }
        }
        return;
      }

      captureRef.current = capture;
      refreshAudioInputs();

      if (activeMode === "precision") {
        setStatus("live");
        setStatusNote(
          `Listening in ${LANGUAGES[directionRef.current.source].name} — speak naturally and pause after each sentence.`
        );
      } else {
        if (!streamOutputCtx) {
          streamOutputCtx = new AudioContext({ sampleRate: 24000 });
          outputCtxRef.current = streamOutputCtx;
        }
        if (streamOutputCtx.state === "suspended") {
          await streamOutputCtx.resume();
          if (
            !isMountedRef.current ||
            activeSessionId !== sessionIdRef.current ||
            !sessionActiveRef.current
          ) {
            capture.stop();
            if (captureRef.current === capture) {
              captureRef.current = null;
            }
            void streamOutputCtx.close().catch(() => {});
            if (outputCtxRef.current === streamOutputCtx) {
              outputCtxRef.current = null;
            }
            return;
          }
        }
        nextStartTimeRef.current = streamOutputCtx.currentTime;

        const currentDir = directionRef.current;
        const wsProtocol = window.location.protocol === "https:" ? "wss:" : "ws:";
        const params = new URLSearchParams({
          sourceLang: currentDir.source,
          targetLang: currentDir.target,
          voice: voiceRef.current,
          glossary: glossaryRef.current.trim(),
        });
        const ws = new WebSocket(
          `${wsProtocol}//${window.location.host}/api/live-translate?${params.toString()}`
        );
        wsRef.current = ws;

        ws.onopen = () => {
          if (wsRef.current !== ws || !isMountedRef.current) return;
          clearWsPing();
          wsPingIntervalRef.current = window.setInterval(() => {
            if (wsRef.current === ws && ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: "ping" }));
            }
          }, 20000);
        };

        ws.onmessage = (event) => {
          if (wsRef.current !== ws || !isMountedRef.current) return;
          try {
            const msg = JSON.parse(event.data as string) as {
              type?: string;
              text?: string;
              data?: string;
              message?: string;
              reason?: string;
            };

            if (msg.type === "ready") {
              setStatus("live");
              setStatusNote(
                `Live stream active: ${LANGUAGES[directionRef.current.source].name} → ${LANGUAGES[directionRef.current.target].name}`
              );
            } else if (msg.type === "reconnecting") {
              setStatus("reconnecting");
              setStatusNote(
                msg.reason ?? "Refreshing live audio connection..."
              );
            } else if (msg.type === "inputTranscript" && msg.text) {
              inputDraftRef.current = `${inputDraftRef.current}${msg.text}`;
              setLiveInputDraft(inputDraftRef.current);
            } else if (msg.type === "outputTranscript" && msg.text) {
              outputDraftRef.current = `${outputDraftRef.current}${msg.text}`;
              setLiveOutputDraft(outputDraftRef.current);
            } else if (msg.type === "audio" && msg.data) {
              playPcmChunk(msg.data);
            } else if (msg.type === "turnComplete") {
              commitDraftSegment();
            } else if (msg.type === "interrupted") {
              stopScheduledAudio();
              commitDraftSegment();
            } else if (msg.type === "error") {
              setErrorMsg(
                msg.message ?? "Live translation session encountered an error."
              );
              cleanupSession(false);
              setStatus("error");
            }
          } catch {
            // Ignore unparseable messages
          }
        };

        ws.onerror = () => {
          if (wsRef.current !== ws || !isMountedRef.current) return;
          setErrorMsg(
            "Unable to maintain live WebSocket connection with the translation server."
          );
          cleanupSession(false);
          setStatus("error");
        };

        ws.onclose = () => {
          if (wsRef.current !== ws || !isMountedRef.current) return;
          clearWsPing();
          if (sessionActiveRef.current && engineModeRef.current === "stream") {
            cleanupSession(false);
            setStatus((prev) => (prev === "error" ? "error" : "idle"));
          }
        };
      }

      const startedAt = Date.now();
      sessionStartMsRef.current = startedAt;
      elapsedRef.current = 0;
      setSessionStartMs(startedAt);
      setIsTimerActive(true);

      refreshWaveformPalette();
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      drawWaveform();
    } catch (err) {
      if (captureCtx && captureCtx.state !== "closed") {
        void captureCtx.close().catch(() => {});
      }
      if (streamOutputCtx && streamOutputCtx.state !== "closed") {
        void streamOutputCtx.close().catch(() => {});
        if (outputCtxRef.current === streamOutputCtx) {
          outputCtxRef.current = null;
        }
      }
      if (isMountedRef.current && activeSessionId === sessionIdRef.current) {
        cleanupSession(false);
        setStatus("error");
        setErrorMsg(
          err instanceof Error
            ? err.message
            : "Could not start microphone capture for live translation."
        );
      }
    } finally {
      isStartingRef.current = false;
    }
  };

  const handleStopLive = () => {
    cleanupSession(true);
  };

  const handleToggleMute = () => {
    const next = !isOutputMutedRef.current;
    isOutputMutedRef.current = next;
    setIsOutputMuted(next);
    if (next) {
      replayAbortRef.current?.abort();
      stopScheduledAudio();
    } else {
      setAudioNotice(null);
      unlockSharedAudioPlayback();
      if (outputCtxRef.current && outputCtxRef.current.state !== "running") {
        void outputCtxRef.current.resume().catch(() => {});
      }
    }
  };

  const handleSaveTranscript = () => {
    if (segments.length === 0) return;
    const now = new Date();
    const session: TranslationSession = {
      id: `session-${Date.now()}`,
      title: `${LANGUAGES[direction.source].name} → ${LANGUAGES[direction.target].name} (${now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })})`,
      mode: "live",
      pairId: direction.pairId,
      sourceLang: direction.source,
      targetLang: direction.target,
      createdAt: now.toISOString(),
      durationSeconds: Math.max(getElapsedSeconds(), segments.length * 15),
      segments,
    };
    onSaveSession(session);
    setSavedNotice("Saved to Saved Notes");
  };

  const isDemoActive = import.meta.env.DEV && demoOverride !== null;
  const viewStatus = isDemoActive ? demoOverride.status : status;
  const viewStatusNote = isDemoActive ? demoOverride.statusNote : statusNote;
  const viewIsMicPaused = isDemoActive ? demoOverride.isMicPaused : isMicPaused;
  const viewIsTranslatingTurn = isDemoActive
    ? demoOverride.isTranslatingTurn
    : isTranslatingTurn;
  const viewHasBufferedSpeech = isDemoActive
    ? demoOverride.hasBufferedSpeech
    : hasBufferedSpeech;
  const viewDemoElapsedSeconds = isDemoActive ? demoOverride.elapsedSeconds : null;
  const viewSegments = isDemoActive ? demoOverride.segments : segments;
  const viewLiveInputDraft = isDemoActive
    ? demoOverride.liveInputDraft
    : liveInputDraft;
  const viewLiveOutputDraft = isDemoActive
    ? demoOverride.liveOutputDraft
    : liveOutputDraft;
  const viewReplayingId =
    isDemoActive && demoOverride.speakingSegmentId
      ? demoOverride.speakingSegmentId
      : replayingId;

  const viewIsSpeakingBack = isDemoActive
    ? demoOverride.speakingSegmentId !== null
    : isSpeakingBack;
  const headlineState = resolveHeadlineState({
    status: viewStatus,
    isMicPaused: viewIsMicPaused,
    isTranslating: viewIsTranslatingTurn,
    isSpeakingBack: viewIsSpeakingBack,
  });
  const sourceInk = LANGUAGE_THEME[direction.source].ink;

  const isRunning =
    viewStatus === "live" ||
    viewStatus === "connecting" ||
    viewStatus === "reconnecting";
  const sourceMeta = LANGUAGES[direction.source];
  const targetMeta = LANGUAGES[direction.target];

  return (
    <div className="space-y-6">
      <LanguagePairBar
        direction={direction}
        onSelectPair={onSelectPair}
        onSwap={onSwap}
        disabled={isRunning && !isDemoActive}
      />

      {/* Hero Voice Stage */}
      <section
        aria-label="Voice interpreter controls"
        className="surface-card relative isolate rounded-[28px] p-6 sm:p-8"
      >
        <GhostGreeting target={direction.target} />
        <div className="flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0 max-w-2xl space-y-2.5">
            <div className="flex flex-wrap items-center gap-3">
              {viewStatus === "live" && (
                <span
                  className="inline-flex items-center gap-2 rounded-full px-3.5 py-1 text-sm font-semibold"
                  style={{
                    color: sourceInk,
                    backgroundColor:
                      "color-mix(in oklch, var(--lang-a) 16%, white)",
                  }}
                >
                  <span
                    aria-hidden="true"
                    className="inline-flex h-2.5 w-2.5 rounded-full"
                    style={{ backgroundColor: sourceInk }}
                  />
                  {viewIsMicPaused ? "Microphone Paused" : "Listening Live"}
                </span>
              )}
              {viewStatus === "connecting" && (
                <span className="inline-flex items-center gap-2 rounded-full bg-[#FAF8F4] px-3.5 py-1 text-sm font-semibold text-[#524E46]">
                  <Loader2 className="h-4 w-4 animate-spin text-[#0D5C4B]" aria-hidden="true" />
                  Starting microphone...
                </span>
              )}
              {viewStatus === "reconnecting" && (
                <span className="inline-flex items-center gap-2 rounded-full bg-amber-50 px-3.5 py-1 text-sm font-semibold text-[#B45309]">
                  <RefreshCw className="h-4 w-4 animate-spin" aria-hidden="true" />
                  Reconnecting...
                </span>
              )}
            </div>

            <div className="flex items-center gap-4">
              {viewStatus === "live" && <LiveOrb paused={viewIsMicPaused} />}
              <StateHeadline text={headlineText(headlineState, direction)} />
            </div>

            <p className="text-base leading-relaxed text-[#181613]/65">
              {viewStatusNote && !HEADLINE_ECHO.test(viewStatusNote)
                ? viewStatusNote
                : isRunning
                  ? "Speak naturally and pause after each sentence."
                  : `Speak naturally in ${sourceMeta.name} and pause after each sentence. We show large captions and speak the ${targetMeta.name} translation aloud.`}
            </p>
          </div>

          {/* Primary Elder-Friendly Touch Controls */}
          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center lg:shrink-0">
            {!isRunning ? (
              <m.button
                type="button"
                whileTap={{ scale: 0.97 }}
                onClick={handleStartLive}
                className="inline-flex min-h-[64px] items-center justify-center gap-3 rounded-full bg-[#0D5C4B] pl-4 pr-8 py-3 text-lg font-semibold text-white shadow-soft whitespace-nowrap transition-colors hover:bg-[#094538] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D5C4B]"
              >
                <span
                  aria-hidden="true"
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white/18"
                >
                  <SpeakWavesSymbol className="h-5 w-5" />
                </span>
                <span>Start Speaking</span>
              </m.button>
            ) : (
              <>
                {engineMode === "precision" && (
                  <m.button
                    type="button"
                    whileTap={{ scale: 0.97 }}
                    disabled={!viewHasBufferedSpeech || viewIsTranslatingTurn}
                    onClick={() => flushPrecisionTurn(true)}
                    className="inline-flex min-h-[56px] items-center justify-center gap-2.5 rounded-full bg-[#0D5C4B] px-6 py-3.5 text-base font-semibold text-white shadow-soft whitespace-nowrap transition-colors hover:bg-[#094538] disabled:opacity-45"
                  >
                    {viewIsTranslatingTurn ? (
                      <>
                        <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
                        <span>Translating...</span>
                      </>
                    ) : (
                      <>
                        <Send className="h-5 w-5" aria-hidden="true" />
                        <span>Translate Now</span>
                      </>
                    )}
                  </m.button>
                )}

                <m.button
                  type="button"
                  whileTap={{ scale: 0.97 }}
                  onClick={() => setIsMicPaused((p) => !p)}
                  className="inline-flex min-h-[56px] items-center justify-center gap-2.5 rounded-full border border-[#181613]/12 bg-white px-5 py-3.5 text-base font-semibold text-[#181613] whitespace-nowrap transition-colors hover:bg-[#F6F3EC]"
                >
                  {viewIsMicPaused ? (
                    <>
                      <Mic className="h-5 w-5 text-[#0D5C4B]" aria-hidden="true" />
                      <span>Resume Mic</span>
                    </>
                  ) : (
                    <>
                      <MicOff className="h-5 w-5 text-[#B45309]" aria-hidden="true" />
                      <span>Pause Mic</span>
                    </>
                  )}
                </m.button>

                <m.button
                  type="button"
                  whileTap={{ scale: 0.97 }}
                  onClick={handleStopLive}
                  className="inline-flex min-h-[56px] items-center justify-center gap-2.5 rounded-full bg-[#C92A2A] px-6 py-3.5 text-base font-semibold text-white shadow-soft whitespace-nowrap transition-colors hover:bg-[#A61E1E]"
                >
                  <Square className="h-5 w-5 fill-current" aria-hidden="true" />
                  <span>Stop</span>
                </m.button>
              </>
            )}

            <button
              type="button"
              onClick={handleToggleMute}
              aria-label={
                isOutputMuted
                  ? "Sound Muted — turn voice sound on"
                  : "Sound On — mute voice sound"
              }
              className={`inline-flex min-h-[56px] items-center justify-center gap-2 rounded-full border px-5 py-3.5 text-base font-semibold whitespace-nowrap transition-colors ${
                isOutputMuted
                  ? "border-[#181613]/12 bg-[#FAF8F4] text-[#635D54]"
                  : "border-[#181613]/12 bg-white text-[#181613] hover:bg-[#F6F3EC]"
              }`}
            >
              {isOutputMuted ? (
                <>
                  <VolumeX className="h-5 w-5" aria-hidden="true" />
                  <span>Sound Muted</span>
                </>
              ) : (
                <>
                  <Volume2 className="h-5 w-5 text-[#0D5C4B]" aria-hidden="true" />
                  <span>Sound On</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                const speeds = [0.9, 1.0, 1.15, 1.25];
                const idx = speeds.findIndex((s) => Math.abs(s - speechRate) < 0.03);
                const next = speeds[(idx + 1) % speeds.length];
                setSpeechRate(next);
              }}
              aria-label={`Voice speed ${speechRate}x — tap to change`}
              title="Tap to change voice playback speed"
              className="inline-flex min-h-[56px] items-center justify-center gap-2 rounded-full border border-[#181613]/12 bg-white px-4 py-3.5 text-sm font-semibold text-[#181613] whitespace-nowrap transition-colors hover:bg-[#F6F3EC]"
            >
              <VoiceSpeedSymbol className="h-5 w-5 text-[#0D5C4B]" />
              <span className="font-mono tabular-nums">{speechRate}×</span>
            </button>
          </div>
        </div>

        {/* Calm Audio Meter & Settings Toggle */}
        <div className="mt-6 flex flex-col gap-4 border-t border-[#181613]/[0.07] pt-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-1 flex-wrap items-center gap-4">
            <div className="flex max-w-full items-center gap-3 rounded-2xl bg-[#FAF8F4] px-4 py-2.5 border border-[#181613]/[0.06]">
              <Mic
                className={`h-4 w-4 shrink-0 ${
                  isRunning && !viewIsMicPaused ? "text-[#0D5C4B]" : "text-[#635D54]"
                }`}
                aria-hidden="true"
              />
              <span className="shrink-0 text-xs font-semibold text-[#635D54]">
                {isRunning
                  ? viewIsMicPaused
                    ? "Paused"
                    : "Mic level"
                  : "Ready"}
              </span>
              <canvas
                ref={canvasRef}
                width={261}
                height={28}
                data-testid="live-waveform"
                aria-label="Microphone sound level"
                className="h-7 w-[100px] min-[380px]:w-[176px] sm:w-[261px]"
              />
            </div>

            <SessionTimerBar
              startTimeMs={sessionStartMs}
              isActive={isTimerActive}
              maxSeconds={MAX_SESSION_SECONDS}
              onLimitReached={handleTimeLimitReached}
              demoElapsedSeconds={viewDemoElapsedSeconds}
            />
          </div>

          <button
            type="button"
            aria-expanded={showSettings}
            onClick={() => setShowSettings((s) => !s)}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-full border border-[#181613]/10 bg-[#FAF8F4] px-4 py-2 text-sm font-semibold text-[#3A3731] whitespace-nowrap shrink-0 transition-colors hover:bg-[#EFECE4]"
          >
            <SlidersHorizontal className="h-4 w-4 text-[#0D5C4B]" aria-hidden="true" />
            <span>Voice &amp; Mic Settings</span>
            <ChevronDown
              className={`h-4 w-4 transition-transform ${showSettings ? "rotate-180" : ""}`}
              aria-hidden="true"
            />
          </button>
        </div>

        {/* Collapsible Technical Options (Hidden by default so elders stay focused) */}
        <AnimatePresence initial={false}>
          {showSettings && (
            <m.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.2 }}
              className="overflow-hidden"
            >
              <div className="mt-5 grid grid-cols-1 gap-4 rounded-2xl bg-[#FAF8F4] p-5 border border-[#181613]/[0.06] md:grid-cols-2 xl:grid-cols-3">
                <div>
                  <span className="block text-sm font-semibold text-[#181613]">
                    Translation Style
                  </span>
                  <div
                    role="group"
                    aria-label="Live speech engine"
                    className="mt-2 flex items-center gap-1 rounded-xl bg-white p-1 border border-[#181613]/[0.07]"
                  >
                    <button
                      type="button"
                      disabled={isRunning}
                      aria-pressed={engineMode === "precision"}
                      onClick={() => setEngineMode("precision")}
                      className={`flex-1 min-h-[40px] rounded-lg px-2.5 py-1.5 text-sm font-semibold leading-tight transition-colors disabled:opacity-60 ${
                        engineMode === "precision"
                          ? "bg-[#0D5C4B] text-white"
                          : "text-[#524E46] hover:text-[#181613]"
                      }`}
                    >
                      Sentence Accuracy
                    </button>
                    <button
                      type="button"
                      disabled={isRunning}
                      aria-pressed={engineMode === "stream"}
                      onClick={() => setEngineMode("stream")}
                      className={`flex-1 min-h-[40px] rounded-lg px-2.5 py-1.5 text-sm font-semibold leading-tight transition-colors disabled:opacity-60 ${
                        engineMode === "stream"
                          ? "bg-[#0D5C4B] text-white"
                          : "text-[#524E46] hover:text-[#181613]"
                      }`}
                    >
                      Instant Stream
                    </button>
                  </div>
                </div>

                <div>
                  <span className="block text-sm font-semibold text-[#181613]">
                    Room Noise Filter
                  </span>
                  <div
                    role="group"
                    aria-label="Noise reduction level"
                    className="mt-2 flex items-center gap-1 rounded-xl bg-white p-1 border border-[#181613]/[0.07]"
                  >
                    {NOISE_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        aria-pressed={noiseReduction === opt.id}
                        onClick={() => setNoiseReduction(opt.id)}
                        className={`flex-1 min-h-[40px] rounded-lg px-3 py-1.5 text-sm font-semibold transition-colors ${
                          noiseReduction === opt.id
                            ? "bg-[#0D5C4B] text-white"
                            : "text-[#524E46] hover:text-[#181613]"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="live-voice-select"
                    className="block text-sm font-semibold text-[#181613]"
                  >
                    Voice Tone
                  </label>
                  <div className="relative mt-2">
                    <select
                      id="live-voice-select"
                      disabled={isRunning}
                      value={voice}
                      onChange={(e) => setVoice(e.target.value)}
                      className="min-h-[46px] w-full appearance-none rounded-xl border border-[#181613]/12 bg-white py-2 pl-3.5 pr-10 text-sm font-medium text-[#181613] focus:border-[#0D5C4B] focus:outline-none disabled:opacity-60"
                    >
                      {VOICE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    <ChevronDown
                      className="pointer-events-none absolute top-1/2 right-3.5 h-4 w-4 -translate-y-1/2 text-[#524E46]"
                      aria-hidden="true"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="live-mic-select"
                    className="block text-sm font-semibold text-[#181613]"
                  >
                    Microphone Device
                  </label>
                  <div className="relative mt-2">
                    <select
                      id="live-mic-select"
                      disabled={isRunning}
                      value={selectedDeviceId}
                      onChange={(e) => setSelectedDeviceId(e.target.value)}
                      className="min-h-[46px] w-full appearance-none rounded-xl border border-[#181613]/12 bg-white py-2 pl-3.5 pr-10 text-sm font-medium text-[#181613] focus:border-[#0D5C4B] focus:outline-none disabled:opacity-60"
                    >
                      <option value="">Default Microphone</option>
                      {audioInputs.map((d) => (
                        <option key={d.deviceId} value={d.deviceId}>
                          {d.label}
                        </option>
                      ))}
                    </select>
                    <ChevronDown
                      className="pointer-events-none absolute top-1/2 right-3.5 h-4 w-4 -translate-y-1/2 text-[#524E46]"
                      aria-hidden="true"
                    />
                  </div>
                </div>

                <div className="md:col-span-2">
                  <label
                    htmlFor="live-glossary-input"
                    className="block text-sm font-semibold text-[#181613]"
                  >
                    Special Names or Words (Optional)
                  </label>
                  <input
                    id="live-glossary-input"
                    type="text"
                    disabled={isRunning}
                    value={glossary}
                    onChange={(e) => setGlossary(e.target.value)}
                    placeholder="e.g., Phnom Penh, Bavet, Dr. Sok"
                    className="mt-2 min-h-[46px] w-full rounded-xl border border-[#181613]/12 bg-white px-3.5 py-2 text-base text-[#181613] placeholder:text-[#6E685E] focus:border-[#0D5C4B] focus:outline-none disabled:opacity-60"
                  />
                  <p className="mt-1 text-xs text-[#635D54]">
                    Add names of people, clinics, or places to improve accuracy.
                  </p>
                </div>

                <div className="md:col-span-2 xl:col-span-3 flex flex-wrap items-center justify-between gap-3 border-t border-[#181613]/[0.07] pt-3">
                  <p className="text-xs text-[#635D54]">
                    Microphone or speaker not working on this device?
                  </p>
                  <a
                    href="?miccheck=1"
                    data-testid="open-mic-check-link"
                    onClick={(e) => {
                      if (
                        onOpenMicCheck &&
                        !e.metaKey &&
                        !e.ctrlKey &&
                        !e.shiftKey &&
                        !e.altKey
                      ) {
                        e.preventDefault();
                        onOpenMicCheck();
                      }
                    }}
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-[#0D5C4B]/25 bg-white px-4 py-2 text-sm font-semibold text-[#0D5C4B] transition-colors hover:bg-[#0D5C4B]/6 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D5C4B]"
                  >
                    <Activity className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>Open Mic Check</span>
                  </a>
                </div>
              </div>
            </m.div>
          )}
        </AnimatePresence>

        {audioNotice && !errorMsg && (
          <div
            role="status"
            className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50/90 px-5 py-3.5 text-sm text-amber-950"
          >
            <div className="flex items-start gap-2.5 min-w-0 flex-1">
              <Volume2
                className="mt-0.5 h-4 w-4 shrink-0 text-[#B45309]"
                aria-hidden="true"
              />
              <span>{audioNotice}</span>
            </div>
            <button
              type="button"
              onClick={() => {
                setAudioNotice(null);
                unlockSharedAudioPlayback();
                if (
                  outputCtxRef.current &&
                  outputCtxRef.current.state !== "running"
                ) {
                  void outputCtxRef.current.resume().catch(() => {});
                }
              }}
              className="rounded-xl bg-[#0D5C4B] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#094538] shrink-0"
            >
              Enable Sound
            </button>
          </div>
        )}

        {errorMsg && (
          <div
            role="alert"
            className="mt-5 flex items-start gap-3 rounded-2xl border border-red-200 bg-red-50/90 px-5 py-4 text-base text-red-900"
          >
            <AlertCircle
              className="mt-0.5 h-5 w-5 shrink-0 text-[#C92A2A]"
              aria-hidden="true"
            />
            <div className="flex-1 min-w-0">
              <p className="font-semibold">Attention needed</p>
              <p className="mt-0.5 break-words text-sm text-red-800">{errorMsg}</p>
            </div>
          </div>
        )}
      </section>

      {/* Large-Print Conversation Feed */}
      <section
        aria-label="Live conversation transcript"
        className="surface-card rounded-[28px] overflow-hidden"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#181613]/[0.07] px-6 py-4">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-lg font-bold text-[#181613]">
              Conversation Captions
            </h2>
            <span className="rounded-full bg-[#F6F3EC] px-3 py-0.5 font-mono text-sm font-medium tabular-nums text-[#524E46]">
              {viewSegments.length}
            </span>
            {savedNotice && (
              <span className="text-sm font-semibold text-[#0D5C4B]">
                · {savedNotice}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              disabled={viewSegments.length === 0}
              onClick={handleSaveTranscript}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-[#181613]/12 bg-white px-4 py-2 text-sm font-semibold text-[#181613] whitespace-nowrap transition-colors hover:bg-[#F6F3EC] disabled:opacity-40"
            >
              <Save className="h-4 w-4 text-[#0D5C4B]" aria-hidden="true" />
              <span>Save Note</span>
            </button>
            <button
              type="button"
              disabled={
                viewSegments.length === 0 && !viewLiveInputDraft && !viewLiveOutputDraft
              }
              onClick={() => {
                inputDraftRef.current = "";
                outputDraftRef.current = "";
                setSegments([]);
                setLiveInputDraft("");
                setLiveOutputDraft("");
                setSavedNotice(null);
              }}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-[#181613]/12 bg-white px-4 py-2 text-sm font-semibold text-[#524E46] whitespace-nowrap transition-colors hover:bg-[#F6F3EC] disabled:opacity-40"
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              <span>Clear</span>
            </button>
          </div>
        </div>

        <CaptionList
          segments={viewSegments}
          liveInputDraft={viewLiveInputDraft}
          liveOutputDraft={viewLiveOutputDraft}
          isTranslating={viewIsTranslatingTurn}
          isRunning={isRunning}
          isMicPaused={viewIsMicPaused}
          direction={direction}
          replayingId={viewReplayingId}
          onReplay={handleReplaySegment}
          onOpenDirectText={onOpenDirectText}
        />
      </section>
    </div>
  );
}
