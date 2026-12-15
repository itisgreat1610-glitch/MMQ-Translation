import { useEffect, useRef, useState } from "react";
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
  Play,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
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
  computeVoiceBandEnergy,
  mapSpectrumToWaveformBars,
  publishVoiceEnergy,
  smoothVoiceEnergy,
} from "../utils/voiceEnergy";
import { directionColors } from "../utils/languageTheme";
import {
  buildBridgeWaveformColors,
  mapWaveformLevel,
} from "../utils/waveformPalette";
import { LanguagePairBar } from "./LanguagePairBar";
import {
  GhostGreeting,
  LiveOrb,
  StateHeadline,
  headlineText,
  resolveHeadlineState,
} from "./LiveHeader";
import { LANGUAGE_THEME } from "../utils/languageTheme";
import type { DemoOverrideState } from "../dev/demoState";

interface LiveInterpreterViewProps {
  direction: TranslationDirection;
  onSelectPair: (pairId: PairId) => void;
  onSwap: () => void;
  onSaveSession: (session: TranslationSession) => void;
  onOpenDirectText: () => void;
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

export function LiveInterpreterView({
  direction,
  onSelectPair,
  onSwap,
  onSaveSession,
  onOpenDirectText,
}: LiveInterpreterViewProps) {
  const [engineMode, setEngineMode] = useState<LiveEngineMode>("precision");
  const [noiseReduction, setNoiseReduction] =
    useState<NoiseReductionLevel>("balanced");
  const [audioInputs, setAudioInputs] = useState<AudioInputOption[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>("");
  const [status, setStatus] = useState<ConnectionState>("idle");
  const [statusNote, setStatusNote] = useState<string>("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isMicPaused, setIsMicPaused] = useState(false);
  const [isOutputMuted, setIsOutputMuted] = useState(false);
  const [voice, setVoice] = useState("Kore");
  const [glossary, setGlossary] = useState("");
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [segments, setSegments] = useState<TranscriptSegment[]>([]);
  const [liveInputDraft, setLiveInputDraft] = useState("");
  const [liveOutputDraft, setLiveOutputDraft] = useState("");
  const [isTranslatingTurn, setIsTranslatingTurn] = useState(false);
  const [hasBufferedSpeech, setHasBufferedSpeech] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [replayingId, setReplayingId] = useState<string | null>(null);
  const [demoOverride, setDemoOverride] = useState<DemoOverrideState | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const captureRef = useRef<NoiseReducedCapture | null>(null);
  const outputCtxRef = useRef<AudioContext | null>(null);
  const scheduledSourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const nextStartTimeRef = useRef<number>(0);
  const activeHtmlAudioRef = useRef<HTMLAudioElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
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
  const isSpeakingBackRef = useRef(false);
  // State mirror of isSpeakingBackRef so the headline can react (the ref alone never re-renders).
  const [isSpeakingBack, setIsSpeakingBackState] = useState(false);
  const setSpeakingBack = (value: boolean) => {
    isSpeakingBackRef.current = value;
    setIsSpeakingBackState(value);
  };
  const elapsedRef = useRef(0);
  const inputDraftRef = useRef("");
  const outputDraftRef = useRef("");
  const directionRef = useRef(direction);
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

  useEffect(() => {
    void listAudioInputDevices().then(setAudioInputs);
  }, []);

  useEffect(() => {
    isMicPausedRef.current = isMicPaused;
  }, [isMicPaused]);

  useEffect(() => {
    isOutputMutedRef.current = isOutputMuted;
  }, [isOutputMuted]);

  useEffect(() => {
    directionRef.current = direction;
    if (direction.source === "km") {
      setEngineMode("precision");
    }
    refreshWaveformPalette(true);
    if (!sessionActiveRef.current) {
      drawIdleWaveform();
    }
  }, [direction]);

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

  const refreshWaveformPalette = (preferTargetInline = false) => {
    const fallback = directionColors(directionRef.current);
    let colorA = "";
    let colorB = "";
    if (typeof document !== "undefined") {
      const root =
        document.querySelector<HTMLElement>(".language-field-root") ??
        document.documentElement;
      if (preferTargetInline) {
        colorA = root.style.getPropertyValue("--lang-a").trim();
        colorB = root.style.getPropertyValue("--lang-b").trim();
      }
      if (!colorA || !colorB) {
        const computed = getComputedStyle(root);
        colorA = colorA || computed.getPropertyValue("--lang-a").trim();
        colorB = colorB || computed.getPropertyValue("--lang-b").trim();
      }
    }
    waveformColorsRef.current = buildBridgeWaveformColors(
      colorA || fallback.a,
      colorB || fallback.b,
      WAVEFORM_BAR_COUNT
    );
  };

  const syncCanvasBackingStore = (canvas: HTMLCanvasElement) => {
    const rect = canvas.getBoundingClientRect();
    const cssWidth = Math.max(120, Math.round(rect.width) || 261);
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
  };

  const drawWaveformBars = (levels: readonly number[], isIdle = false) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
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
  };

  const drawIdleWaveform = () => {
    drawWaveformBars(IDLE_WAVEFORM_LEVELS, true);
  };

  const stopScheduledAudio = () => {
    for (const src of scheduledSourcesRef.current) {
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
    if (activeHtmlAudioRef.current) {
      try {
        activeHtmlAudioRef.current.pause();
      } catch {
        // Ignore pause errors
      }
      activeHtmlAudioRef.current = null;
    }
    setSpeakingBack(false);
  };

  const playPcmChunk = (base64Data: string) => {
    if (isOutputMutedRef.current) return;
    const ctx = outputCtxRef.current;
    if (!ctx) return;

    const pcm16 = base64ToPcm16(base64Data);
    const float32 = pcm16ToFloat32(pcm16);
    if (float32.length === 0) return;
    const audioBuffer = ctx.createBuffer(1, float32.length, 24000);
    audioBuffer.copyToChannel(float32, 0);

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(ctx.destination);

    const now = ctx.currentTime;
    const startAt = Math.max(now, nextStartTimeRef.current);
    source.start(startAt);
    nextStartTimeRef.current = startAt + audioBuffer.duration;
    scheduledSourcesRef.current.push(source);
    source.onended = () => {
      scheduledSourcesRef.current = scheduledSourcesRef.current.filter(
        (n) => n !== source
      );
    };
  };

  const playWavReply = (
    base64Wav: string,
    turnSessionId: number
  ): Promise<void> => {
    if (
      isOutputMutedRef.current ||
      turnSessionId !== sessionIdRef.current
    ) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const audio = new Audio(`data:audio/wav;base64,${base64Wav}`);
      activeHtmlAudioRef.current = audio;
      setSpeakingBack(true);
      const done = () => {
        if (activeHtmlAudioRef.current === audio) {
          activeHtmlAudioRef.current = null;
        }
        window.setTimeout(() => {
          setSpeakingBack(false);
          resolve();
        }, 250);
      };
      audio.onended = done;
      audio.onerror = done;
      audio.play().catch(done);
    });
  };

  const handleReplaySegment = async (seg: TranscriptSegment) => {
    if (replayingId) return;
    setErrorMsg(null);
    setReplayingId(seg.id);
    try {
      const response = await fetch("/api/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: seg.translatedText,
          targetLang: seg.targetLang,
          voiceName: voice === "mirror" ? "Kore" : voice,
        }),
      });
      const data = (await response.json()) as {
        audioBase64?: string;
        error?: string;
      };
      if (!response.ok || !data.audioBase64) {
        throw new Error(data.error ?? "Could not play voice replay.");
      }
      await new Promise<void>((resolve) => {
        const audio = new Audio(`data:audio/wav;base64,${data.audioBase64}`);
        activeHtmlAudioRef.current = audio;
        setSpeakingBack(true);
        const done = () => {
          if (activeHtmlAudioRef.current === audio) {
            activeHtmlAudioRef.current = null;
          }
          setSpeakingBack(false);
          resolve();
        };
        audio.onended = done;
        audio.onerror = done;
        audio.play().catch(done);
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Could not replay voice."
      );
    } finally {
      setReplayingId(null);
    }
  };

  const commitDraftSegment = () => {
    const srcText = inputDraftRef.current.trim();
    const tgtText = outputDraftRef.current.trim();
    if (!srcText && !tgtText) return;

    const currentDir = directionRef.current;
    const seg: TranscriptSegment = {
      id: `live-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      offsetSeconds: elapsedRef.current,
      sourceText: srcText || "(Spoken input)",
      translatedText: tgtText || "(Spoken translation)",
      sourceLang: currentDir.source,
      targetLang: currentDir.target,
    };
    setSegments((prev) => [...prev, seg]);
    inputDraftRef.current = "";
    outputDraftRef.current = "";
    setLiveInputDraft("");
    setLiveOutputDraft("");
  };

  const flushPrecisionTurn = (force = false) => {
    const chunks = turnChunksRef.current;
    if (chunks.length === 0) return;

    const merged = concatFloat32Arrays(chunks);
    turnChunksRef.current = [];
    isSpeechActiveRef.current = false;
    setHasBufferedSpeech(false);

    if (!force && merged.length < MIN_TURN_SAMPLES) {
      return;
    }

    const offsetAtTurn = elapsedRef.current;
    const dir = directionRef.current;
    const wavBase64 = encodeFloat32ToWavBase64(merged, 16000);
    const turnSessionId = sessionIdRef.current;

    pendingQueueRef.current = pendingQueueRef.current.then(async () => {
      if (!sessionActiveRef.current && !force) return;
      if (sessionActiveRef.current && turnSessionId === sessionIdRef.current) {
        setIsTranslatingTurn(true);
        setStatusNote(`Translating into ${LANGUAGES[dir.target].name}...`);
      }

      try {
        const res = await fetch("/api/translate-audio", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            audioBase64: wavBase64,
            mimeType: "audio/wav",
            sourceLang: dir.source,
            targetLang: dir.target,
            glossary: glossaryRef.current.trim(),
            speakOutput:
              !isOutputMutedRef.current &&
              (sessionActiveRef.current || force),
            voiceName: voiceRef.current,
          }),
        });

        const data = (await res.json()) as {
          hasSpeech?: boolean;
          sourceTranscript?: string;
          translatedText?: string;
          phoneticGuide?: string;
          audioBase64?: string | null;
          error?: string;
        };

        if (!res.ok) {
          throw new Error(data.error ?? `Audio translation failed (${res.status})`);
        }

        if (data.hasSpeech && data.translatedText) {
          setSegments((prev) => [
            ...prev,
            {
              id: `prec-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              offsetSeconds: offsetAtTurn,
              sourceText: data.sourceTranscript || "(Spoken audio)",
              translatedText: data.translatedText || "",
              phoneticGuide: data.phoneticGuide || undefined,
              sourceLang: dir.source,
              targetLang: dir.target,
            },
          ]);

          if (
            data.audioBase64 &&
            !isOutputMutedRef.current &&
            turnSessionId === sessionIdRef.current &&
            sessionActiveRef.current
          ) {
            setStatusNote(`Speaking ${LANGUAGES[dir.target].name} translation...`);
            await playWavReply(data.audioBase64, turnSessionId);
          }
        }

        if (sessionActiveRef.current && turnSessionId === sessionIdRef.current) {
          setStatusNote(
            `Listening in ${LANGUAGES[dir.source].name} — speak naturally and pause after each sentence.`
          );
        }
      } catch (err) {
        setErrorMsg(
          err instanceof Error ? err.message : "Could not translate spoken phrase."
        );
      } finally {
        setIsTranslatingTurn(false);
      }
    });
  };

  const resetEnergy = () => {
    energyRef.current = 0;
    lastWrittenEnergyRef.current = 0;
    publishVoiceEnergy(0);
  };

  const drawWaveform = () => {
    const analyser = captureRef.current?.analyser;
    const barCount = WAVEFORM_BAR_COUNT;

    let levelsToDraw: readonly number[] = IDLE_WAVEFORM_LEVELS;
    let isIdleLook = true;
    let rawEnergy = 0;

    if (analyser && !isMicPausedRef.current && !isSpeakingBackRef.current) {
      const binCount = analyser.frequencyBinCount;
      if (
        !freqDataBufferRef.current ||
        freqDataBufferRef.current.length !== binCount
      ) {
        freqDataBufferRef.current = new Uint8Array(binCount);
      }
      const data = freqDataBufferRef.current;
      analyser.getByteFrequencyData(data);

      const buf = waveformLevelsBufferRef.current;
      mapSpectrumToWaveformBars(data, barCount, buf);
      levelsToDraw = buf;
      isIdleLook = false;
      rawEnergy = computeVoiceBandEnergy(data);
    }

    // Exponential smoothing (attack 0.35, release 0.08) written directly to --energy
    const nextEnergy = smoothVoiceEnergy(energyRef.current, rawEnergy);
    energyRef.current = nextEnergy;

    if (Math.abs(nextEnergy - lastWrittenEnergyRef.current) > 0.01) {
      publishVoiceEnergy(nextEnergy);
      lastWrittenEnergyRef.current = nextEnergy;
    }

    drawWaveformBars(levelsToDraw, isIdleLook);
    rafRef.current = requestAnimationFrame(drawWaveform);
  };

  const cleanupSession = (keepIdle = true) => {
    sessionActiveRef.current = false;
    sessionIdRef.current += 1;

    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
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
      void outputCtxRef.current.close();
      outputCtxRef.current = null;
    }

    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {
        // Ignore close errors
      }
      wsRef.current = null;
    }

    preRollChunksRef.current = [];
    turnChunksRef.current = [];
    isSpeechActiveRef.current = false;
    setHasBufferedSpeech(false);

    commitDraftSegment();
    setIsMicPaused(false);
    drawIdleWaveform();
    if (keepIdle) {
      setStatus("idle");
      setStatusNote("");
    }
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    refreshWaveformPalette(false);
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
      observer?.disconnect();
      cleanupSession(false);
    };
  }, []);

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
      setDemoOverride(mod.buildDemoState(mode, direction));
      if (mode === "live") {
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
  }, [direction]);

  const handleStartLive = async () => {
    cleanupSession(false);
    const activeSessionId = sessionIdRef.current;

    setErrorMsg(null);
    setSavedNotice(null);
    setStatus("connecting");
    setStatusNote("Turning on microphone...");

    try {
      sessionActiveRef.current = true;
      preRollChunksRef.current = [];
      turnChunksRef.current = [];
      isSpeechActiveRef.current = false;

      const capture = await startNoiseReducedCapture({
        deviceId: selectedDeviceId || undefined,
        noiseReduction,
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
      captureRef.current = capture;
      void listAudioInputDevices().then(setAudioInputs);

      if (engineModeRef.current === "precision") {
        setStatus("live");
        setStatusNote(
          `Listening in ${LANGUAGES[directionRef.current.source].name} — speak naturally and pause after each sentence.`
        );
      } else {
        const outputCtx = new AudioContext({ sampleRate: 24000 });
        await outputCtx.resume();
        outputCtxRef.current = outputCtx;
        nextStartTimeRef.current = outputCtx.currentTime;

        const wsProtocol = window.location.protocol === "https:" ? "wss:" : "ws:";
        const params = new URLSearchParams({
          sourceLang: direction.source,
          targetLang: direction.target,
          voice,
          glossary: glossary.trim(),
        });
        const ws = new WebSocket(
          `${wsProtocol}//${window.location.host}/api/live-translate?${params.toString()}`
        );
        wsRef.current = ws;

        ws.onmessage = (event) => {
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
          setErrorMsg(
            "Unable to maintain live WebSocket connection with the translation server."
          );
          cleanupSession(false);
          setStatus("error");
        };

        ws.onclose = () => {
          if (timerRef.current !== null && engineModeRef.current === "stream") {
            cleanupSession(false);
            setStatus((prev) => (prev === "error" ? "error" : "idle"));
          }
        };
      }

      elapsedRef.current = 0;
      setElapsedSeconds(0);
      timerRef.current = window.setInterval(() => {
        elapsedRef.current += 1;
        setElapsedSeconds(elapsedRef.current);
        if (elapsedRef.current >= MAX_SESSION_SECONDS) {
          cleanupSession(true);
          setStatusNote("Reached 60-minute limit. Save your conversation below.");
        }
      }, 1000);

      refreshWaveformPalette(false);
      drawWaveform();
    } catch (err) {
      cleanupSession(false);
      setStatus("error");
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Could not start microphone capture for live translation."
      );
    }
  };

  const handleStopLive = () => {
    if (engineModeRef.current === "precision" && turnChunksRef.current.length > 0) {
      flushPrecisionTurn(true);
    }
    cleanupSession(true);
  };

  const handleToggleMute = () => {
    setIsOutputMuted((prev) => {
      const next = !prev;
      if (next) {
        stopScheduledAudio();
      }
      return next;
    });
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
      durationSeconds: Math.max(elapsedSeconds, segments.length * 15),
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
  const viewElapsedSeconds = isDemoActive
    ? demoOverride.elapsedSeconds
    : elapsedSeconds;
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
  const progressPct = Math.min(100, (viewElapsedSeconds / MAX_SESSION_SECONDS) * 100);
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
              <motion.button
                type="button"
                whileTap={{ scale: 0.97 }}
                onClick={handleStartLive}
                className="inline-flex min-h-[60px] items-center justify-center gap-3 rounded-full bg-[#0D5C4B] px-8 py-4 text-lg font-semibold text-white shadow-soft whitespace-nowrap transition-colors hover:bg-[#094538] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D5C4B]"
              >
                <Mic className="h-6 w-6 shrink-0" aria-hidden="true" />
                <span>Start Speaking</span>
              </motion.button>
            ) : (
              <>
                {engineMode === "precision" && (
                  <motion.button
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
                  </motion.button>
                )}

                <motion.button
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
                </motion.button>

                <motion.button
                  type="button"
                  whileTap={{ scale: 0.97 }}
                  onClick={handleStopLive}
                  className="inline-flex min-h-[56px] items-center justify-center gap-2.5 rounded-full bg-[#C92A2A] px-6 py-3.5 text-base font-semibold text-white shadow-soft whitespace-nowrap transition-colors hover:bg-[#A61E1E]"
                >
                  <Square className="h-5 w-5 fill-current" aria-hidden="true" />
                  <span>Stop</span>
                </motion.button>
              </>
            )}

            <button
              type="button"
              onClick={handleToggleMute}
              aria-label={
                isOutputMuted ? "Turn voice sound on" : "Mute voice sound"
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
          </div>
        </div>

        {/* Calm Audio Meter & Settings Toggle */}
        <div className="mt-6 flex flex-col gap-4 border-t border-[#181613]/[0.07] pt-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-1 flex-wrap items-center gap-4">
            <div className="flex items-center gap-3 rounded-2xl bg-[#FAF8F4] px-4 py-2.5 border border-[#181613]/[0.06]">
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
                className="h-7 w-[176px] sm:w-[261px]"
              />
            </div>

            <div className="flex items-center gap-3 text-sm text-[#524E46]">
              <span className="font-mono font-medium tabular-nums text-[#181613]">
                {formatClock(viewElapsedSeconds)}
              </span>
              <div className="h-2 w-24 sm:w-28 overflow-hidden rounded-full bg-[#EFECE4]">
                <div
                  className="h-full rounded-full bg-[#0D5C4B] transition-all duration-300"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
              <span className="text-xs font-medium text-[#635D54]">
                60m max
              </span>
            </div>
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
            <motion.div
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
              </div>
            </motion.div>
          )}
        </AnimatePresence>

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
        className="surface-card rounded-3xl overflow-hidden"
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

        <div className="min-h-[300px] divide-y divide-[#181613]/[0.06]">
          {viewSegments.length === 0 &&
          !viewLiveInputDraft &&
          !viewLiveOutputDraft &&
          !viewIsTranslatingTurn ? (
            <div className="px-6 py-12 sm:px-10 sm:py-14">
              {isRunning ? (
                <div className="mx-auto max-w-xl text-center">
                  <p className="font-editorial text-2xl text-[#181613] sm:text-3xl">
                    {viewIsMicPaused
                      ? "Microphone is paused — tap Resume Mic to continue"
                      : `Listening in ${sourceMeta.name}...`}
                  </p>
                  <p className="mt-2.5 text-base leading-relaxed text-[#524E46]">
                    Speak clearly and pause for one second when you finish a sentence. Your {targetMeta.name} translation will appear here in large print.
                  </p>
                </div>
              ) : (
                <div className="mx-auto max-w-2xl text-center">
                  <p className="font-editorial text-2xl text-[#181613] sm:text-3xl">
                    Your translated words will appear here in large print
                  </p>
                  <div className="mt-6 grid grid-cols-1 gap-3 text-left sm:grid-cols-3">
                    <div className="surface-soft rounded-2xl p-4">
                      <span className="font-mono text-xs font-semibold text-[#0D5C4B]">
                        STEP 1
                      </span>
                      <p className="mt-1 text-base font-semibold text-[#181613]">
                        Pick languages
                      </p>
                      <p className="mt-0.5 text-sm text-[#524E46]">
                        Use the buttons above to choose who speaks first.
                      </p>
                    </div>
                    <div className="surface-soft rounded-2xl p-4">
                      <span className="font-mono text-xs font-semibold text-[#0D5C4B]">
                        STEP 2
                      </span>
                      <p className="mt-1 text-base font-semibold text-[#181613]">
                        Tap Start Speaking
                      </p>
                      <p className="mt-0.5 text-sm text-[#524E46]">
                        Talk normally and pause for one second between sentences.
                      </p>
                    </div>
                    <div className="surface-soft rounded-2xl p-4">
                      <span className="font-mono text-xs font-semibold text-[#0D5C4B]">
                        STEP 3
                      </span>
                      <p className="mt-1 text-base font-semibold text-[#181613]">
                        Read &amp; hear aloud
                      </p>
                      <p className="mt-0.5 text-sm text-[#524E46]">
                        The translation plays clearly and stays on screen to read.
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={onOpenDirectText}
                    className="mt-6 inline-flex min-h-[46px] items-center justify-center rounded-xl border border-[#181613]/12 bg-white px-5 py-2.5 text-sm font-semibold text-[#181613] transition-colors hover:bg-[#F6F3EC]"
                  >
                    Or type text instead
                  </button>
                </div>
              )}
            </div>
          ) : (
            <>
              {viewSegments.map((seg) => (
                <motion.div
                  key={seg.id}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.2 }}
                  className="grid grid-cols-1 gap-5 p-6 md:grid-cols-2"
                >
                  <div className="min-w-0">
                    <div className="mb-1.5 flex items-center gap-2 text-sm text-[#635D54]">
                      <span className="font-mono tabular-nums">
                        {formatClock(seg.offsetSeconds)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-medium">
                        {LANGUAGES[seg.sourceLang].name}
                      </span>
                    </div>
                    <p className="break-words text-lg leading-relaxed text-[#3A3731]">
                      {seg.sourceText}
                    </p>
                  </div>

                  <div className="min-w-0 rounded-2xl bg-[#FAF8F4] p-4 border border-[#0D5C4B]/10">
                    <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-[#0D5C4B]">
                        {LANGUAGES[seg.targetLang].name}
                      </span>
                      <button
                        type="button"
                        disabled={viewReplayingId === seg.id}
                        onClick={() => void handleReplaySegment(seg)}
                        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full bg-white px-3.5 py-1 text-xs font-semibold text-[#0D5C4B] border border-[#0D5C4B]/15 whitespace-nowrap shrink-0 transition-colors hover:bg-[#E8F3EF] disabled:opacity-50"
                      >
                        {viewReplayingId === seg.id ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                            <span>Playing</span>
                          </>
                        ) : (
                          <>
                            <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                            <span>Hear Again</span>
                          </>
                        )}
                      </button>
                    </div>
                    <p className="break-words text-xl sm:text-2xl font-semibold leading-relaxed text-[#181613]">
                      {seg.translatedText}
                    </p>
                    {seg.phoneticGuide && (
                      <p className="mt-2 break-words text-sm text-[#524E46]">
                        {seg.phoneticGuide}
                      </p>
                    )}
                  </div>
                </motion.div>
              ))}

              {viewIsTranslatingTurn && (
                <div className="flex items-center gap-3 bg-[#FAF8F4] px-6 py-5 text-base font-medium text-[#3A3731]">
                  <Loader2
                    className="h-5 w-5 animate-spin text-[#0D5C4B]"
                    aria-hidden="true"
                  />
                  <span>
                    Translating {sourceMeta.name} into {targetMeta.name}...
                  </span>
                </div>
              )}

              {(viewLiveInputDraft || viewLiveOutputDraft) && (
                <div className="grid grid-cols-1 gap-5 bg-[#FAF8F4] p-6 md:grid-cols-2">
                  <div className="min-w-0">
                    <div className="mb-1.5 text-sm font-medium text-[#635D54]">
                      Listening ({sourceMeta.name})...
                    </div>
                    <p className="break-words text-lg leading-relaxed text-[#3A3731]">
                      {viewLiveInputDraft || "..."}
                    </p>
                  </div>
                  <div className="min-w-0">
                    <div className="mb-1.5 text-sm font-semibold text-[#0D5C4B]">
                      Translating ({targetMeta.name})...
                    </div>
                    <p className="break-words text-xl font-semibold leading-relaxed text-[#181613]">
                      {viewLiveOutputDraft || "..."}
                    </p>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </section>
    </div>
  );
}
