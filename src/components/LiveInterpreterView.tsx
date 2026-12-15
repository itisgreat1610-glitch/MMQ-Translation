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
} from "lucide-react";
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
import { LanguagePairBar } from "./LanguagePairBar";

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

const VOICE_OPTIONS = [
  { value: "Kore", label: "Kore (Clear, neutral)" },
  { value: "Puck", label: "Puck (Warm, expressive)" },
  { value: "Zephyr", label: "Zephyr (Calm, steady)" },
  { value: "Charon", label: "Charon (Deep, formal)" },
  { value: "Fenrir", label: "Fenrir (Articulate)" },
  { value: "mirror", label: "Mirror speaker (Stream only)" },
];

const NOISE_OPTIONS: { id: NoiseReductionLevel; label: string }[] = [
  { id: "off", label: "Off" },
  { id: "balanced", label: "Balanced" },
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

  const wsRef = useRef<WebSocket | null>(null);
  const captureRef = useRef<NoiseReducedCapture | null>(null);
  const outputCtxRef = useRef<AudioContext | null>(null);
  const scheduledSourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const nextStartTimeRef = useRef<number>(0);
  const activeHtmlAudioRef = useRef<HTMLAudioElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Refs synced for audio callbacks to avoid stale closures
  const isMicPausedRef = useRef(false);
  const isOutputMutedRef = useRef(false);
  const isSpeakingBackRef = useRef(false);
  const elapsedRef = useRef(0);
  const inputDraftRef = useRef("");
  const outputDraftRef = useRef("");
  const directionRef = useRef(direction);
  const voiceRef = useRef(voice);
  const glossaryRef = useRef(glossary);
  const engineModeRef = useRef<LiveEngineMode>(engineMode);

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
    if (status === "idle" && direction.source === "km") {
      setEngineMode("precision");
    }
  }, [direction, status]);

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
    isSpeakingBackRef.current = false;
  };

  const playPcmChunk = (base64Data: string) => {
    if (isOutputMutedRef.current) return;
    const ctx = outputCtxRef.current;
    if (!ctx) return;

    const pcm16 = base64ToPcm16(base64Data);
    const float32 = pcm16ToFloat32(pcm16);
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

  const playWavReply = (base64Wav: string): Promise<void> => {
    if (isOutputMutedRef.current) return Promise.resolve();
    return new Promise((resolve) => {
      const audio = new Audio(`data:audio/wav;base64,${base64Wav}`);
      activeHtmlAudioRef.current = audio;
      isSpeakingBackRef.current = true;
      const done = () => {
        if (activeHtmlAudioRef.current === audio) {
          activeHtmlAudioRef.current = null;
        }
        window.setTimeout(() => {
          isSpeakingBackRef.current = false;
          resolve();
        }, 250);
      };
      audio.onended = done;
      audio.onerror = done;
      audio.play().catch(done);
    });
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

    pendingQueueRef.current = pendingQueueRef.current.then(async () => {
      if (!sessionActiveRef.current && !force) return;
      setIsTranslatingTurn(true);
      setStatusNote(
        `Translating ${LANGUAGES[dir.source].name} → ${LANGUAGES[dir.target].name}...`
      );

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
            speakOutput: !isOutputMutedRef.current,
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

          if (data.audioBase64 && !isOutputMutedRef.current) {
            setStatusNote(`Speaking ${LANGUAGES[dir.target].name} translation...`);
            await playWavReply(data.audioBase64);
          }
        }

        if (sessionActiveRef.current) {
          setStatusNote(
            `Listening for ${LANGUAGES[dir.source].name} (${LANGUAGES[dir.source].nativeName}) · pause briefly after each phrase`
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

  const drawWaveform = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const width = canvas.width;
    const height = canvas.height;
    ctx.clearRect(0, 0, width, height);

    const analyser = captureRef.current?.analyser;
    const barCount = 48;
    const gap = 3;
    const barWidth = Math.max(2, (width - gap * (barCount - 1)) / barCount);

    let levels: number[] = [];
    if (analyser && !isMicPausedRef.current && !isSpeakingBackRef.current) {
      const data = new Uint8Array(analyser.frequencyBinCount);
      analyser.getByteFrequencyData(data);
      const step = Math.max(1, Math.floor(data.length / barCount));
      for (let i = 0; i < barCount; i++) {
        levels.push(data[i * step] / 255);
      }
    } else {
      levels = Array.from({ length: barCount }, () => 0.06);
    }

    for (let i = 0; i < barCount; i++) {
      const level = Math.max(0.06, levels[i] ?? 0.06);
      const barH = Math.max(3, Math.round(level * (height - 8)));
      const x = i * (barWidth + gap);
      const y = (height - barH) / 2;
      ctx.fillStyle = level > 0.14 ? "#0F766E" : "#CBD5E1";
      ctx.fillRect(x, y, barWidth, barH);
    }

    rafRef.current = requestAnimationFrame(drawWaveform);
  };

  const cleanupSession = (keepIdle = true) => {
    sessionActiveRef.current = false;

    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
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
    if (keepIdle) {
      setStatus("idle");
      setStatusNote("");
    }
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext("2d");
      if (ctx) {
        const width = canvas.width;
        const height = canvas.height;
        const barCount = 48;
        const gap = 3;
        const barWidth = Math.max(2, (width - gap * (barCount - 1)) / barCount);
        ctx.clearRect(0, 0, width, height);
        ctx.fillStyle = "#CBD5E1";
        for (let i = 0; i < barCount; i++) {
          ctx.fillRect(i * (barWidth + gap), height / 2 - 2, barWidth, 4);
        }
      }
    }
    return () => {
      cleanupSession(false);
    };
  }, []);

  const handleStartLive = async () => {
    setErrorMsg(null);
    setSavedNotice(null);
    setStatus("connecting");
    setStatusNote("Initializing microphone and noise reduction...");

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
            isSpeakingBackRef.current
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
                  `Capturing ${LANGUAGES[directionRef.current.source].name} speech...`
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
      // Refresh device labels now that mic permission is granted
      void listAudioInputDevices().then(setAudioInputs);

      if (engineModeRef.current === "precision") {
        setStatus("live");
        setStatusNote(
          `Listening for ${LANGUAGES[directionRef.current.source].name} (${LANGUAGES[directionRef.current.source].nativeName}) · noise reduction ${noiseReduction}`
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
                `Streaming · ${LANGUAGES[directionRef.current.source].name} → ${LANGUAGES[directionRef.current.target].name}`
              );
            } else if (msg.type === "reconnecting") {
              setStatus("reconnecting");
              setStatusNote(
                msg.reason ?? "Refreshing upstream link for 60-minute continuity..."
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
          setStatusNote("Reached 60-minute session cap. Save transcript below.");
        }
      }, 1000);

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

  const handleSaveTranscript = () => {
    if (segments.length === 0) return;
    const now = new Date();
    const session: TranslationSession = {
      id: `session-${Date.now()}`,
      title: `Live ${LANGUAGES[direction.source].name} → ${LANGUAGES[direction.target].name} (${now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })})`,
      mode: "live",
      pairId: direction.pairId,
      sourceLang: direction.source,
      targetLang: direction.target,
      createdAt: now.toISOString(),
      durationSeconds: Math.max(elapsedSeconds, segments.length * 15),
      segments,
    };
    onSaveSession(session);
    setSavedNotice("Saved to Sessions library.");
  };

  const isRunning =
    status === "live" || status === "connecting" || status === "reconnecting";
  const progressPct = Math.min(100, (elapsedSeconds / MAX_SESSION_SECONDS) * 100);

  return (
    <div className="flex flex-col">
      <LanguagePairBar
        direction={direction}
        onSelectPair={onSelectPair}
        onSwap={onSwap}
        disabled={isRunning}
      />

      <div className="mx-auto w-full max-w-6xl space-y-6 p-5 lg:p-6">
        {/* Session Control Panel */}
        <section
          aria-label="Live interpreter controls"
          className="rounded-xl border border-slate-200 bg-white p-5"
        >
          <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
            <div className="max-w-xl space-y-1.5">
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 className="text-lg font-semibold text-slate-900">
                  Real-Time Speech Interpreter
                </h2>
                {status === "live" && (
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#16A34A]">
                    <span
                      className="h-2 w-2 rounded-full bg-[#16A34A]"
                      aria-hidden="true"
                    />
                    {engineMode === "precision"
                      ? "Listening (Precision)"
                      : "Live Stream"}
                  </span>
                )}
                {status === "reconnecting" && (
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#D97706]">
                    <RefreshCw
                      className="h-3.5 w-3.5 animate-spin"
                      aria-hidden="true"
                    />
                    Reconnecting
                  </span>
                )}
              </div>
              <p className="text-sm text-slate-600">
                {engineMode === "precision"
                  ? "Khmer Precision filters room noise, resamples your mic to 16 kHz, transcribes full phrases accurately, and speaks the translation aloud."
                  : "Instant Stream relays noise-filtered 16 kHz audio over WebSocket for sub-second continuous speech-to-speech interpretation."}
              </p>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2.5 sm:flex-nowrap">
              {!isRunning ? (
                <button
                  type="button"
                  onClick={handleStartLive}
                  className="inline-flex items-center gap-2 rounded-lg bg-[#0F766E] px-5 py-2.5 text-sm font-medium text-white whitespace-nowrap shrink-0 transition-colors hover:bg-[#0D625B] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E]"
                >
                  <Mic className="h-4 w-4" aria-hidden="true" />
                  Start Live Session
                </button>
              ) : (
                <>
                  {engineMode === "precision" && (
                    <button
                      type="button"
                      disabled={!hasBufferedSpeech || isTranslatingTurn}
                      onClick={() => flushPrecisionTurn(true)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F766E] px-3.5 py-2.5 text-sm font-medium text-white whitespace-nowrap shrink-0 transition-colors hover:bg-[#0D625B] disabled:opacity-40"
                    >
                      {isTranslatingTurn ? (
                        <>
                          <Loader2
                            className="h-4 w-4 animate-spin"
                            aria-hidden="true"
                          />
                          Translating
                        </>
                      ) : (
                        <>
                          <Send className="h-3.5 w-3.5" aria-hidden="true" />
                          Translate Now
                        </>
                      )}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setIsMicPaused((p) => !p)}
                    className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 whitespace-nowrap shrink-0 transition-colors hover:bg-slate-50"
                  >
                    {isMicPaused ? (
                      <>
                        <Mic
                          className="h-4 w-4 text-[#0F766E]"
                          aria-hidden="true"
                        />
                        Resume Mic
                      </>
                    ) : (
                      <>
                        <MicOff
                          className="h-4 w-4 text-[#D97706]"
                          aria-hidden="true"
                        />
                        Pause Mic
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={handleStopLive}
                    className="inline-flex items-center gap-2 rounded-lg bg-[#DC2626] px-4 py-2.5 text-sm font-medium text-white whitespace-nowrap shrink-0 transition-colors hover:bg-red-700"
                  >
                    <Square
                      className="h-4 w-4 fill-current"
                      aria-hidden="true"
                    />
                    End Session
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={() => setIsOutputMuted((m) => !m)}
                aria-label={
                  isOutputMuted
                    ? "Unmute translated voice"
                    : "Mute translated voice"
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm font-medium text-slate-700 whitespace-nowrap shrink-0 transition-colors hover:bg-slate-50"
              >
                {isOutputMuted ? (
                  <>
                    <VolumeX
                      className="h-4 w-4 text-slate-400"
                      aria-hidden="true"
                    />
                    Voice Muted
                  </>
                ) : (
                  <>
                    <Volume2
                      className="h-4 w-4 text-slate-700"
                      aria-hidden="true"
                    />
                    Voice On
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Row 1: Duration, Engine + Waveform, Noise Reduction */}
          <div className="mt-5 grid grid-cols-1 gap-4 border-t border-slate-100 pt-5 lg:grid-cols-12 lg:items-center">
            <div className="lg:col-span-4">
              <div className="flex items-baseline justify-between text-xs text-slate-500">
                <span>Session duration</span>
                <span className="font-mono tabular-nums text-slate-800">
                  {formatClock(elapsedSeconds)} / 01:00:00
                </span>
              </div>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                <div
                  className="h-full bg-[#0F766E] transition-all duration-300"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
              <p className="mt-1.5 text-xs text-slate-500">
                {statusNote ||
                  "Ready · high-pass + adaptive noise gate · 16 kHz capture"}
              </p>
            </div>

            <div className="flex flex-col items-center justify-center gap-2 lg:col-span-4">
              <div
                role="group"
                aria-label="Live speech engine"
                className="flex w-full items-center gap-1 rounded-lg bg-slate-100 p-0.5"
              >
                <button
                  type="button"
                  disabled={isRunning}
                  aria-pressed={engineMode === "precision"}
                  onClick={() => setEngineMode("precision")}
                  className={`flex-1 rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors disabled:opacity-60 ${
                    engineMode === "precision"
                      ? "bg-white text-slate-900 shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  Khmer Precision
                </button>
                <button
                  type="button"
                  disabled={isRunning}
                  aria-pressed={engineMode === "stream"}
                  onClick={() => setEngineMode("stream")}
                  className={`flex-1 rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors disabled:opacity-60 ${
                    engineMode === "stream"
                      ? "bg-white text-slate-900 shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  Instant Stream
                </button>
              </div>
              <div className="flex w-full items-center justify-center rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5">
                <canvas
                  ref={canvasRef}
                  width={260}
                  height={32}
                  data-testid="live-waveform"
                  aria-label="Microphone audio level waveform"
                  className="h-8 w-full max-w-[260px]"
                />
              </div>
            </div>

            <div className="lg:col-span-4">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-600">
                  Noise Reduction
                </span>
                <span className="text-[11px] text-slate-400">
                  {noiseReduction === "strong"
                    ? "135 Hz HPF + strong gate"
                    : noiseReduction === "balanced"
                      ? "95 Hz HPF + adaptive gate"
                      : "Raw microphone"}
                </span>
              </div>
              <div
                role="group"
                aria-label="Noise reduction level"
                className="mt-1.5 flex items-center gap-1 rounded-lg bg-slate-100 p-0.5"
              >
                {NOISE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={noiseReduction === opt.id}
                    onClick={() => setNoiseReduction(opt.id)}
                    className={`flex-1 rounded-md px-2.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                      noiseReduction === opt.id
                        ? "bg-white text-slate-900 shadow-xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Row 2: Microphone Input (Bluetooth), Voice & Glossary */}
          <div className="mt-4 grid grid-cols-1 gap-3 border-t border-slate-100 pt-4 sm:grid-cols-3">
            <div>
              <label
                htmlFor="live-mic-select"
                className="block text-xs font-medium text-slate-600"
              >
                Microphone Input (Bluetooth / USB)
              </label>
              <select
                id="live-mic-select"
                disabled={isRunning}
                value={selectedDeviceId}
                onChange={(e) => setSelectedDeviceId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-[#0F766E] focus:outline-none disabled:bg-slate-50 disabled:text-slate-500"
              >
                <option value="">System default microphone</option>
                {audioInputs.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label
                htmlFor="live-voice-select"
                className="block text-xs font-medium text-slate-600"
              >
                Interpreter Voice
              </label>
              <select
                id="live-voice-select"
                disabled={isRunning}
                value={voice}
                onChange={(e) => setVoice(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-[#0F766E] focus:outline-none disabled:bg-slate-50 disabled:text-slate-500"
              >
                {VOICE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label
                htmlFor="live-glossary-input"
                className="block text-xs font-medium text-slate-600"
              >
                Domain Glossary (optional)
              </label>
              <input
                id="live-glossary-input"
                type="text"
                disabled={isRunning}
                value={glossary}
                onChange={(e) => setGlossary(e.target.value)}
                placeholder="e.g., Bavet, FOB, SKU-402"
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#0F766E] focus:outline-none disabled:bg-slate-50 disabled:text-slate-500"
              />
            </div>
          </div>

          {errorMsg && (
            <div
              role="alert"
              className="mt-4 flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
            >
              <AlertCircle
                className="mt-0.5 h-4 w-4 shrink-0 text-[#DC2626]"
                aria-hidden="true"
              />
              <div className="flex-1">
                <p className="font-medium">Live session notice</p>
                <p className="mt-0.5 text-xs text-red-700">{errorMsg}</p>
              </div>
            </div>
          )}
        </section>

        {/* Live Bilingual Transcript Stream */}
        <section
          aria-label="Live bilingual transcript"
          className="rounded-xl border border-slate-200 bg-white"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
            <div className="flex items-center gap-2 text-sm">
              <h3 className="font-semibold text-slate-900">
                Bilingual Transcript
              </h3>
              <span className="text-xs text-slate-500 tabular-nums">
                · {segments.length}{" "}
                {segments.length === 1 ? "segment" : "segments"}
              </span>
              {savedNotice && (
                <span className="text-xs font-medium text-[#16A34A]">
                  · {savedNotice}
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={segments.length === 0}
                onClick={handleSaveTranscript}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 whitespace-nowrap shrink-0 transition-colors hover:bg-slate-50 disabled:opacity-40"
              >
                <Save className="h-3.5 w-3.5" aria-hidden="true" />
                Save Session
              </button>
              <button
                type="button"
                disabled={
                  segments.length === 0 && !liveInputDraft && !liveOutputDraft
                }
                onClick={() => {
                  setSegments([]);
                  setLiveInputDraft("");
                  setLiveOutputDraft("");
                  setSavedNotice(null);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 whitespace-nowrap shrink-0 transition-colors hover:bg-slate-50 disabled:opacity-40"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                Clear
              </button>
            </div>
          </div>

          <div className="min-h-[300px] divide-y divide-slate-100">
            {segments.length === 0 &&
            !liveInputDraft &&
            !liveOutputDraft &&
            !isTranslatingTurn ? (
              <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
                <p className="text-sm font-medium text-slate-900">
                  No live captions recorded yet
                </p>
                <p className="mt-1.5 max-w-md text-xs leading-relaxed text-slate-500">
                  Click{" "}
                  <strong className="font-medium text-slate-700">
                    Start Live Session
                  </strong>{" "}
                  and speak naturally in {LANGUAGES[direction.source].name} (
                  {LANGUAGES[direction.source].nativeName}). Pause briefly after
                  each sentence—Khmer Precision suppresses room noise,
                  translates directly into {LANGUAGES[direction.target].name},
                  and speaks it aloud.
                </p>
                <div className="mt-5">
                  <button
                    type="button"
                    onClick={onOpenDirectText}
                    className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50"
                  >
                    Translate Typed Text Instead
                  </button>
                </div>
              </div>
            ) : (
              <>
                {segments.map((seg) => (
                  <div
                    key={seg.id}
                    className="grid grid-cols-1 gap-4 px-5 py-4 md:grid-cols-2"
                  >
                    <div>
                      <div className="mb-1 flex items-center gap-2 text-xs text-slate-500">
                        <span className="font-mono tabular-nums">
                          {formatClock(seg.offsetSeconds)}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{LANGUAGES[seg.sourceLang].name}</span>
                      </div>
                      <p className="text-sm leading-relaxed text-slate-800">
                        {seg.sourceText}
                      </p>
                    </div>
                    <div>
                      <div className="mb-1 flex items-center gap-2 text-xs text-[#0F766E]">
                        <span>{LANGUAGES[seg.targetLang].name} translation</span>
                      </div>
                      <p className="text-sm font-medium leading-relaxed text-slate-900">
                        {seg.translatedText}
                      </p>
                      {seg.phoneticGuide && (
                        <p className="mt-1 text-xs text-slate-500">
                          {seg.phoneticGuide}
                        </p>
                      )}
                    </div>
                  </div>
                ))}

                {isTranslatingTurn && (
                  <div className="flex items-center gap-2.5 bg-slate-50/70 px-5 py-4 text-xs text-slate-600">
                    <Loader2
                      className="h-3.5 w-3.5 animate-spin text-[#0F766E]"
                      aria-hidden="true"
                    />
                    <span>
                      Transcribing {LANGUAGES[direction.source].name} phrase and
                      generating {LANGUAGES[direction.target].name} voice...
                    </span>
                  </div>
                )}

                {(liveInputDraft || liveOutputDraft) && (
                  <div className="grid grid-cols-1 gap-4 bg-slate-50/70 px-5 py-4 md:grid-cols-2">
                    <div>
                      <div className="mb-1 text-xs text-slate-500">
                        Listening ({LANGUAGES[direction.source].name})...
                      </div>
                      <p className="text-sm leading-relaxed text-slate-700">
                        {liveInputDraft || "..."}
                      </p>
                    </div>
                    <div>
                      <div className="mb-1 text-xs text-[#0F766E]">
                        Interpreting ({LANGUAGES[direction.target].name})...
                      </div>
                      <p className="text-sm font-medium leading-relaxed text-slate-900">
                        {liveOutputDraft || "..."}
                      </p>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
