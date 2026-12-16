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
  Headphones,
  Subtitles,
} from "lucide-react";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import {
  type LangCode,
  type TranslationDirection,
} from "../utils/languagePairs";
import {
  formatClock,
  type TranscriptSegment,
  type TranslationSession,
} from "../utils/transcriptExport";
import {
  base64ToPcm16,
  encodeFloat32ToWavBase64,
  float32ToPcm16,
  pcm16ToBase64,
  pcm16ToFloat32,
  type NoiseReductionLevel,
} from "../utils/audioPcm";
import {
  createTapAudioContext,
  listAudioInputDevices,
  startNoiseReducedCapture,
  type AudioInputOption,
  type NoiseReducedCapture,
} from "../utils/audioCapture";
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
import { useI18n } from "../i18n/context";
import type { MessageKey } from "../i18n";

interface LiveInterpreterViewProps {
  direction: TranslationDirection;
  onSelectSource: (lang: LangCode) => void;
  onSelectTarget: (lang: LangCode) => void;
  onSwap: () => void;
  onSaveSession: (session: TranslationSession) => void;
  onOpenDirectText: () => void;
  onOpenMicCheck?: () => void;
}

type ConnectionState = "idle" | "connecting" | "live" | "reconnecting" | "error";
type LiveEngineMode = "precision" | "stream";
export type VoiceOutputMode = "speaker" | "earphones" | "captions";

const MAX_SESSION_SECONDS = 3600; // 1 hour per session
type LiveStatusNoteState =
  | null
  | { kind: "starting_mic" }
  | { kind: "preparing_voice"; lang: LangCode }
  | { kind: "limit_reached" }
  | { kind: "reconnecting" }
  | { kind: "finishing_last" };
const WAVEFORM_BAR_COUNT = 44;
const IDLE_WAVEFORM_LEVELS: readonly number[] = new Array<number>(
  WAVEFORM_BAR_COUNT
).fill(0);

const VOICE_OPTIONS: { value: string; labelKey: MessageKey }[] = [
  { value: "Kore", labelKey: "live.settings.voice.kore" },
  { value: "Puck", labelKey: "live.settings.voice.puck" },
  { value: "Zephyr", labelKey: "live.settings.voice.zephyr" },
  { value: "Charon", labelKey: "live.settings.voice.charon" },
  { value: "Fenrir", labelKey: "live.settings.voice.fenrir" },
  { value: "mirror", labelKey: "live.settings.voice.mirror" },
];

const NOISE_OPTIONS: { id: NoiseReductionLevel; labelKey: MessageKey }[] = [
  { id: "off", labelKey: "live.settings.noiseOff" },
  { id: "balanced", labelKey: "live.settings.noiseNormal" },
  { id: "strong", labelKey: "live.settings.noiseStrong" },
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
      <span className="font-mono text-xs font-medium tabular-nums text-[#635D54]">
        {formatClock(maxSeconds)}
      </span>
    </div>
  );
});

export function LiveInterpreterView({
  direction,
  onSelectSource,
  onSelectTarget,
  onSwap,
  onSaveSession,
  onOpenDirectText,
  onOpenMicCheck,
}: LiveInterpreterViewProps) {
  const { uiLang, localeTag, t, tLang, tServerError, tCaptureHealth, tMicError } =
    useI18n();
  const [engineMode, setEngineMode] = useState<LiveEngineMode>("precision");
  const [noiseReduction, setNoiseReduction] =
    useState<NoiseReductionLevel>("balanced");
  const [audioInputs, setAudioInputs] = useState<AudioInputOption[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>("");
  const [status, setStatus] = useState<ConnectionState>("idle");
  const [statusNoteState, setStatusNoteState] =
    useState<LiveStatusNoteState>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [captureHealthError, setCaptureHealthError] = useState<string | null>(null);
  const [noSpeechNotice, setNoSpeechNotice] = useState<string | null>(null);
  const [quietMicWarning, setQuietMicWarning] = useState(false);
  const [audioNotice, setAudioNotice] = useState<string | null>(null);
  const [isMicPaused, setIsMicPaused] = useState(false);
  const [voiceMode, setVoiceMode] = useState<VoiceOutputMode>("speaker");
  const isOutputMuted = voiceMode === "captions";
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
  const [isFinishingStop, setIsFinishingStop] = useState(false);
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
  const ttsAbortRef = useRef<AbortController | null>(null);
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
  const voiceModeRef = useRef<VoiceOutputMode>("speaker");
  const lastSpokenVoiceModeRef = useRef<"speaker" | "earphones">("speaker");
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
  const captureSessionIdRef = useRef(0);

  // Precision-mode turn buffer (keeps all audio since last send up to 45s cap)
  const turnBufferRef = useRef<TurnAudioBuffer>(
    new TurnAudioBuffer({ maxBufferSeconds: LIVE_MAX_BUFFER_SECONDS })
  );
  const lastCanManualSendRef = useRef(false);
  const lastHasSpeechRef = useRef(false);
  const lastQuietWarnRef = useRef(false);
  const coordinatorRef = useRef<VoiceSessionCoordinator | null>(null);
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
    voiceModeRef.current = voiceMode;
    isOutputMutedRef.current = voiceMode === "captions";
    if (voiceMode !== "captions") {
      lastSpokenVoiceModeRef.current = voiceMode;
    }
  }, [voiceMode]);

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
    const pausedForSpeakerPlayback =
      isSpeakingBackRef.current && voiceModeRef.current === "speaker";
    const isLiveListening =
      Boolean(analyser) &&
      sessionActiveRef.current &&
      !isMicPausedRef.current &&
      !pausedForSpeakerPlayback;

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
    const pausedForSpeakerPlayback =
      isSpeakingBackRef.current && voiceModeRef.current === "speaker";
    if (
      rafRef.current === null &&
      sessionActiveRef.current &&
      captureRef.current?.analyser &&
      !isMicPausedRef.current &&
      !pausedForSpeakerPlayback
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
          setAudioNotice(t("live.notice.playbackBlocked"));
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
    turnGen: number,
    segmentId?: string,
    mimeType?: string
  ): Promise<void> => {
    const coord = coordinatorRef.current;
    if (
      !isMountedRef.current ||
      isOutputMutedRef.current ||
      (coord && !coord.isCurrent(turnGen))
    ) {
      return Promise.resolve();
    }

    if (activePlaybackRef.current) {
      activePlaybackRef.current.cancel();
      activePlaybackRef.current = null;
    }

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
      onError: () => {
        if (isMountedRef.current) {
          setAudioNotice(t("live.notice.playbackFailed"));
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
      }
    });
  };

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
          stopScheduledAudio();
        },
      });
    }
    return coordinatorRef.current;
  }, [setSpeakingBack, stopScheduledAudio]);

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
        const data = (await response.json().catch(() => ({}))) as {
          audioBase64?: string;
          mimeType?: string;
          error?: string;
          code?: string;
        };
        if (controller.signal.aborted || !isMountedRef.current) {
          return;
        }
        if (!response.ok || !data.audioBase64) {
          throw new Error(
            tServerError(data.code, data.error, "live.notice.replayFailed")
          );
        }

        setSpeakingBack(true);
        const playback = playBase64Audio({
          audioBase64: data.audioBase64,
          mimeType: data.mimeType ?? "audio/wav",
          playbackRate: speechRateRef.current,
          tailMs: 220,
          onStart: () => {
            if (isMountedRef.current) {
              setAudioNotice(null);
            }
          },
          onError: () => {
            if (isMountedRef.current) {
              setAudioNotice(t("live.notice.playbackFailed"));
            }
          },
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
          err instanceof Error && err.message
            ? err.message
            : t("live.notice.replayFailed")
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
    [setSpeakingBack, stopScheduledAudio, t, tServerError]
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

  const enqueueVoiceReply = (
    translatedText: string,
    targetLang: TranslationDirection["target"],
    segmentId: string,
    turnGen: number
  ) => {
    const coordinator = getCoordinator();
    void coordinator.enqueueVoice(async (gen, setPlaying) => {
      if (
        !isMountedRef.current ||
        !coordinator.isCurrent(gen) ||
        isOutputMutedRef.current
      ) {
        return;
      }

      const ttsController = new AbortController();
      ttsAbortRef.current = ttsController;

      if (sessionActiveRef.current) {
        setStatusNoteState({ kind: "preparing_voice", lang: targetLang });
      }

      try {
        const ttsRes = await fetch("/api/tts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: ttsController.signal,
          body: JSON.stringify({
            text: translatedText,
            targetLang,
            voiceName:
              voiceRef.current === "mirror" ? "Kore" : voiceRef.current,
          }),
        });
        const ttsData = (await ttsRes.json().catch(() => ({}))) as {
          audioBase64?: string;
          mimeType?: string;
          error?: string;
          code?: string;
        };
        if (
          ttsController.signal.aborted ||
          !isMountedRef.current ||
          !coordinator.isCurrent(gen) ||
          isOutputMutedRef.current
        ) {
          return;
        }
        if (ttsRes.ok && ttsData.audioBase64) {
          setAudioNotice(null);
          if (sessionActiveRef.current) {
            setStatusNoteState(null);
          }
          // Pause mic & show Speaker-paused badge ONLY while audio is actually playing
          setPlaying(true);
          try {
            await playWavReply(
              ttsData.audioBase64,
              gen,
              segmentId,
              ttsData.mimeType
            );
          } finally {
            setPlaying(false);
          }
        } else {
          setAudioNotice(
            tServerError(
              ttsData.code,
              ttsData.error,
              "live.notice.voicePlaybackUnavailable"
            )
          );
        }
      } catch (ttsErr) {
        if (
          !ttsController.signal.aborted &&
          !(ttsErr instanceof DOMException && ttsErr.name === "AbortError") &&
          isMountedRef.current &&
          coordinator.isCurrent(gen)
        ) {
          setAudioNotice(t("live.notice.voicePlaybackUnavailable"));
        }
      } finally {
        if (ttsAbortRef.current === ttsController) {
          ttsAbortRef.current = null;
        }
      }
    }, turnGen);
  };

  const createPrecisionTurnTask = (
    mergedAudio: Float32Array,
    offsetAtTurn: number,
    dir: TranslationDirection
  ) => {
    const wavBase64 = encodeFloat32ToWavBase64(mergedAudio, 16000);
    const coordinator = getCoordinator();

    return async (turnGen: number) => {
      if (!isMountedRef.current || !coordinator.isCurrent(turnGen)) {
        return;
      }

      const controller = new AbortController();
      translateAbortRef.current = controller;

      setStatusNoteState(null);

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
            speakOutput: false,
            voiceName: voiceRef.current,
          }),
        });

        const data = (await res.json().catch(() => ({}))) as {
          hasSpeech?: boolean;
          sourceTranscript?: string;
          translatedText?: string;
          phoneticGuide?: string;
          audioBase64?: string | null;
          mimeType?: string;
          ttsError?: string | null;
          error?: string;
          code?: string;
        };

        if (
          controller.signal.aborted ||
          !isMountedRef.current ||
          !coordinator.isCurrent(turnGen)
        ) {
          return;
        }

        if (!res.ok) {
          throw new Error(
            tServerError(data.code, data.error, "live.notice.translateFailed")
          );
        }

        if (data.hasSpeech && data.translatedText) {
          setNoSpeechNotice(null);
          const segmentId = `prec-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          const newSegment: TranscriptSegment = {
            id: segmentId,
            offsetSeconds: offsetAtTurn,
            sourceText: data.sourceTranscript || "…",
            translatedText: data.translatedText || "",
            phoneticGuide: data.phoneticGuide || undefined,
            sourceLang: dir.source,
            targetLang: dir.target,
          };
          segmentsRef.current = [...segmentsRef.current, newSegment];
          setSegments((prev) => [...prev, newSegment]);

          // Separate voice queue: enqueue TTS/playback without blocking next caption!
          if (!isOutputMutedRef.current && coordinator.isCurrent(turnGen)) {
            enqueueVoiceReply(
              newSegment.translatedText,
              dir.target,
              segmentId,
              turnGen
            );
          }
        } else {
          // Never fail silently when server returns hasSpeech: false
          setNoSpeechNotice(t("live.notice.noSpeech"));
        }

        if (
          isMountedRef.current &&
          sessionActiveRef.current &&
          coordinator.isCurrent(turnGen)
        ) {
          setStatusNoteState(null);
        }
      } catch (err) {
        if (
          controller.signal.aborted ||
          !isMountedRef.current ||
          !coordinator.isCurrent(turnGen) ||
          (err instanceof DOMException && err.name === "AbortError")
        ) {
          return;
        }
        setErrorMsg(
          err instanceof Error && err.message
            ? err.message
            : t("live.notice.translateFailed")
        );
      } finally {
        if (translateAbortRef.current === controller) {
          translateAbortRef.current = null;
        }
      }
    };
  };

  const resetTurnBufferFlags = useCallback(() => {
    lastCanManualSendRef.current = false;
    lastHasSpeechRef.current = false;
    lastQuietWarnRef.current = false;
    if (isMountedRef.current) {
      setHasBufferedSpeech(false);
      setQuietMicWarning(false);
    }
  }, []);

  const flushPrecisionTurn = (options?: {
    manual?: boolean;
    minSamples?: number;
    resetBelowMin?: boolean;
  }) => {
    const merged = turnBufferRef.current.takeAudio({
      minSamples: options?.minSamples ?? MIN_SEND_SAMPLES,
      resetBelowMin: options?.resetBelowMin ?? !options?.manual,
    });
    resetTurnBufferFlags();
    if (!merged) return;

    if (options?.manual) {
      setNoSpeechNotice(null);
    }
    const offsetAtTurn = getElapsedSeconds();
    const dir = directionRef.current;
    const coordinator = getCoordinator();
    const task = createPrecisionTurnTask(merged, offsetAtTurn, dir);
    void coordinator.enqueueTranslation(task);
  };

  const resetEnergy = useCallback(() => {
    energyRef.current = 0;
    lastWrittenEnergyRef.current = 0;
    publishVoiceEnergy(0);
  }, []);

  /**
   * Stops microphone capture, timer, waveform, and live WS without aborting
   * in-flight precision translations or queued voice replies (used by Stop drain).
   */
  const stopCaptureOnly = useCallback(
    (keepIdle = true, isUnmounting = false) => {
      sessionActiveRef.current = false;
      captureSessionIdRef.current += 1;

      if (sessionStartMsRef.current !== null) {
        getElapsedSeconds();
        sessionStartMsRef.current = null;
      }

      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      resetEnergy();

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

      turnBufferRef.current.resetSession();
      lastCanManualSendRef.current = false;
      lastHasSpeechRef.current = false;
      lastQuietWarnRef.current = false;

      if (!isUnmounting && isMountedRef.current) {
        setIsTimerActive(false);
        setHasBufferedSpeech(false);
        setQuietMicWarning(false);
        commitDraftSegment();
        setIsMicPaused(false);
        drawIdleWaveform();
        if (keepIdle) {
          setStatus("idle");
        }
      }
    },
    [
      clearWsPing,
      commitDraftSegment,
      drawIdleWaveform,
      getElapsedSeconds,
      resetEnergy,
    ]
  );

  /**
   * Cancels pending translation, TTS, and playback without stopping the active
   * microphone capture (used by the Clear button).
   */
  const cancelPendingWorkOnly = useCallback(() => {
    coordinatorRef.current?.abort();
    replayAbortRef.current?.abort();
    replayAbortRef.current = null;
    stopScheduledAudio();
    turnBufferRef.current.clearCurrentTurn();
    lastCanManualSendRef.current = false;
    lastHasSpeechRef.current = false;

    if (isMountedRef.current) {
      setHasBufferedSpeech(false);
      setIsTranslatingTurn(false);
      setIsFinishingStop(false);
      setStatusNoteState(null);
    }
  }, [stopScheduledAudio]);

  /**
   * Hard abort: stops capture AND cancels all in-flight translations, TTS,
   * and audio playback immediately (used by Unmount and fatal stream errors).
   */
  const abortSession = useCallback(
    (keepIdle = true, isUnmounting = false) => {
      stopCaptureOnly(keepIdle, isUnmounting);
      coordinatorRef.current?.abort();
      replayAbortRef.current?.abort();
      replayAbortRef.current = null;
      stopScheduledAudio();

      if (!isUnmounting && isMountedRef.current) {
        setIsTranslatingTurn(false);
        setIsFinishingStop(false);
        if (keepIdle) {
          setStatus("idle");
          setStatusNoteState(null);
        }
      }
    },
    [stopCaptureOnly, stopScheduledAudio]
  );

  const handleTimeLimitReached = useCallback(() => {
    // Gracefully stop at the 60-minute limit, draining leftover only if speech/quiet-mic
    const buffered = turnBufferRef.current.takeAudioForStop(
      MIN_STOP_DRAIN_SAMPLES
    );
    stopCaptureOnly(true);
    const coordinator = getCoordinator();
    const finalTask = buffered
      ? createPrecisionTurnTask(buffered, getElapsedSeconds(), directionRef.current)
      : undefined;
    void coordinator.stopAndDrain(finalTask);
    setStatusNoteState({ kind: "limit_reached" });
  }, [getCoordinator, getElapsedSeconds, stopCaptureOnly]);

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
      abortSession(false, true);
    };
  }, [
    abortSession,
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
    // Stop any previous capture without cancelling pending translations draining from a prior Stop
    stopCaptureOnly(false);
    getCoordinator().resumeSession();
    const activeCaptureId = captureSessionIdRef.current;
    const activeMode = engineModeRef.current;

    let captureCtx: AudioContext | undefined;
    let streamOutputCtx: AudioContext | null = null;

    setErrorMsg(null);
    setCaptureHealthError(null);
    setNoSpeechNotice(null);
    setQuietMicWarning(false);
    setAudioNotice(null);
    setSavedNotice(null);
    setIsFinishingStop(false);
    setStatus("connecting");
    setStatusNoteState({ kind: "starting_mic" });

    try {
      sessionActiveRef.current = true;
      turnBufferRef.current.resetSession();
      lastCanManualSendRef.current = false;
      lastHasSpeechRef.current = false;
      lastQuietWarnRef.current = false;

      // Create & resume capture AudioContext synchronously inside the user's tap
      captureCtx = createTapAudioContext();
      if (typeof AudioContext !== "undefined" && activeMode === "stream") {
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

      const capture = await startNoiseReducedCapture({
        deviceId: selectedDeviceId || undefined,
        noiseReduction,
        context: captureCtx,
        onFallbackToDefault: () => {
          if (isMountedRef.current) {
            setSelectedDeviceId("");
          }
        },
        onHealthIssue: (issue) => {
          if (!isMountedRef.current || activeCaptureId !== captureSessionIdRef.current) {
            return;
          }
          const localizedIssue = tCaptureHealth(issue.code);
          setCaptureHealthError(localizedIssue);
          if (issue.fatal && sessionActiveRef.current) {
            stopCaptureOnly(true);
            setStatus("error");
            setErrorMsg(localizedIssue);
          }
        },
        onHealthRecovered: () => {
          if (!isMountedRef.current || activeCaptureId !== captureSessionIdRef.current) {
            return;
          }
          setCaptureHealthError(null);
        },
        onAudioFrame: (frame) => {
          const pausedForSpeakerVoice =
            isSpeakingBackRef.current && voiceModeRef.current === "speaker";
          if (
            !sessionActiveRef.current ||
            isMicPausedRef.current ||
            pausedForSpeakerVoice ||
            activeCaptureId !== captureSessionIdRef.current
          ) {
            return;
          }

          if (engineModeRef.current === "precision") {
            const now = Date.now();
            const update = turnBufferRef.current.pushFrame(
              frame.processed,
              frame.gateOpen,
              now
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
                setStatusNoteState(null);
              }
            }

            if (update.isQuietWarning !== lastQuietWarnRef.current) {
              lastQuietWarnRef.current = update.isQuietWarning;
              if (isMountedRef.current) {
                setQuietMicWarning(update.isQuietWarning);
              }
            }

            if (update.autoFlushReason !== null) {
              flushPrecisionTurn({
                manual: update.autoFlushReason === "max_cap",
                minSamples: MIN_SEND_SAMPLES,
                resetBelowMin: true,
              });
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
        activeCaptureId !== captureSessionIdRef.current ||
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
        setStatusNoteState(null);
      } else {
        if (!streamOutputCtx) {
          streamOutputCtx = new AudioContext({ sampleRate: 24000 });
          outputCtxRef.current = streamOutputCtx;
        }
        if (streamOutputCtx.state === "suspended") {
          await streamOutputCtx.resume();
          if (
            !isMountedRef.current ||
            activeCaptureId !== captureSessionIdRef.current ||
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
              code?: string;
              reason?: string;
            };

            if (msg.type === "ready") {
              setStatus("live");
              setStatusNoteState(null);
            } else if (msg.type === "reconnecting") {
              setStatus("reconnecting");
              setStatusNoteState({ kind: "reconnecting" });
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
                tServerError(
                  msg.code,
                  msg.message,
                  "live.notice.streamDisconnected"
                )
              );
              abortSession(false);
              setStatus("error");
            }
          } catch {
            // Ignore unparseable messages
          }
        };

        ws.onerror = () => {
          if (wsRef.current !== ws || !isMountedRef.current) return;
          setErrorMsg(t("live.notice.streamDisconnected"));
          abortSession(false);
          setStatus("error");
        };

        ws.onclose = () => {
          if (wsRef.current !== ws || !isMountedRef.current) return;
          clearWsPing();
          if (sessionActiveRef.current && engineModeRef.current === "stream") {
            abortSession(false);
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
      if (isMountedRef.current && activeCaptureId === captureSessionIdRef.current) {
        stopCaptureOnly(false);
        setStatus("error");
        setErrorMsg(tMicError(err));
      }
    } finally {
      isStartingRef.current = false;
    }
  };

  /**
   * User Stop button: stops recording immediately, sends any buffered speech,
   * and lets in-flight & queued translations finish and speak aloud.
   */
  const handleStopLive = () => {
    if (engineModeRef.current !== "precision") {
      abortSession(true);
      return;
    }

    // Send leftover audio only if the gate opened in it, or if the gate never
    // opened since Start (quiet mic); skip trailing silence after an earlier sentence.
    const bufferedAudio = turnBufferRef.current.takeAudioForStop(
      MIN_STOP_DRAIN_SAMPLES
    );
    const offsetAtStop = getElapsedSeconds();
    const dir = directionRef.current;

    stopCaptureOnly(true);
    setCaptureHealthError(null);

    const coordinator = getCoordinator();
    const finalTask = bufferedAudio
      ? createPrecisionTurnTask(bufferedAudio, offsetAtStop, dir)
      : undefined;

    const hasPendingWork =
      Boolean(finalTask) ||
      coordinator.getPendingTranslations() > 0 ||
      coordinator.getPendingVoices() > 0;

    if (hasPendingWork) {
      setIsFinishingStop(true);
      setStatusNoteState({ kind: "finishing_last" });
      const drainGen = coordinator.getGeneration();
      void coordinator.stopAndDrain(finalTask).finally(() => {
        if (isMountedRef.current && coordinator.isCurrent(drainGen)) {
          setIsFinishingStop(false);
          if (!sessionActiveRef.current) {
            setStatusNoteState(null);
          }
        }
      });
    } else {
      setStatusNoteState(null);
    }
  };

  const handleSelectVoiceMode = (nextMode: VoiceOutputMode) => {
    voiceModeRef.current = nextMode;
    isOutputMutedRef.current = nextMode === "captions";
    if (nextMode !== "captions") {
      lastSpokenVoiceModeRef.current = nextMode;
    }
    setVoiceMode(nextMode);

    if (nextMode === "captions") {
      ttsAbortRef.current?.abort();
      ttsAbortRef.current = null;
      replayAbortRef.current?.abort();
      stopScheduledAudio();
      ensureWaveformLoop();
    } else {
      setAudioNotice(null);
      unlockSharedAudioPlayback();
      if (outputCtxRef.current && outputCtxRef.current.state !== "running") {
        void outputCtxRef.current.resume().catch(() => {});
      }
      ensureWaveformLoop();
    }
  };

  const handleToggleMute = () => {
    if (voiceModeRef.current === "captions") {
      handleSelectVoiceMode(lastSpokenVoiceModeRef.current);
    } else {
      handleSelectVoiceMode("captions");
    }
  };

  const handleSaveTranscript = () => {
    if (segments.length === 0) return;
    const now = new Date();
    const session: TranslationSession = {
      id: `session-${Date.now()}`,
      title: `${tLang(direction.source)} → ${tLang(direction.target)} (${now.toLocaleTimeString(localeTag, { hour: "2-digit", minute: "2-digit" })})`,
      mode: "live",
      pairId: direction.pairId,
      sourceLang: direction.source,
      targetLang: direction.target,
      createdAt: now.toISOString(),
      durationSeconds: Math.max(getElapsedSeconds(), segments.length * 15),
      segments,
    };
    onSaveSession(session);
    setSavedNotice(t("live.notice.saved"));
  };

  const isDemoActive = import.meta.env.DEV && demoOverride !== null;
  const viewStatus = isDemoActive ? demoOverride.status : status;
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
  const sourceName = tLang(direction.source);
  const targetName = tLang(direction.target);

  const resolvedSubtitle = (() => {
    if (statusNoteState) {
      switch (statusNoteState.kind) {
        case "starting_mic":
          return t("live.status.startingMic");
        case "preparing_voice":
          return t("live.status.preparingVoice", {
            lang: tLang(statusNoteState.lang),
          });
        case "limit_reached":
          return t("live.status.limitReached");
        case "reconnecting":
          return t("live.status.reconnecting");
        case "finishing_last":
          return t("live.status.finishingLast");
      }
    }
    if (viewStatus === "live" && viewIsMicPaused) {
      return t("live.status.paused");
    }
    if (isRunning) {
      return t("live.instruction.running");
    }
    return t("live.instruction.idle", {
      source: sourceName,
      target: targetName,
    });
  })();

  return (
    <div className="space-y-6">
      <LanguagePairBar
        direction={direction}
        onSelectSource={onSelectSource}
        onSelectTarget={onSelectTarget}
        onSwap={onSwap}
        disabled={isRunning && !isDemoActive}
      />

      {/* Hero Voice Stage */}
      <section
        aria-label={t("live.controlsAria")}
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
                    className="inline-flex h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: sourceInk }}
                  />
                  {viewIsMicPaused
                    ? t("live.badge.paused")
                    : t("live.badge.listening")}
                </span>
              )}
              {viewStatus === "connecting" && (
                <span className="inline-flex items-center gap-2 rounded-full bg-[#FAF8F4] px-3.5 py-1 text-sm font-semibold text-[#524E46]">
                  <Loader2 className="h-4 w-4 animate-spin shrink-0 text-[#0D5C4B]" aria-hidden="true" />
                  {t("live.badge.startingMic")}
                </span>
              )}
              {viewStatus === "reconnecting" && (
                <span className="inline-flex items-center gap-2 rounded-full bg-amber-50 px-3.5 py-1 text-sm font-semibold text-[#B45309]">
                  <RefreshCw className="h-4 w-4 animate-spin shrink-0" aria-hidden="true" />
                  {t("live.badge.reconnecting")}
                </span>
              )}
            </div>

            <div className="flex items-center gap-4">
              {viewStatus === "live" && <LiveOrb paused={viewIsMicPaused} />}
              <StateHeadline text={headlineText(headlineState, direction, uiLang)} />
            </div>

            <p className="text-base leading-relaxed text-[#181613]/65">
              {resolvedSubtitle}
            </p>
          </div>

          {/* Primary Elder-Friendly Touch Controls */}
          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center lg:shrink-0">
            {!isRunning ? (
              <m.button
                type="button"
                whileTap={{ scale: 0.97 }}
                onClick={handleStartLive}
                className="inline-flex min-h-[64px] max-w-full items-center justify-center gap-3 rounded-full bg-[#0D5C4B] pl-4 pr-7 py-3 text-lg font-semibold text-white shadow-soft transition-colors hover:bg-[#094538] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D5C4B]"
              >
                <span
                  aria-hidden="true"
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white/18"
                >
                  <SpeakWavesSymbol className="h-5 w-5" />
                </span>
                <span>{t("live.btn.startSpeaking")}</span>
              </m.button>
            ) : (
              <>
                {engineMode === "precision" && (
                  <m.button
                    type="button"
                    whileTap={{ scale: 0.97 }}
                    disabled={!viewHasBufferedSpeech}
                    onClick={() => flushPrecisionTurn({ manual: true })}
                    data-testid="translate-now-btn"
                    className="inline-flex min-h-[56px] max-w-full items-center justify-center gap-2.5 rounded-full bg-[#0D5C4B] px-6 py-3.5 text-base font-semibold text-white shadow-soft transition-colors hover:bg-[#094538] disabled:opacity-45"
                  >
                    {viewIsTranslatingTurn ? (
                      <>
                        <Loader2 className="h-5 w-5 animate-spin shrink-0" aria-hidden="true" />
                        <span>{t("live.btn.translateNow")}</span>
                      </>
                    ) : (
                      <>
                        <Send className="h-5 w-5 shrink-0" aria-hidden="true" />
                        <span>{t("live.btn.translateNow")}</span>
                      </>
                    )}
                  </m.button>
                )}

                <m.button
                  type="button"
                  whileTap={{ scale: 0.97 }}
                  onClick={() => setIsMicPaused((p) => !p)}
                  className="inline-flex min-h-[56px] max-w-full items-center justify-center gap-2.5 rounded-full border border-[#181613]/12 bg-white px-5 py-3.5 text-base font-semibold text-[#181613] transition-colors hover:bg-[#F6F3EC]"
                >
                  {viewIsMicPaused ? (
                    <>
                      <Mic className="h-5 w-5 shrink-0 text-[#0D5C4B]" aria-hidden="true" />
                      <span>{t("live.btn.resumeMic")}</span>
                    </>
                  ) : (
                    <>
                      <MicOff className="h-5 w-5 shrink-0 text-[#B45309]" aria-hidden="true" />
                      <span>{t("live.btn.pauseMic")}</span>
                    </>
                  )}
                </m.button>

                <m.button
                  type="button"
                  whileTap={{ scale: 0.97 }}
                  onClick={handleStopLive}
                  className="inline-flex min-h-[56px] max-w-full items-center justify-center gap-2.5 rounded-full bg-[#C92A2A] px-6 py-3.5 text-base font-semibold text-white shadow-soft transition-colors hover:bg-[#A61E1E]"
                >
                  <Square className="h-5 w-5 shrink-0 fill-current" aria-hidden="true" />
                  <span>{t("live.btn.stop")}</span>
                </m.button>
              </>
            )}

            <button
              type="button"
              onClick={handleToggleMute}
              aria-label={
                isOutputMuted
                  ? t("live.btn.soundMutedAria")
                  : t("live.btn.soundOnAria")
              }
              className={`inline-flex min-h-[56px] max-w-full items-center justify-center gap-2 rounded-full border px-5 py-3.5 text-base font-semibold transition-colors ${
                isOutputMuted
                  ? "border-[#181613]/12 bg-[#FAF8F4] text-[#635D54]"
                  : "border-[#181613]/12 bg-white text-[#181613] hover:bg-[#F6F3EC]"
              }`}
            >
              {isOutputMuted ? (
                <>
                  <VolumeX className="h-5 w-5 shrink-0" aria-hidden="true" />
                  <span>{t("live.btn.soundMuted")}</span>
                </>
              ) : (
                <>
                  <Volume2 className="h-5 w-5 shrink-0 text-[#0D5C4B]" aria-hidden="true" />
                  <span>{t("live.btn.soundOn")}</span>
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
              aria-label={t("live.btn.speedAria", { rate: speechRate })}
              title={t("live.btn.speedTitle")}
              className="inline-flex min-h-[56px] items-center justify-center gap-2 rounded-full border border-[#181613]/12 bg-white px-4 py-3.5 text-sm font-semibold text-[#181613] transition-colors hover:bg-[#F6F3EC]"
            >
              <VoiceSpeedSymbol className="h-5 w-5 shrink-0 text-[#0D5C4B]" />
              <span className="font-mono tabular-nums">{speechRate}×</span>
            </button>
          </div>
        </div>

        {/* Voice Output Mode Selector (Speaker / Earphones / Captions only) */}
        <div className="mt-5 rounded-2xl border border-[#181613]/[0.07] bg-[#FAF8F4] p-3.5 sm:p-4">
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold text-[#181613]">
                {t("live.voice.label")}
              </span>
              {isRunning && voiceMode === "speaker" && viewIsSpeakingBack && (
                <span
                  data-testid="speaker-paused-badge"
                  className="inline-flex items-center gap-1.5 rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-950"
                >
                  {t("live.voice.pausedWhilePlaying")}
                </span>
              )}
              {isFinishingStop && (
                <span
                  role="status"
                  className="inline-flex items-center gap-1.5 rounded-full bg-[#0D5C4B]/12 px-2.5 py-0.5 text-xs font-semibold text-[#0D5C4B]"
                >
                  <Loader2 className="h-3 w-3 animate-spin shrink-0" aria-hidden="true" />
                  {t("live.voice.finishingLast")}
                </span>
              )}
            </div>

            <div
              role="group"
              aria-label={t("live.voice.groupAria")}
              data-testid="voice-mode-group"
              className="grid grid-cols-1 gap-1 rounded-xl border border-[#181613]/[0.08] bg-white p-1 min-[360px]:grid-cols-3"
            >
              <button
                type="button"
                aria-pressed={voiceMode === "speaker"}
                data-testid="voice-mode-speaker"
                onClick={() => handleSelectVoiceMode("speaker")}
                className={`inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-xs sm:text-sm font-semibold text-center leading-[1.35] transition-colors ${
                  voiceMode === "speaker"
                    ? "bg-[#0D5C4B] text-white"
                    : "text-[#524E46] hover:text-[#181613]"
                }`}
              >
                <Volume2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="break-words">{t("live.voice.speaker")}</span>
              </button>
              <button
                type="button"
                aria-pressed={voiceMode === "earphones"}
                data-testid="voice-mode-earphones"
                onClick={() => handleSelectVoiceMode("earphones")}
                className={`inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-xs sm:text-sm font-semibold text-center leading-[1.35] transition-colors ${
                  voiceMode === "earphones"
                    ? "bg-[#0D5C4B] text-white"
                    : "text-[#524E46] hover:text-[#181613]"
                }`}
              >
                <Headphones className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="break-words">{t("live.voice.earphones")}</span>
              </button>
              <button
                type="button"
                aria-pressed={voiceMode === "captions"}
                data-testid="voice-mode-captions"
                onClick={() => handleSelectVoiceMode("captions")}
                className={`inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-xs sm:text-sm font-semibold text-center leading-[1.35] transition-colors ${
                  voiceMode === "captions"
                    ? "bg-[#0D5C4B] text-white"
                    : "text-[#524E46] hover:text-[#181613]"
                }`}
              >
                <Subtitles className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="break-words">{t("live.voice.captions")}</span>
              </button>
            </div>
          </div>

          {voiceMode === "speaker" && (
            <p className="mt-2 text-xs leading-relaxed text-[#524E46]">
              {t("live.voice.speakerHintBefore")}{" "}
              <strong className="font-semibold text-[#181613]">
                {t("live.voice.earphones")}
              </strong>{" "}
              {t("live.voice.speakerHintOr")}{" "}
              <strong className="font-semibold text-[#181613]">
                {t("live.voice.captions")}
              </strong>
              {t("live.voice.speakerHintAfter")}
            </p>
          )}
          {voiceMode === "earphones" && (
            <p
              role="note"
              data-testid="earphones-warning"
              className="mt-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-relaxed font-medium text-amber-950"
            >
              {t("live.voice.earphonesWarning")}
            </p>
          )}
          {voiceMode === "captions" && (
            <p className="mt-2 text-xs leading-relaxed text-[#524E46]">
              {t("live.voice.captionsHint")}
            </p>
          )}
        </div>

        {/* Plain status notices near buttons (2c: never fail silently) */}
        {captureHealthError && !errorMsg && (
          <div
            role="alert"
            data-testid="capture-health-error"
            className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-red-200 bg-red-50/90 px-4 py-3.5 text-sm text-red-900"
          >
            <div className="flex items-start gap-2.5 min-w-0 flex-1">
              <AlertCircle
                className="mt-0.5 h-4 w-4 shrink-0 text-[#C92A2A]"
                aria-hidden="true"
              />
              <span className="break-words">{captureHealthError}</span>
            </div>
            <button
              type="button"
              onClick={() => void handleStartLive()}
              className="inline-flex min-h-[44px] items-center justify-center rounded-xl bg-[#C92A2A] px-4 py-2 text-xs font-semibold text-white hover:bg-[#A61E1E] shrink-0"
            >
              {t("live.btn.retryMic")}
            </button>
          </div>
        )}

        {quietMicWarning && isRunning && !captureHealthError && !errorMsg && (
          <div
            role="status"
            data-testid="quiet-mic-notice"
            className="mt-4 flex items-start gap-2.5 rounded-2xl border border-amber-200 bg-amber-50/90 px-4 py-3 text-sm text-amber-950"
          >
            <AlertCircle
              className="mt-0.5 h-4 w-4 shrink-0 text-[#B45309]"
              aria-hidden="true"
            />
            <span>
              {t("live.notice.quietMicBefore")}{" "}
              <strong className="font-semibold">
                {t("live.btn.translateNow")}
              </strong>{" "}
              {t("live.notice.quietMicAfter")}
            </span>
          </div>
        )}

        {noSpeechNotice && !errorMsg && (
          <div
            role="status"
            data-testid="no-speech-notice"
            className="mt-4 flex items-start gap-2.5 rounded-2xl border border-[#181613]/12 bg-[#FAF8F4] px-4 py-3 text-sm text-[#3A3731]"
          >
            <AlertCircle
              className="mt-0.5 h-4 w-4 shrink-0 text-[#635D54]"
              aria-hidden="true"
            />
            <span>{noSpeechNotice}</span>
          </div>
        )}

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
                    ? t("live.meter.paused")
                    : t("live.meter.micLevel")
                  : t("live.meter.ready")}
              </span>
              <canvas
                ref={canvasRef}
                width={261}
                height={28}
                data-testid="live-waveform"
                aria-label={t("live.meter.aria")}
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
            className="inline-flex min-h-[44px] max-w-full items-center justify-center gap-2 rounded-full border border-[#181613]/10 bg-[#FAF8F4] px-4 py-2 text-sm font-semibold text-[#3A3731] shrink-0 transition-colors hover:bg-[#EFECE4]"
          >
            <SlidersHorizontal className="h-4 w-4 shrink-0 text-[#0D5C4B]" aria-hidden="true" />
            <span>{t("live.settings.toggle")}</span>
            <ChevronDown
              className={`h-4 w-4 shrink-0 transition-transform ${showSettings ? "rotate-180" : ""}`}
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
                    {t("live.settings.style")}
                  </span>
                  <div
                    role="group"
                    aria-label={t("live.settings.styleAria")}
                    className="mt-2 flex items-center gap-1 rounded-xl bg-white p-1 border border-[#181613]/[0.07]"
                  >
                    <button
                      type="button"
                      disabled={isRunning}
                      aria-pressed={engineMode === "precision"}
                      onClick={() => setEngineMode("precision")}
                      className={`flex-1 min-h-[44px] rounded-lg px-2.5 py-1.5 text-sm font-semibold leading-tight transition-colors disabled:opacity-60 ${
                        engineMode === "precision"
                          ? "bg-[#0D5C4B] text-white"
                          : "text-[#524E46] hover:text-[#181613]"
                      }`}
                    >
                      {t("live.settings.stylePrecision")}
                    </button>
                    <button
                      type="button"
                      disabled={isRunning}
                      aria-pressed={engineMode === "stream"}
                      onClick={() => setEngineMode("stream")}
                      className={`flex-1 min-h-[44px] rounded-lg px-2.5 py-1.5 text-sm font-semibold leading-tight transition-colors disabled:opacity-60 ${
                        engineMode === "stream"
                          ? "bg-[#0D5C4B] text-white"
                          : "text-[#524E46] hover:text-[#181613]"
                      }`}
                    >
                      {t("live.settings.styleStream")}
                    </button>
                  </div>
                </div>

                <div>
                  <span className="block text-sm font-semibold text-[#181613]">
                    {t("live.settings.noise")}
                  </span>
                  <div
                    role="group"
                    aria-label={t("live.settings.noiseAria")}
                    className="mt-2 flex items-center gap-1 rounded-xl bg-white p-1 border border-[#181613]/[0.07]"
                  >
                    {NOISE_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        aria-pressed={noiseReduction === opt.id}
                        onClick={() => setNoiseReduction(opt.id)}
                        className={`flex-1 min-h-[44px] rounded-lg px-2.5 py-1.5 text-sm font-semibold transition-colors ${
                          noiseReduction === opt.id
                            ? "bg-[#0D5C4B] text-white"
                            : "text-[#524E46] hover:text-[#181613]"
                        }`}
                      >
                        {t(opt.labelKey)}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="live-voice-select"
                    className="block text-sm font-semibold text-[#181613]"
                  >
                    {t("live.settings.voiceTone")}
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
                          {t(opt.labelKey)}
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
                    {t("live.settings.micDevice")}
                  </label>
                  <div className="relative mt-2">
                    <select
                      id="live-mic-select"
                      disabled={isRunning}
                      value={selectedDeviceId}
                      onChange={(e) => setSelectedDeviceId(e.target.value)}
                      className="min-h-[46px] w-full appearance-none rounded-xl border border-[#181613]/12 bg-white py-2 pl-3.5 pr-10 text-sm font-medium text-[#181613] focus:border-[#0D5C4B] focus:outline-none disabled:opacity-60"
                    >
                      <option value="">{t("live.settings.defaultMic")}</option>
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
                    {t("live.settings.glossaryLabel")}
                  </label>
                  <input
                    id="live-glossary-input"
                    type="text"
                    disabled={isRunning}
                    value={glossary}
                    onChange={(e) => setGlossary(e.target.value)}
                    placeholder={t("live.settings.glossaryPlaceholder")}
                    className="mt-2 min-h-[46px] w-full rounded-xl border border-[#181613]/12 bg-white px-3.5 py-2 text-base text-[#181613] placeholder:text-[#6E685E] focus:border-[#0D5C4B] focus:outline-none disabled:opacity-60"
                  />
                  <p className="mt-1 text-xs text-[#635D54]">
                    {t("live.settings.glossaryHint")}
                  </p>
                </div>

                <div className="md:col-span-2 xl:col-span-3 flex flex-wrap items-center justify-between gap-3 border-t border-[#181613]/[0.07] pt-3">
                  <p className="text-xs text-[#635D54]">
                    {t("live.settings.micCheckPrompt")}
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
                    <span>{t("live.settings.openMicCheck")}</span>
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
              className="min-h-[44px] rounded-xl bg-[#0D5C4B] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#094538] shrink-0"
            >
              {t("live.btn.enableSound")}
            </button>
          </div>
        )}

        {errorMsg && (
          <div
            role="alert"
            className="mt-5 flex flex-wrap items-start justify-between gap-3 rounded-2xl border border-red-200 bg-red-50/90 px-5 py-4 text-base text-red-900"
          >
            <div className="flex items-start gap-3 flex-1 min-w-0">
              <AlertCircle
                className="mt-0.5 h-5 w-5 shrink-0 text-[#C92A2A]"
                aria-hidden="true"
              />
              <div className="flex-1 min-w-0">
                <p className="font-semibold">{t("live.notice.attention")}</p>
                <p className="mt-0.5 break-words text-sm text-red-800">{errorMsg}</p>
              </div>
            </div>
            {!isRunning && (
              <button
                type="button"
                onClick={() => void handleStartLive()}
                className="inline-flex min-h-[44px] items-center justify-center rounded-xl bg-[#C92A2A] px-4 py-2 text-xs font-semibold text-white hover:bg-[#A61E1E] shrink-0"
              >
                {t("live.btn.retryMic")}
              </button>
            )}
          </div>
        )}
      </section>

      {/* Large-Print Conversation Feed */}
      <section
        aria-label={t("live.transcriptAria")}
        className="surface-card rounded-[28px] overflow-hidden"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#181613]/[0.07] px-6 py-4">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-lg font-bold text-[#181613]">
              {t("live.captions.title")}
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

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={viewSegments.length === 0}
              onClick={handleSaveTranscript}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-[#181613]/12 bg-white px-4 py-2 text-sm font-semibold text-[#181613] transition-colors hover:bg-[#F6F3EC] disabled:opacity-40"
            >
              <Save className="h-4 w-4 shrink-0 text-[#0D5C4B]" aria-hidden="true" />
              <span>{t("live.btn.saveNote")}</span>
            </button>
            <button
              type="button"
              data-testid="clear-captions-btn"
              disabled={
                viewSegments.length === 0 &&
                !viewLiveInputDraft &&
                !viewLiveOutputDraft &&
                !viewIsTranslatingTurn &&
                !viewIsSpeakingBack &&
                !isFinishingStop
              }
              onClick={() => {
                // Cancel pending translation & voice and empty captions, while keeping mic listening
                cancelPendingWorkOnly();
                inputDraftRef.current = "";
                outputDraftRef.current = "";
                segmentsRef.current = [];
                setSegments([]);
                setLiveInputDraft("");
                setLiveOutputDraft("");
                setSavedNotice(null);
                setNoSpeechNotice(null);
                setErrorMsg(null);
              }}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-[#181613]/12 bg-white px-4 py-2 text-sm font-semibold text-[#524E46] transition-colors hover:bg-[#F6F3EC] disabled:opacity-40"
            >
              <Trash2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{t("live.btn.clear")}</span>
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
