import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Copy,
  Loader2,
  Mic,
  Play,
  Volume2,
} from "lucide-react";
import {
  LANGUAGES,
  type LangCode,
} from "../utils/languagePairs";
import {
  concatFloat32Arrays,
  encodeFloat32ToWavBase64,
  type NoiseReductionLevel,
} from "../utils/audioPcm";
import {
  createTapAudioContext,
  startNoiseReducedCapture,
  type CaptureDiagnosticEvent,
  type NoiseReducedCapture,
} from "../utils/audioCapture";
import {
  getSharedAudioContext,
  playBase64Audio,
  unlockSharedAudioPlayback,
  type ActiveAudioPlayback,
} from "../utils/audioPlayback";
import {
  MIC_CHECK_DURATION_MS,
  createFrameStatsAccumulator,
  formatMicCheckReport,
  generateTestToneWavBase64,
  getMicCheckTargetLang,
  recordFrameStat,
  resolvePlaybackOutcome,
  snapshotFrameStats,
  type MicCheckAudioContextResult,
  type MicCheckEnvironment,
  type MicCheckFramesResult,
  type MicCheckHealthResult,
  type MicCheckPermissionResult,
  type MicCheckPlaybackResult,
  type MicCheckPlaybackWhileMicOnResult,
  type MicCheckReportData,
  type MicCheckTrackResult,
  type MicCheckTranslateResult,
} from "../utils/micCheck";
import { useI18n } from "../i18n/context";

interface MicCheckViewProps {
  initialSourceLang?: LangCode;
  onBack?: () => void;
}

const NOISE_REDUCTION: NoiseReductionLevel = "balanced";
const SPEAK_LANGUAGES: LangCode[] = ["km", "vi", "zh", "en"];
const RESUME_WATCHDOG_MS = 8000;
const PLAYBACK_STALL_MS = 4000;

function readInitialEnvironment(): MicCheckEnvironment {
  const hasNav = typeof navigator !== "undefined";
  const hasWin = typeof window !== "undefined";
  const hasMediaDevices = Boolean(hasNav && navigator.mediaDevices);
  const hasGetUserMedia = Boolean(
    hasNav && typeof navigator.mediaDevices?.getUserMedia === "function"
  );
  const hasAudioContext = typeof AudioContext !== "undefined";

  return {
    userAgent: hasNav ? navigator.userAgent : "unknown",
    isSecureContext: hasWin ? Boolean(window.isSecureContext) : false,
    protocol: hasWin ? window.location.protocol : "unknown",
    hasMediaDevices,
    hasGetUserMedia,
    hasAudioContext,
    permissionQueryState: "checking...",
  };
}

function createInitialHealth(): MicCheckHealthResult {
  return {
    status: "idle",
    httpStatus: null,
    ok: null,
    mode: null,
    apiKeyConfigured: null,
    authEnabled: null,
    translationEnabled: null,
    error: null,
  };
}

function createInitialPermission(): MicCheckPermissionResult {
  return {
    status: "idle",
    errorName: null,
    errorMessage: null,
  };
}

function createInitialTrack(): MicCheckTrackResult {
  return {
    readyState: null,
    muted: null,
    sampleRate: null,
    echoCancellation: null,
    noiseSuppression: null,
    autoGainControl: null,
    channelCount: null,
    events: [],
  };
}

function createInitialAudioContext(): MicCheckAudioContextResult {
  return {
    stateBeforeGetUserMedia: null,
    stateAfterGetUserMedia: null,
    stateAfterResume: null,
    sampleRate: null,
    processorMode: null,
    stateTransitions: [],
    resumeError: null,
  };
}

function createInitialFrames(): MicCheckFramesResult {
  return {
    status: "idle",
    noiseReduction: NOISE_REDUCTION,
    durationMs: 0,
    frameCount: 0,
    allZeroFrames: 0,
    rawPeakRms: 0,
    rawAvgRms: 0,
    processedPeakRms: 0,
    processedAvgRms: 0,
    gateEverOpened: false,
    gateOpenFrames: 0,
    initialThreshold: null,
    finalThreshold: null,
    minThreshold: null,
    maxThreshold: null,
    error: null,
  };
}

function createInitialTranslate(sourceLang: LangCode): MicCheckTranslateResult {
  return {
    status: "idle",
    sourceLang,
    targetLang: getMicCheckTargetLang(sourceLang),
    httpStatus: null,
    hasSpeech: null,
    error: null,
    note: null,
  };
}

function createInitialPlaybackWhileMicOn(): MicCheckPlaybackWhileMicOnResult {
  return {
    status: "idle",
    sharedContextStateBefore: null,
    sharedContextStateAfter: null,
    started: null,
    method: null,
    durationSec: null,
    settled: null,
    elapsedMs: null,
    error: null,
    note: null,
    heardByUser: null,
  };
}

function createInitialPlayback(): MicCheckPlaybackResult {
  return {
    status: "idle",
    sharedContextStateBefore: null,
    sharedContextStateAfterUnlock: null,
    sharedContextStateAfter: null,
    started: null,
    method: null,
    durationSec: null,
    settled: null,
    elapsedMs: null,
    error: null,
    heardByUser: null,
  };
}

function StatusBadge({
  tone,
  label,
}: {
  tone: "idle" | "running" | "ok" | "warn" | "error";
  label: string;
}) {
  const styles = {
    idle: "bg-[#EFECE4] text-[#524E46]",
    running: "bg-[#0D5C4B]/12 text-[#0D5C4B]",
    ok: "bg-[#0D5C4B] text-white",
    warn: "bg-amber-100 text-amber-950",
    error: "bg-red-100 text-red-900",
  }[tone];

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ${styles}`}
    >
      {tone === "running" && (
        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
      )}
      {tone === "ok" && <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />}
      {tone === "error" && <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />}
      <span>{label}</span>
    </span>
  );
}

function rmsToMeterPercent(rms: number): number {
  if (!Number.isFinite(rms) || rms <= 0) return 0;
  // Scale typical speech RMS (0.005..0.15) cleanly across 0..100%
  const scaled = Math.min(1, rms / 0.12);
  return Math.round(Math.pow(scaled, 0.7) * 100);
}

function fmtRms(value: number): string {
  return Number.isFinite(value) ? value.toFixed(4) : "0.0000";
}

function fmtBoolDisplay(
  value: boolean | null,
  yesLabel: string,
  noLabel: string
): string {
  if (value === true) return yesLabel;
  if (value === false) return noLabel;
  return "—";
}

export function MicCheckView({
  initialSourceLang = "km",
  onBack,
}: MicCheckViewProps) {
  const { t, tLang } = useI18n();
  const fmtBool = (val: boolean | null) =>
    fmtBoolDisplay(val, t("micCheck.yes"), t("micCheck.no"));
  const [sourceLang, setSourceLang] = useState<LangCode>(initialSourceLang);
  const [environment, setEnvironment] = useState<MicCheckEnvironment>(
    readInitialEnvironment
  );
  const [health, setHealth] = useState<MicCheckHealthResult>(createInitialHealth);
  const [permission, setPermission] = useState<MicCheckPermissionResult>(
    createInitialPermission
  );
  const [track, setTrack] = useState<MicCheckTrackResult>(createInitialTrack);
  const [audioContext, setAudioContext] = useState<MicCheckAudioContextResult>(
    createInitialAudioContext
  );
  const [frames, setFrames] = useState<MicCheckFramesResult>(createInitialFrames);
  const [translateAudio, setTranslateAudio] = useState<MicCheckTranslateResult>(
    () => createInitialTranslate(initialSourceLang)
  );
  const [playbackWhileMicOn, setPlaybackWhileMicOn] =
    useState<MicCheckPlaybackWhileMicOnResult>(createInitialPlaybackWhileMicOn);
  const [playback, setPlayback] = useState<MicCheckPlaybackResult>(
    createInitialPlayback
  );

  const [isRunningCheck, setIsRunningCheck] = useState(false);
  const [remainingMs, setRemainingMs] = useState<number>(0);
  const [hasPlayedTestSound, setHasPlayedTestSound] = useState(false);
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">("idle");
  const [reportTimestamp, setReportTimestamp] = useState<string>(() =>
    new Date().toISOString()
  );

  const isMountedRef = useRef(true);
  const runIdRef = useRef(0);
  const isCollectingFramesRef = useRef(false);
  const captureRef = useRef<NoiseReducedCapture | null>(null);
  const cleanupListenersRef = useRef<(() => void) | null>(null);
  const recordTimerRef = useRef<number | null>(null);
  const uiPollTimerRef = useRef<number | null>(null);
  const watchdogTimerRef = useRef<number | null>(null);
  const inMicPlaybackStallTimerRef = useRef<number | null>(null);
  const playbackStallTimerRef = useRef<number | null>(null);
  const meterRafRef = useRef<number | null>(null);
  const activeInMicPlaybackRef = useRef<ActiveAudioPlayback | null>(null);
  const activePlaybackRef = useRef<ActiveAudioPlayback | null>(null);
  const healthAbortRef = useRef<AbortController | null>(null);
  const translateAbortRef = useRef<AbortController | null>(null);

  // Non-reactive per-frame refs (prevents React re-renders on every audio frame)
  const frameStatsAccRef = useRef(createFrameStatsAccumulator());
  const recordedChunksRef = useRef<Float32Array[]>([]);
  const latestRawRmsRef = useRef<number>(0);
  const latestGateOpenRef = useRef<boolean>(false);
  const latestThresholdRef = useRef<number>(0.0152);
  const recordStartedAtRef = useRef<number>(0);

  // Imperative DOM refs for the live level meter
  const meterFillRef = useRef<HTMLDivElement | null>(null);
  const meterThresholdRef = useRef<HTMLDivElement | null>(null);
  const meterLabelRef = useRef<HTMLSpanElement | null>(null);

  const stopRecordingMeter = useCallback(() => {
    isCollectingFramesRef.current = false;
    if (uiPollTimerRef.current !== null) {
      window.clearInterval(uiPollTimerRef.current);
      uiPollTimerRef.current = null;
    }
    if (meterRafRef.current !== null) {
      cancelAnimationFrame(meterRafRef.current);
      meterRafRef.current = null;
    }
    if (meterFillRef.current) {
      meterFillRef.current.style.width = "0%";
    }
    if (meterLabelRef.current) {
      meterLabelRef.current.textContent = "0.0000";
    }
  }, []);

  const clearTimersAndCapture = useCallback(() => {
    stopRecordingMeter();
    if (recordTimerRef.current !== null) {
      window.clearTimeout(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    if (watchdogTimerRef.current !== null) {
      window.clearTimeout(watchdogTimerRef.current);
      watchdogTimerRef.current = null;
    }
    if (inMicPlaybackStallTimerRef.current !== null) {
      window.clearTimeout(inMicPlaybackStallTimerRef.current);
      inMicPlaybackStallTimerRef.current = null;
    }
    if (activeInMicPlaybackRef.current) {
      activeInMicPlaybackRef.current.cancel();
      activeInMicPlaybackRef.current = null;
    }
    if (cleanupListenersRef.current) {
      cleanupListenersRef.current();
      cleanupListenersRef.current = null;
    }
    if (captureRef.current) {
      captureRef.current.stop();
      captureRef.current = null;
    }
  }, [stopRecordingMeter]);

  // Query Permissions API on mount (best-effort; Safari may not support "microphone")
  useEffect(() => {
    isMountedRef.current = true;
    let cancelled = false;

    const queryPerm = async () => {
      if (
        typeof navigator === "undefined" ||
        !navigator.permissions?.query
      ) {
        if (!cancelled && isMountedRef.current) {
          setEnvironment((prev) => ({
            ...prev,
            permissionQueryState: "unsupported",
          }));
        }
        return;
      }
      try {
        const result = await navigator.permissions.query({
          name: "microphone" as PermissionName,
        });
        if (!cancelled && isMountedRef.current) {
          setEnvironment((prev) => ({
            ...prev,
            permissionQueryState: result.state,
          }));
        }
      } catch (err) {
        if (!cancelled && isMountedRef.current) {
          const msg =
            err instanceof Error ? `${err.name}: ${err.message}` : "unsupported";
          setEnvironment((prev) => ({
            ...prev,
            permissionQueryState: msg,
          }));
        }
      }
    };

    void queryPerm();

    return () => {
      cancelled = true;
      isMountedRef.current = false;
      runIdRef.current += 1;
      clearTimersAndCapture();
      healthAbortRef.current?.abort();
      translateAbortRef.current?.abort();
      if (playbackStallTimerRef.current !== null) {
        window.clearTimeout(playbackStallTimerRef.current);
        playbackStallTimerRef.current = null;
      }
      activePlaybackRef.current?.cancel();
      activePlaybackRef.current = null;
    };
  }, [clearTimersAndCapture]);

  const startMeterLoop = useCallback(() => {
    if (meterRafRef.current !== null) {
      cancelAnimationFrame(meterRafRef.current);
    }
    const tick = () => {
      if (!isMountedRef.current || !captureRef.current) {
        meterRafRef.current = null;
        return;
      }
      const rawRms = latestRawRmsRef.current;
      const threshold = latestThresholdRef.current;
      const gateOpen = latestGateOpenRef.current;

      const pct = rmsToMeterPercent(rawRms);
      const threshPct = rmsToMeterPercent(threshold);

      if (meterFillRef.current) {
        meterFillRef.current.style.width = `${pct}%`;
        meterFillRef.current.style.backgroundColor = gateOpen
          ? "#0D5C4B"
          : "#B45309";
      }
      if (meterThresholdRef.current) {
        meterThresholdRef.current.style.left = `${Math.min(98, Math.max(2, threshPct))}%`;
      }
      if (meterLabelRef.current) {
        meterLabelRef.current.textContent = fmtRms(rawRms);
      }

      meterRafRef.current = requestAnimationFrame(tick);
    };
    meterRafRef.current = requestAnimationFrame(tick);
  }, []);

  const runHealthCheck = useCallback(async (runId: number) => {
    healthAbortRef.current?.abort();
    const controller = new AbortController();
    healthAbortRef.current = controller;

    if (isMountedRef.current && runId === runIdRef.current) {
      setHealth({
        ...createInitialHealth(),
        status: "running",
      });
    }

    try {
      const res = await fetch("/api/health", {
        method: "GET",
        signal: controller.signal,
      });
      const text = await res.text();
      let parsed: Record<string, unknown> | null = null;
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        parsed = null;
      }

      if (!isMountedRef.current || runId !== runIdRef.current) return;

      if (!res.ok) {
        setHealth({
          status: "error",
          httpStatus: res.status,
          ok: false,
          mode: typeof parsed?.mode === "string" ? parsed.mode : null,
          apiKeyConfigured:
            typeof parsed?.apiKeyConfigured === "boolean"
              ? parsed.apiKeyConfigured
              : null,
          authEnabled:
            typeof parsed?.authEnabled === "boolean" ? parsed.authEnabled : null,
          translationEnabled:
            typeof parsed?.translationEnabled === "boolean"
              ? parsed.translationEnabled
              : null,
          error:
            typeof parsed?.error === "string"
              ? parsed.error
              : `HTTP ${res.status}`,
        });
        return;
      }

      setHealth({
        status: "ok",
        httpStatus: res.status,
        ok: typeof parsed?.ok === "boolean" ? parsed.ok : true,
        mode: typeof parsed?.mode === "string" ? parsed.mode : null,
        apiKeyConfigured:
          typeof parsed?.apiKeyConfigured === "boolean"
            ? parsed.apiKeyConfigured
            : null,
        authEnabled:
          typeof parsed?.authEnabled === "boolean" ? parsed.authEnabled : null,
        translationEnabled:
          typeof parsed?.translationEnabled === "boolean"
            ? parsed.translationEnabled
            : null,
        error: null,
      });
    } catch (err) {
      if (
        controller.signal.aborted ||
        !isMountedRef.current ||
        runId !== runIdRef.current
      ) {
        return;
      }
      setHealth({
        ...createInitialHealth(),
        status: "error",
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }, []);

  const sendRecordedAudio = useCallback(
    async (runId: number, spokenLang: LangCode, chunks: Float32Array[]) => {
      const targetLang = getMicCheckTargetLang(spokenLang);

      if (chunks.length === 0) {
        if (isMountedRef.current && runId === runIdRef.current) {
          setTranslateAudio({
            status: "skipped",
            sourceLang: spokenLang,
            targetLang,
            httpStatus: null,
            hasSpeech: null,
            error: null,
            note: "Skipped because no audio frames were captured.",
          });
        }
        return;
      }

      translateAbortRef.current?.abort();
      const controller = new AbortController();
      translateAbortRef.current = controller;

      if (isMountedRef.current && runId === runIdRef.current) {
        setTranslateAudio({
          status: "running",
          sourceLang: spokenLang,
          targetLang,
          httpStatus: null,
          hasSpeech: null,
          error: null,
          note: "Sending recorded 16 kHz WAV clip...",
        });
      }

      try {
        const merged = concatFloat32Arrays(chunks);
        const wavBase64 = encodeFloat32ToWavBase64(merged, 16000);

        const res = await fetch("/api/translate-audio", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            audioBase64: wavBase64,
            mimeType: "audio/wav",
            sourceLang: spokenLang,
            targetLang,
            glossary: "",
            recentContext: [],
            speakOutput: false,
            voiceName: "Kore",
          }),
        });

        const rawText = await res.text();
        let data: {
          hasSpeech?: boolean;
          error?: string;
        } = {};
        try {
          data = JSON.parse(rawText) as { hasSpeech?: boolean; error?: string };
        } catch {
          data = {};
        }

        if (!isMountedRef.current || runId !== runIdRef.current) return;

        if (!res.ok) {
          setTranslateAudio({
            status: "error",
            sourceLang: spokenLang,
            targetLang,
            httpStatus: res.status,
            hasSpeech:
              typeof data.hasSpeech === "boolean" ? data.hasSpeech : null,
            error:
              typeof data.error === "string" && data.error.trim()
                ? data.error.trim()
                : rawText.slice(0, 200) || `Request failed with HTTP ${res.status}`,
            note: null,
          });
          return;
        }

        setTranslateAudio({
          status: "done",
          sourceLang: spokenLang,
          targetLang,
          httpStatus: res.status,
          hasSpeech:
            typeof data.hasSpeech === "boolean" ? data.hasSpeech : null,
          error: null,
          note: data.hasSpeech
            ? "Server detected speech and returned a translation."
            : "Server responded OK, but reported hasSpeech: false (no speech detected).",
        });
      } catch (err) {
        if (
          controller.signal.aborted ||
          !isMountedRef.current ||
          runId !== runIdRef.current
        ) {
          return;
        }
        setTranslateAudio({
          status: "error",
          sourceLang: spokenLang,
          targetLang,
          httpStatus: null,
          hasSpeech: null,
          error: err instanceof Error ? err.message : String(err),
          note: null,
        });
      }
    },
    []
  );

  const handleRunMicCheck = () => {
    // 1. ALL audio setup starts synchronously inside this tap gesture,
    // matching LiveInterpreterView.handleStartLive exactly.
    unlockSharedAudioPlayback();

    const runId = ++runIdRef.current;
    clearTimersAndCapture();
    healthAbortRef.current?.abort();
    translateAbortRef.current?.abort();

    const spokenLang = sourceLang;
    const nowIso = new Date().toISOString();
    setReportTimestamp(nowIso);
    setCopyStatus("idle");
    setIsRunningCheck(true);
    setRemainingMs(MIC_CHECK_DURATION_MS);

    let captureCtx: AudioContext | undefined;
    let initialCtxState: string = "unavailable";
    let initialCtxRate: number | null = null;
    try {
      captureCtx = createTapAudioContext();
      if (captureCtx) {
        initialCtxState = captureCtx.state;
        initialCtxRate = captureCtx.sampleRate;
      }
    } catch (err) {
      initialCtxState =
        err instanceof Error ? `error (${err.name})` : "error";
    }

    // Reset step states
    frameStatsAccRef.current = createFrameStatsAccumulator();
    recordedChunksRef.current = [];
    latestRawRmsRef.current = 0;
    latestGateOpenRef.current = false;
    latestThresholdRef.current = 0.0152;

    setPermission({
      status: "running",
      errorName: null,
      errorMessage: null,
    });
    setTrack(createInitialTrack());
    setAudioContext({
      stateBeforeGetUserMedia: initialCtxState,
      stateAfterGetUserMedia: null,
      stateAfterResume: null,
      sampleRate: initialCtxRate,
      stateTransitions: [],
      resumeError: null,
    });
    setFrames({
      ...createInitialFrames(),
      status: "idle",
    });
    setTranslateAudio(createInitialTranslate(spokenLang));
    setPlaybackWhileMicOn(createInitialPlaybackWhileMicOn());

    // Fire /api/health in parallel (never awaited before getUserMedia!)
    const healthPromise = runHealthCheck(runId);

    // Watchdog in case Safari hangs indefinitely on AudioContext.resume()
    const clearWatchdog = () => {
      if (watchdogTimerRef.current !== null) {
        window.clearTimeout(watchdogTimerRef.current);
        watchdogTimerRef.current = null;
      }
    };

    const handleDiagnostics = (event: CaptureDiagnosticEvent) => {
      if (!isMountedRef.current || runId !== runIdRef.current) return;

      if (event.stage === "before-getUserMedia") {
        setAudioContext((prev) => ({
          ...prev,
          stateBeforeGetUserMedia:
            prev.stateBeforeGetUserMedia ?? event.contextState,
          sampleRate: event.sampleRate ?? prev.sampleRate,
        }));
      } else if (event.stage === "getUserMedia-error") {
        const stateAtError = event.contextState;
        setPermission({
          status: "error",
          errorName: event.errorName ?? "Error",
          errorMessage: event.errorMessage ?? "Microphone request failed.",
        });
        setAudioContext((prev) => ({
          ...prev,
          stateAfterGetUserMedia: stateAtError,
          stateAfterResume: "skipped (getUserMedia failed)",
        }));
      } else if (event.stage === "after-getUserMedia") {
        setPermission({
          status: "granted",
          errorName: null,
          errorMessage: null,
        });
        setAudioContext((prev) => ({
          ...prev,
          stateAfterGetUserMedia: event.contextState,
          sampleRate: event.sampleRate ?? prev.sampleRate,
        }));
        clearWatchdog();
        watchdogTimerRef.current = window.setTimeout(() => {
          if (!isMountedRef.current || runId !== runIdRef.current) return;
          setAudioContext((prev) => ({
            ...prev,
            stateAfterResume:
              prev.stateAfterResume ??
              `stalled (still ${captureCtx?.state ?? "unknown"} after ${RESUME_WATCHDOG_MS / 1000}s)`,
            resumeError:
              prev.resumeError ??
              `AudioContext.resume() did not resolve within ${RESUME_WATCHDOG_MS / 1000}s.`,
          }));
          setFrames((prev) => ({
            ...prev,
            status: "error",
            error: "Capture stalled waiting for AudioContext.resume().",
          }));
          setTranslateAudio({
            status: "skipped",
            sourceLang: spokenLang,
            targetLang: getMicCheckTargetLang(spokenLang),
            httpStatus: null,
            hasSpeech: null,
            error: null,
            note: "Skipped because AudioContext.resume() stalled.",
          });
          setPlaybackWhileMicOn({
            ...createInitialPlaybackWhileMicOn(),
            status: "skipped",
            note: "Skipped because AudioContext.resume() stalled.",
          });
          setIsRunningCheck(false);
        }, RESUME_WATCHDOG_MS);
      } else if (event.stage === "after-resume") {
        clearWatchdog();
        setAudioContext((prev) => ({
          ...prev,
          stateAfterResume: event.contextState,
          sampleRate: event.sampleRate ?? prev.sampleRate,
        }));
      } else if (event.stage === "resume-error") {
        clearWatchdog();
        const errText = [event.errorName, event.errorMessage]
          .filter(Boolean)
          .join(": ");
        setAudioContext((prev) => ({
          ...prev,
          stateAfterResume: event.contextState,
          sampleRate: event.sampleRate ?? prev.sampleRate,
          resumeError: errText || "AudioContext.resume() failed.",
        }));
      } else if (event.stage === "processor-ready") {
        setAudioContext((prev) => ({
          ...prev,
          processorMode: event.processorMode ?? prev.processorMode ?? null,
        }));
      }
    };

    // Plays the test chime with playBase64Audio outside a tap while capture is still open.
    // Always stops capture in finally, including on error or timeout.
    const runPlaybackWhileMicOn = async () => {
      const stateBefore = getSharedAudioContext()?.state ?? "not-created";
      const startedAt = Date.now();
      let started = false;
      let detectedMethod: "web-audio" | "html-audio" | null = null;
      let detectedDuration: number | null = null;
      let playbackError: string | null = null;
      let timedOut = false;

      if (isMountedRef.current && runId === runIdRef.current) {
        setPlaybackWhileMicOn({
          status: "playing",
          sharedContextStateBefore: stateBefore,
          sharedContextStateAfter: null,
          started: false,
          method: null,
          durationSec: null,
          settled: false,
          elapsedMs: null,
          error: null,
          note: "Playing chime while microphone is still open (no new tap)...",
          heardByUser: null,
        });
      }

      try {
        const toneBase64 = generateTestToneWavBase64(16000);
        const active = playBase64Audio({
          audioBase64: toneBase64,
          mimeType: "audio/wav",
          playbackRate: 1.0,
          onStart: (audioEl, durationSec) => {
            started = true;
            detectedMethod = audioEl === null ? "web-audio" : "html-audio";
            detectedDuration = Number.isFinite(durationSec) ? durationSec : null;
            if (isMountedRef.current && runId === runIdRef.current) {
              setPlaybackWhileMicOn((prev) => ({
                ...prev,
                started: true,
                method: detectedMethod,
                durationSec: detectedDuration,
              }));
            }
          },
          onError: (reason) => {
            playbackError = reason;
          },
        });
        activeInMicPlaybackRef.current = active;

        inMicPlaybackStallTimerRef.current = window.setTimeout(() => {
          if (activeInMicPlaybackRef.current !== active) return;
          timedOut = true;
          const ctxState = getSharedAudioContext()?.state ?? "unknown";
          playbackError = `Playback did not finish within ${PLAYBACK_STALL_MS / 1000}s (shared AudioContext state: ${ctxState}).`;
          active.cancel();
        }, PLAYBACK_STALL_MS);

        await active.finished;

        if (inMicPlaybackStallTimerRef.current !== null) {
          window.clearTimeout(inMicPlaybackStallTimerRef.current);
          inMicPlaybackStallTimerRef.current = null;
        }
        if (activeInMicPlaybackRef.current === active) {
          activeInMicPlaybackRef.current = null;
        }
      } catch (err) {
        playbackError =
          playbackError ?? (err instanceof Error ? err.message : String(err));
      } finally {
        // Always stop the microphone capture after the in-mic playback test,
        // including on error or timeout.
        clearTimersAndCapture();
      }

      if (!isMountedRef.current || runId !== runIdRef.current) return;

      const elapsedMs = Date.now() - startedAt;
      const stateAfter = getSharedAudioContext()?.state ?? "not-created";
      const outcome = resolvePlaybackOutcome({
        started,
        method: detectedMethod,
        durationSec: detectedDuration,
        error: playbackError,
        timedOut,
        elapsedMs,
      });

      setPlaybackWhileMicOn((prev) => ({
        ...prev,
        status: outcome.status,
        sharedContextStateBefore: stateBefore,
        sharedContextStateAfter: stateAfter,
        started: outcome.started,
        method: outcome.method,
        durationSec: outcome.durationSec,
        settled: outcome.settled,
        elapsedMs: outcome.elapsedMs,
        error: outcome.error,
        note: null,
      }));
    };

    // Start the exact Speak & Listen capture path inside the tap handler
    void (async () => {
      try {
        isCollectingFramesRef.current = true;
        const capture = await startNoiseReducedCapture({
          noiseReduction: NOISE_REDUCTION,
          context: captureCtx,
          requireRunningContext: false,
          onDiagnostics: handleDiagnostics,
          onAudioFrame: (frame) => {
            if (runId !== runIdRef.current || !isCollectingFramesRef.current) {
              return;
            }
            recordFrameStat(frameStatsAccRef.current, frame);
            recordedChunksRef.current.push(frame.processed);
            latestRawRmsRef.current = frame.rawRms;
            latestGateOpenRef.current = frame.gateOpen;
            latestThresholdRef.current = frame.threshold;
          },
        });

        clearWatchdog();

        if (!isMountedRef.current || runId !== runIdRef.current) {
          capture.stop();
          return;
        }

        captureRef.current = capture;

        // Inspect audio track state & settings
        const audioTrack = capture.stream.getAudioTracks()[0] ?? null;
        const settings = audioTrack?.getSettings?.() ?? {};
        const trackEvents: string[] = [];

        setTrack({
          readyState: audioTrack ? audioTrack.readyState : "no audio track",
          muted: audioTrack ? Boolean(audioTrack.muted) : null,
          sampleRate:
            typeof settings.sampleRate === "number" ? settings.sampleRate : null,
          echoCancellation:
            typeof settings.echoCancellation === "boolean"
              ? settings.echoCancellation
              : null,
          noiseSuppression:
            typeof settings.noiseSuppression === "boolean"
              ? settings.noiseSuppression
              : null,
          autoGainControl:
            typeof settings.autoGainControl === "boolean"
              ? settings.autoGainControl
              : null,
          channelCount:
            typeof settings.channelCount === "number"
              ? settings.channelCount
              : null,
          events: [],
        });

        const stateTransitions: string[] = [];
        const onContextStateChange = () => {
          if (!isMountedRef.current || runId !== runIdRef.current) return;
          stateTransitions.push(capture.context.state);
          setAudioContext((prev) => ({
            ...prev,
            stateTransitions: [...stateTransitions],
          }));
        };

        const onTrackMute = () => {
          if (!isMountedRef.current || runId !== runIdRef.current) return;
          trackEvents.push("mute");
          setTrack((prev) => ({
            ...prev,
            muted: true,
            events: [...trackEvents],
          }));
        };
        const onTrackUnmute = () => {
          if (!isMountedRef.current || runId !== runIdRef.current) return;
          trackEvents.push("unmute");
          setTrack((prev) => ({
            ...prev,
            muted: false,
            events: [...trackEvents],
          }));
        };
        const onTrackEnded = () => {
          if (!isMountedRef.current || runId !== runIdRef.current) return;
          trackEvents.push("ended");
          setTrack((prev) => ({
            ...prev,
            readyState: "ended",
            events: [...trackEvents],
          }));
        };

        capture.context.addEventListener?.("statechange", onContextStateChange);
        audioTrack?.addEventListener?.("mute", onTrackMute);
        audioTrack?.addEventListener?.("unmute", onTrackUnmute);
        audioTrack?.addEventListener?.("ended", onTrackEnded);

        cleanupListenersRef.current = () => {
          capture.context.removeEventListener?.(
            "statechange",
            onContextStateChange
          );
          audioTrack?.removeEventListener?.("mute", onTrackMute);
          audioTrack?.removeEventListener?.("unmute", onTrackUnmute);
          audioTrack?.removeEventListener?.("ended", onTrackEnded);
        };

        recordStartedAtRef.current = Date.now();
        setFrames({
          ...createInitialFrames(),
          status: "recording",
        });

        startMeterLoop();

        // Update UI summary numbers every 200ms (never per audio frame!)
        uiPollTimerRef.current = window.setInterval(() => {
          if (!isMountedRef.current || runId !== runIdRef.current) return;
          const elapsed = Date.now() - recordStartedAtRef.current;
          setRemainingMs(Math.max(0, MIC_CHECK_DURATION_MS - elapsed));
          const snap = snapshotFrameStats(frameStatsAccRef.current);
          setFrames((prev) => ({
            ...prev,
            ...snap,
            durationMs: elapsed,
          }));
        }, 200);

        // After ~5 seconds: freeze recorded audio & stats, play chime while mic is still open,
        // then always stop capture and upload the recorded clip to /api/translate-audio.
        recordTimerRef.current = window.setTimeout(() => {
          recordTimerRef.current = null;
          if (!isMountedRef.current || runId !== runIdRef.current) {
            clearTimersAndCapture();
            return;
          }
          const elapsed = Date.now() - recordStartedAtRef.current;

          // Stop collecting frames immediately so the test chime never enters
          // the recorded audio buffer or frame statistics.
          stopRecordingMeter();
          const chunks = recordedChunksRef.current.slice();
          const finalSnap = snapshotFrameStats(frameStatsAccRef.current);

          setRemainingMs(0);
          setFrames({
            status: finalSnap.frameCount > 0 ? "done" : "error",
            noiseReduction: NOISE_REDUCTION,
            durationMs: elapsed,
            ...finalSnap,
            error:
              finalSnap.frameCount === 0
                ? "0 audio frames received during the 5-second recording."
                : null,
          });

          const uploadPromise = sendRecordedAudio(runId, spokenLang, chunks);
          const inMicPlaybackPromise = runPlaybackWhileMicOn();

          void Promise.allSettled([
            inMicPlaybackPromise,
            uploadPromise,
            healthPromise,
          ]).finally(() => {
            if (isMountedRef.current && runId === runIdRef.current) {
              setIsRunningCheck(false);
            }
          });
        }, MIC_CHECK_DURATION_MS);
      } catch (err) {
        clearWatchdog();
        isCollectingFramesRef.current = false;
        if (captureCtx && captureCtx.state !== "closed") {
          void captureCtx.close().catch(() => {});
        }
        if (!isMountedRef.current || runId !== runIdRef.current) return;

        const errName =
          err instanceof Error
            ? err.name
            : typeof err === "object" && err !== null && "name" in err
              ? String((err as { name?: unknown }).name)
              : "Error";
        const errMessage = err instanceof Error ? err.message : String(err);

        setPermission((prev) =>
          prev.status === "granted"
            ? prev
            : {
                status: "error",
                errorName: errName,
                errorMessage: errMessage,
              }
        );
        setFrames({
          ...createInitialFrames(),
          status: "skipped",
          error: `Recording did not start (${errName}: ${errMessage})`,
        });
        setTranslateAudio({
          status: "skipped",
          sourceLang: spokenLang,
          targetLang: getMicCheckTargetLang(spokenLang),
          httpStatus: null,
          hasSpeech: null,
          error: null,
          note: "Skipped because microphone capture failed.",
        });
        setPlaybackWhileMicOn({
          ...createInitialPlaybackWhileMicOn(),
          status: "skipped",
          note: "Skipped because microphone capture failed.",
        });
        setRemainingMs(0);

        await healthPromise;
        if (isMountedRef.current && runId === runIdRef.current) {
          setIsRunningCheck(false);
        }
      }
    })();
  };

  const handlePlayTestSound = () => {
    // Synchronously unlock playback inside tap gesture (exact Speak & Listen path)
    const stateBefore = getSharedAudioContext()?.state ?? "not-created";
    const unlockedCtx = unlockSharedAudioPlayback();
    const stateAfterUnlock = unlockedCtx?.state ?? "unavailable";

    if (playbackStallTimerRef.current !== null) {
      window.clearTimeout(playbackStallTimerRef.current);
      playbackStallTimerRef.current = null;
    }
    if (activePlaybackRef.current) {
      activePlaybackRef.current.cancel();
      activePlaybackRef.current = null;
    }

    setHasPlayedTestSound(true);
    setCopyStatus("idle");
    const startedAt = Date.now();
    let started = false;
    let timedOut = false;
    let playbackError: string | null = null;
    let detectedMethod: "web-audio" | "html-audio" | null = null;
    let detectedDuration: number | null = null;

    setPlayback({
      status: "playing",
      sharedContextStateBefore: stateBefore,
      sharedContextStateAfterUnlock: stateAfterUnlock,
      sharedContextStateAfter: null,
      started: false,
      method: null,
      durationSec: null,
      settled: false,
      elapsedMs: null,
      error: null,
      heardByUser: null,
    });

    const toneBase64 = generateTestToneWavBase64(16000);
    const active = playBase64Audio({
      audioBase64: toneBase64,
      mimeType: "audio/wav",
      playbackRate: 1.0,
      onStart: (audioEl, durationSec) => {
        started = true;
        detectedMethod = audioEl === null ? "web-audio" : "html-audio";
        detectedDuration = Number.isFinite(durationSec) ? durationSec : null;
        if (isMountedRef.current) {
          setPlayback((prev) => ({
            ...prev,
            started: true,
            method: detectedMethod,
            durationSec: detectedDuration,
          }));
        }
      },
      onError: (reason) => {
        playbackError = reason;
      },
    });
    activePlaybackRef.current = active;

    // Detect stalled playback (e.g. if Safari leaves playBase64Audio unsettled)
    playbackStallTimerRef.current = window.setTimeout(() => {
      if (activePlaybackRef.current !== active) return;
      timedOut = true;
      const ctxState = getSharedAudioContext()?.state ?? "unknown";
      playbackError = `Playback did not finish within ${PLAYBACK_STALL_MS / 1000}s (shared AudioContext state: ${ctxState}).`;
      active.cancel();
    }, PLAYBACK_STALL_MS);

    void active.finished.then(() => {
      if (playbackStallTimerRef.current !== null) {
        window.clearTimeout(playbackStallTimerRef.current);
        playbackStallTimerRef.current = null;
      }
      if (activePlaybackRef.current === active) {
        activePlaybackRef.current = null;
      }
      if (!isMountedRef.current) return;
      const elapsedMs = Date.now() - startedAt;
      const stateAfter = getSharedAudioContext()?.state ?? "not-created";
      const outcome = resolvePlaybackOutcome({
        started,
        method: detectedMethod,
        durationSec: detectedDuration,
        error: playbackError,
        timedOut,
        elapsedMs,
      });

      setPlayback((prev) => ({
        ...prev,
        status: outcome.status,
        sharedContextStateAfter: stateAfter,
        started: outcome.started,
        method: outcome.method,
        durationSec: outcome.durationSec,
        settled: outcome.settled,
        elapsedMs: outcome.elapsedMs,
        error: outcome.error,
      }));
    });
  };

  const reportData: MicCheckReportData = useMemo(
    () => ({
      timestamp: reportTimestamp,
      environment,
      health,
      permission,
      track,
      audioContext,
      frames,
      translateAudio,
      playbackWhileMicOn,
      playback,
    }),
    [
      reportTimestamp,
      environment,
      health,
      permission,
      track,
      audioContext,
      frames,
      translateAudio,
      playbackWhileMicOn,
      playback,
    ]
  );

  const plainTextReport = useMemo(
    () => formatMicCheckReport(reportData),
    [reportData]
  );

  const handleCopyReport = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(plainTextReport);
        if (isMountedRef.current) {
          setCopyStatus("copied");
        }
        return;
      }
      throw new Error("Clipboard API unavailable");
    } catch {
      // Fallback for Safari/non-focused/HTTP contexts
      try {
        const textarea = document.createElement("textarea");
        textarea.value = plainTextReport;
        textarea.setAttribute("readonly", "");
        textarea.style.position = "fixed";
        textarea.style.opacity = "0";
        document.body.appendChild(textarea);
        textarea.select();
        const ok = document.execCommand("copy");
        document.body.removeChild(textarea);
        if (isMountedRef.current) {
          setCopyStatus(ok ? "copied" : "failed");
        }
      } catch {
        if (isMountedRef.current) {
          setCopyStatus("failed");
        }
      }
    }
  };

  const targetLang = getMicCheckTargetLang(sourceLang);

  return (
    <div className="space-y-6 pb-8" data-testid="mic-check-view">
      {/* Header & Main Run Card */}
      <section className="surface-card rounded-[28px] p-5 sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {onBack ? (
            <button
              type="button"
              onClick={onBack}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-full border border-[#181613]/12 bg-[#FAF8F4] px-4 py-2 text-sm font-semibold text-[#181613] transition-colors hover:bg-[#EFECE4] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D5C4B]"
            >
              <ArrowLeft className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{t("micCheck.backBtn")}</span>
            </button>
          ) : (
            <span />
          )}

          <span className="inline-flex items-center gap-1.5 rounded-full bg-[#FAF8F4] px-3 py-1 text-xs font-semibold text-[#524E46] border border-[#181613]/[0.07]">
            <Activity className="h-3.5 w-3.5 shrink-0 text-[#0D5C4B]" aria-hidden="true" />
            <span>{t("micCheck.title")}</span>
          </span>
        </div>

        <div className="mt-5 space-y-2">
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-[#181613]">
            {t("micCheck.title")}
          </h1>
          <p className="text-base leading-relaxed text-[#524E46]">
            {t("micCheck.subtitle")}
          </p>
        </div>

        {/* Language Picker */}
        <div className="mt-6">
          <span className="block text-sm font-semibold text-[#181613]">
            {t("micCheck.langLabel")}
          </span>
          <div
            role="group"
            aria-label={t("micCheck.langLabel")}
            className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4"
          >
            {SPEAK_LANGUAGES.map((code) => {
              const meta = LANGUAGES[code];
              const active = sourceLang === code;
              const localizedName = tLang(code);
              return (
                <button
                  key={code}
                  type="button"
                  disabled={isRunningCheck}
                  aria-pressed={active}
                  onClick={() => {
                    setSourceLang(code);
                    setTranslateAudio((prev) =>
                      prev.status === "idle"
                        ? createInitialTranslate(code)
                        : prev
                    );
                  }}
                  className={`flex min-h-[52px] flex-col items-center justify-center rounded-2xl border px-3 py-2 text-center transition-colors disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D5C4B] ${
                    active
                      ? "border-[#0D5C4B] bg-[#0D5C4B] text-white"
                      : "border-[#181613]/12 bg-[#FAF8F4] text-[#181613] hover:bg-[#EFECE4]"
                  }`}
                >
                  <span className="text-sm font-bold leading-snug">
                    {localizedName}
                  </span>
                  {meta.nativeName !== localizedName && (
                    <span
                      lang={code}
                      className={`text-xs leading-[1.45] ${
                        active ? "text-white/90" : "text-[#524E46]"
                      }`}
                    >
                      {meta.nativeName}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          <p className="mt-1.5 text-xs text-[#635D54]">
            {t("micCheck.directionHint", {
              source: tLang(sourceLang),
              target: tLang(targetLang),
            })}
          </p>
        </div>

        {/* Primary Action Button */}
        <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center">
          <button
            type="button"
            disabled={isRunningCheck}
            onClick={handleRunMicCheck}
            data-testid="run-mic-check-btn"
            className="inline-flex min-h-[60px] items-center justify-center gap-3 rounded-full bg-[#0D5C4B] px-7 py-3.5 text-lg font-semibold text-white shadow-soft transition-colors hover:bg-[#094538] disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D5C4B]"
          >
            {isRunningCheck ? (
              <>
                <Loader2 className="h-5 w-5 animate-spin shrink-0" aria-hidden="true" />
                <span>
                  {remainingMs > 0
                    ? t("micCheck.recordingCountdown", {
                        seconds: (remainingMs / 1000).toFixed(1),
                      })
                    : playbackWhileMicOn.status === "playing"
                      ? t("micCheck.testingSound")
                      : t("micCheck.checking")}
                </span>
              </>
            ) : (
              <>
                <Mic className="h-5 w-5 shrink-0" aria-hidden="true" />
                <span>{t("micCheck.runBtn")}</span>
              </>
            )}
          </button>

          {isRunningCheck && remainingMs > 0 && (
            <p className="text-sm font-medium text-[#0D5C4B]" role="status">
              {t("micCheck.speakPrompt", { lang: tLang(sourceLang) })}
            </p>
          )}
        </div>

        {/* Live Level Meter (imperatively driven via rAF — zero per-frame React re-renders) */}
        <div className="mt-6 rounded-2xl border border-[#181613]/[0.08] bg-[#FAF8F4] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-[#524E46]">
            <span>{t("micCheck.meterTitle")}</span>
            <span className="font-mono tabular-nums text-[#181613]">
              {t("micCheck.meterLevel")} <span ref={meterLabelRef}>0.0000</span>
            </span>
          </div>
          <div
            aria-label={t("micCheck.meterAria")}
            className="relative mt-2.5 h-5 w-full overflow-hidden rounded-full bg-[#EFECE4]"
          >
            <div
              ref={meterFillRef}
              className="h-full rounded-full bg-[#0D5C4B]"
              style={{ width: "0%" }}
            />
            <div
              ref={meterThresholdRef}
              title={t("micCheck.meterThresholdTitle")}
              className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-[#181613]"
              style={{ left: `${rmsToMeterPercent(0.0152)}%` }}
            />
          </div>
          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#635D54]">
            <span>{t("micCheck.meterThresholdHint")}</span>
            <span>{t("micCheck.meterColorHint")}</span>
          </div>
        </div>
      </section>

      {/* Diagnostic Step Cards (Independent — a failure in one never hides the rest) */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {/* 1. Environment */}
        <section className="surface-card rounded-3xl p-5" data-testid="mic-check-env">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-bold text-[#181613]">
              {t("micCheck.card1.title")}
            </h2>
            <StatusBadge
              tone={environment.isSecureContext ? "ok" : "error"}
              label={
                environment.isSecureContext
                  ? t("micCheck.card1.secure")
                  : t("micCheck.card1.notSecure")
              }
            />
          </div>
          <dl className="mt-3 space-y-2 text-sm">
            <div className="flex justify-between gap-3">
              <dt className="text-[#524E46]">{t("micCheck.card1.secureContext")}</dt>
              <dd className="font-semibold text-[#181613]">
                {environment.isSecureContext ? t("micCheck.yes") : t("micCheck.no")} ({environment.protocol})
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[#524E46]">getUserMedia</dt>
              <dd className="font-semibold text-[#181613]">
                {environment.hasGetUserMedia
                  ? t("micCheck.available")
                  : t("micCheck.missing")}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[#524E46]">AudioContext</dt>
              <dd className="font-semibold text-[#181613]">
                {environment.hasAudioContext
                  ? t("micCheck.available")
                  : t("micCheck.missing")}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[#524E46]">{t("micCheck.card1.permissionsApi")}</dt>
              <dd className="font-mono text-xs font-medium text-[#181613] text-right break-words">
                {environment.permissionQueryState}
              </dd>
            </div>
            <div className="pt-1 border-t border-[#181613]/[0.06]">
              <dt className="text-xs font-semibold text-[#524E46]">
                {t("micCheck.card1.userAgent")}
              </dt>
              <dd className="mt-1 break-words font-mono text-xs text-[#181613]">
                {environment.userAgent}
              </dd>
            </div>
          </dl>
        </section>

        {/* 2. Server Health */}
        <section className="surface-card rounded-3xl p-5" data-testid="mic-check-health">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-bold text-[#181613]">
              {t("micCheck.card2.title")}
            </h2>
            <StatusBadge
              tone={
                health.status === "ok"
                  ? "ok"
                  : health.status === "error"
                    ? "error"
                    : health.status === "running"
                      ? "running"
                      : "idle"
              }
              label={
                health.status === "ok"
                  ? `HTTP ${health.httpStatus}`
                  : health.status === "error"
                    ? t("micCheck.failed")
                    : health.status === "running"
                      ? t("micCheck.checking")
                      : t("micCheck.notRun")
              }
            />
          </div>
          <dl className="mt-3 space-y-2 text-sm">
            <div className="flex justify-between gap-3">
              <dt className="text-[#524E46]">{t("micCheck.card2.httpStatus")}</dt>
              <dd className="font-mono font-semibold text-[#181613]">
                {health.httpStatus ?? "—"}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[#524E46]">{t("micCheck.card2.apiKey")}</dt>
              <dd className="font-semibold text-[#181613]">
                {fmtBool(health.apiKeyConfigured)}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[#524E46]">{t("micCheck.card2.translationEnabled")}</dt>
              <dd className="font-semibold text-[#181613]">
                {fmtBool(health.translationEnabled)}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[#524E46]">{t("micCheck.card2.modeAuth")}</dt>
              <dd className="font-mono text-xs font-medium text-[#181613]">
                {health.mode ?? "—"} / {fmtBool(health.authEnabled)}
              </dd>
            </div>
          </dl>
          {health.error && (
            <p
              role="alert"
              className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-900 break-words"
            >
              {health.error}
            </p>
          )}
        </section>

        {/* 3. Microphone Permission & Track */}
        <section className="surface-card rounded-3xl p-5" data-testid="mic-check-track">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-bold text-[#181613]">
              {t("micCheck.card3.title")}
            </h2>
            <StatusBadge
              tone={
                permission.status === "granted"
                  ? "ok"
                  : permission.status === "error"
                    ? "error"
                    : permission.status === "running"
                      ? "running"
                      : "idle"
              }
              label={
                permission.status === "granted"
                  ? t("micCheck.card3.granted")
                  : permission.status === "error"
                    ? permission.errorName ?? t("micCheck.failed")
                    : permission.status === "running"
                      ? t("micCheck.card3.requesting")
                      : t("micCheck.notRun")
              }
            />
          </div>

          {permission.status === "error" && (
            <div
              role="alert"
              className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-900 break-words"
            >
              <p className="font-bold">{permission.errorName ?? t("micCheck.card4.error")}</p>
              <p className="mt-0.5">{permission.errorMessage}</p>
            </div>
          )}

          <dl className="mt-3 space-y-2 text-sm">
            <div className="flex justify-between gap-3">
              <dt className="text-[#524E46]">{t("micCheck.card3.readyState")}</dt>
              <dd className="font-mono font-semibold text-[#181613]">
                {track.readyState ?? "—"}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[#524E46]">{t("micCheck.card3.muted")}</dt>
              <dd className="font-semibold text-[#181613]">
                {fmtBool(track.muted)}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[#524E46]">{t("micCheck.card3.sampleRate")}</dt>
              <dd className="font-mono font-semibold text-[#181613]">
                {track.sampleRate !== null ? `${track.sampleRate} Hz` : "—"}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[#524E46]">echoCancellation</dt>
              <dd className="font-semibold text-[#181613]">
                {fmtBool(track.echoCancellation)}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[#524E46]">noiseSuppression / AGC</dt>
              <dd className="font-semibold text-[#181613]">
                {fmtBool(track.noiseSuppression)} /{" "}
                {fmtBool(track.autoGainControl)}
              </dd>
            </div>
            {track.events.length > 0 && (
              <div className="flex justify-between gap-3">
                <dt className="text-[#524E46]">{t("micCheck.card3.events")}</dt>
                <dd className="font-mono text-xs font-semibold text-[#B45309]">
                  {track.events.join(", ")}
                </dd>
              </div>
            )}
          </dl>
        </section>

        {/* 4. AudioContext */}
        <section
          className="surface-card rounded-3xl p-5"
          data-testid="mic-check-audiocontext"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-bold text-[#181613]">
              {t("micCheck.card4.title")}
            </h2>
            <StatusBadge
              tone={
                audioContext.resumeError
                  ? "error"
                  : audioContext.stateAfterResume === "running"
                    ? "ok"
                    : audioContext.stateAfterResume
                      ? "warn"
                      : "idle"
              }
              label={
                audioContext.resumeError
                  ? t("micCheck.card4.error")
                  : audioContext.stateAfterResume ?? t("micCheck.notRun")
              }
            />
          </div>
          <dl className="mt-3 space-y-2 text-sm">
            <div className="flex justify-between gap-3">
              <dt className="text-[#524E46]">{t("micCheck.card4.beforeGUM")}</dt>
              <dd className="font-mono font-semibold text-[#181613]">
                {audioContext.stateBeforeGetUserMedia ?? "—"}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[#524E46]">{t("micCheck.card4.afterGUM")}</dt>
              <dd className="font-mono font-semibold text-[#181613]">
                {audioContext.stateAfterGetUserMedia ?? "—"}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[#524E46]">{t("micCheck.card4.afterResume")}</dt>
              <dd className="font-mono font-semibold text-[#181613] text-right break-words">
                {audioContext.stateAfterResume ?? "—"}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[#524E46]">{t("micCheck.card4.sampleRate")}</dt>
              <dd className="font-mono font-semibold text-[#181613]">
                {audioContext.sampleRate !== null
                  ? `${audioContext.sampleRate} Hz`
                  : "—"}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[#524E46]">{t("micCheck.card4.processor")}</dt>
              <dd className="font-mono font-semibold text-[#181613]">
                {audioContext.processorMode ?? "—"}
              </dd>
            </div>
            {audioContext.stateTransitions.length > 0 && (
              <div className="flex justify-between gap-3">
                <dt className="text-[#524E46]">{t("micCheck.card4.stateChanges")}</dt>
                <dd className="font-mono text-xs font-semibold text-[#B45309]">
                  {audioContext.stateTransitions.join(" → ")}
                </dd>
              </div>
            )}
          </dl>
          {audioContext.resumeError && (
            <p
              role="alert"
              className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-900 break-words"
            >
              {audioContext.resumeError}
            </p>
          )}
        </section>

        {/* 5. Audio Frames & Levels */}
        <section className="surface-card rounded-3xl p-5" data-testid="mic-check-frames">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-bold text-[#181613]">
              {t("micCheck.card5.title")}
            </h2>
            <StatusBadge
              tone={
                frames.status === "done"
                  ? frames.gateEverOpened
                    ? "ok"
                    : "warn"
                  : frames.status === "error"
                    ? "error"
                    : frames.status === "recording"
                      ? "running"
                      : "idle"
              }
              label={
                frames.status === "done"
                  ? t("micCheck.card5.framesCount", { count: frames.frameCount })
                  : frames.status === "recording"
                    ? t("micCheck.card5.recording")
                    : frames.status === "error"
                      ? t("micCheck.card5.noFrames")
                      : frames.status === "skipped"
                        ? t("micCheck.skipped")
                        : t("micCheck.notRun")
              }
            />
          </div>
          <dl className="mt-3 space-y-2 text-sm">
            <div className="flex justify-between gap-3">
              <dt className="text-[#524E46]">{t("micCheck.card5.framesReceived")}</dt>
              <dd className="font-mono font-semibold tabular-nums text-[#181613]">
                {frames.frameCount} ({t("micCheck.card5.silentZero", { count: frames.allZeroFrames })})
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[#524E46]">{t("micCheck.card5.beforeProc")}</dt>
              <dd className="font-mono font-semibold tabular-nums text-[#181613]">
                {fmtRms(frames.rawPeakRms)} / {fmtRms(frames.rawAvgRms)}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[#524E46]">{t("micCheck.card5.afterProc")}</dt>
              <dd className="font-mono font-semibold tabular-nums text-[#181613]">
                {fmtRms(frames.processedPeakRms)} /{" "}
                {fmtRms(frames.processedAvgRms)}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[#524E46]">{t("micCheck.card5.threshold")}</dt>
              <dd className="font-mono font-semibold tabular-nums text-[#181613]">
                {frames.finalThreshold !== null
                  ? fmtRms(frames.finalThreshold)
                  : "—"}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[#524E46]">{t("micCheck.card5.gateOpened")}</dt>
              <dd className="font-semibold text-[#181613]">
                {frames.status === "idle" || frames.status === "skipped"
                  ? "—"
                  : frames.gateEverOpened
                    ? t("micCheck.card5.gateYes", { count: frames.gateOpenFrames })
                    : t("micCheck.card5.gateNo")}
              </dd>
            </div>
          </dl>
          {frames.error && (
            <p
              role="alert"
              className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-900 break-words"
            >
              {frames.error}
            </p>
          )}
        </section>

        {/* 6. /api/translate-audio */}
        <section
          className="surface-card rounded-3xl p-5"
          data-testid="mic-check-translate"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-bold text-[#181613]">
              {t("micCheck.card6.title")}
            </h2>
            <StatusBadge
              tone={
                translateAudio.status === "done"
                  ? translateAudio.hasSpeech
                    ? "ok"
                    : "warn"
                  : translateAudio.status === "error"
                    ? "error"
                    : translateAudio.status === "running"
                      ? "running"
                      : "idle"
              }
              label={
                translateAudio.status === "done"
                  ? `HTTP ${translateAudio.httpStatus}`
                  : translateAudio.status === "error"
                    ? translateAudio.httpStatus
                      ? `HTTP ${translateAudio.httpStatus}`
                      : t("micCheck.failed")
                    : translateAudio.status === "running"
                      ? t("micCheck.card6.uploading")
                      : translateAudio.status === "skipped"
                        ? t("micCheck.skipped")
                        : t("micCheck.notRun")
              }
            />
          </div>
          <dl className="mt-3 space-y-2 text-sm">
            <div className="flex justify-between gap-3">
              <dt className="text-[#524E46]">{t("micCheck.card6.direction")}</dt>
              <dd className="font-semibold text-[#181613]">
                {tLang(translateAudio.sourceLang)} → {tLang(translateAudio.targetLang)}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[#524E46]">{t("micCheck.card6.httpStatus")}</dt>
              <dd className="font-mono font-semibold text-[#181613]">
                {translateAudio.httpStatus ?? "—"}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[#524E46]">{t("micCheck.card6.speechDetected")}</dt>
              <dd className="font-semibold text-[#181613]">
                {fmtBool(translateAudio.hasSpeech)}
              </dd>
            </div>
          </dl>
          {translateAudio.note && (
            <p className="mt-3 rounded-xl bg-[#FAF8F4] px-3 py-2 text-xs text-[#524E46] border border-[#181613]/[0.06]">
              {translateAudio.status === "skipped"
                ? t("micCheck.card6.noteSkipped")
                : translateAudio.status === "running"
                  ? t("micCheck.card6.noteUploading")
                  : translateAudio.hasSpeech === true
                    ? t("micCheck.card6.noteSpeechOk")
                    : translateAudio.hasSpeech === false
                      ? t("micCheck.card6.noteNoSpeech")
                      : translateAudio.note}
            </p>
          )}
          {translateAudio.error && (
            <p
              role="alert"
              className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-900 break-words"
            >
              {translateAudio.error}
            </p>
          )}
        </section>
      </div>

      {/* 7. Sound While Microphone Is On (No New Tap) */}
      <section
        className="surface-card rounded-[28px] p-5 sm:p-7"
        data-testid="mic-check-playback-mic-on"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <Volume2 className="h-5 w-5 shrink-0 text-[#0D5C4B]" aria-hidden="true" />
            <h2 className="text-lg font-bold text-[#181613]">
              {t("micCheck.card7.title")}
            </h2>
          </div>
          <StatusBadge
            tone={
              playbackWhileMicOn.status === "done"
                ? "ok"
                : playbackWhileMicOn.status === "error"
                  ? "error"
                  : playbackWhileMicOn.status === "playing"
                    ? "running"
                    : "idle"
            }
            label={
              playbackWhileMicOn.status === "done"
                ? t("micCheck.card7.played")
                : playbackWhileMicOn.status === "error"
                  ? t("micCheck.failed")
                  : playbackWhileMicOn.status === "playing"
                    ? t("micCheck.card7.playing")
                    : playbackWhileMicOn.status === "skipped"
                      ? t("micCheck.skipped")
                      : t("micCheck.notRun")
            }
          />
        </div>

        <p className="mt-2 text-sm text-[#524E46]">
          {t("micCheck.card7.desc")}
        </p>

        <dl className="mt-4 grid grid-cols-1 gap-2 rounded-2xl bg-[#FAF8F4] p-4 text-sm sm:grid-cols-2 border border-[#181613]/[0.06]">
          <div className="flex justify-between gap-3">
            <dt className="text-[#524E46]">{t("micCheck.card7.sharedContext")}</dt>
            <dd className="font-mono text-xs font-semibold text-[#181613]">
              {playbackWhileMicOn.sharedContextStateBefore ?? "—"}
              {playbackWhileMicOn.sharedContextStateAfter
                ? ` → ${playbackWhileMicOn.sharedContextStateAfter}`
                : ""}
            </dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-[#524E46]">{t("micCheck.card7.started")}</dt>
            <dd className="font-semibold text-[#181613]">
              {fmtBool(playbackWhileMicOn.started)}
            </dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-[#524E46]">{t("micCheck.card7.method")}</dt>
            <dd className="font-mono text-xs font-semibold text-[#181613]">
              {playbackWhileMicOn.method ?? "—"}
            </dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-[#524E46]">{t("micCheck.card7.finished")}</dt>
            <dd className="font-semibold text-[#181613]">
              {fmtBool(playbackWhileMicOn.settled)}
              {playbackWhileMicOn.elapsedMs !== null
                ? ` (${playbackWhileMicOn.elapsedMs} ms)`
                : ""}
            </dd>
          </div>
        </dl>

        {(playbackWhileMicOn.status === "playing" ||
          playbackWhileMicOn.status === "done" ||
          playbackWhileMicOn.status === "error") && (
          <div className="mt-4 flex flex-wrap items-center gap-2.5">
            <span className="text-sm font-semibold text-[#181613]">
              {t("micCheck.card7.heardPrompt")}
            </span>
            <button
              type="button"
              aria-pressed={playbackWhileMicOn.heardByUser === "yes"}
              onClick={() =>
                setPlaybackWhileMicOn((prev) => ({ ...prev, heardByUser: "yes" }))
              }
              data-testid="mic-on-heard-yes-btn"
              className={`inline-flex min-h-[48px] min-w-[76px] items-center justify-center rounded-full border px-5 py-2 text-sm font-semibold transition-colors ${
                playbackWhileMicOn.heardByUser === "yes"
                  ? "border-[#0D5C4B] bg-[#0D5C4B] text-white"
                  : "border-[#181613]/15 bg-[#FAF8F4] text-[#181613] hover:bg-[#EFECE4]"
              }`}
            >
              {t("micCheck.yes")}
            </button>
            <button
              type="button"
              aria-pressed={playbackWhileMicOn.heardByUser === "no"}
              onClick={() =>
                setPlaybackWhileMicOn((prev) => ({ ...prev, heardByUser: "no" }))
              }
              data-testid="mic-on-heard-no-btn"
              className={`inline-flex min-h-[48px] min-w-[76px] items-center justify-center rounded-full border px-5 py-2 text-sm font-semibold transition-colors ${
                playbackWhileMicOn.heardByUser === "no"
                  ? "border-[#C92A2A] bg-[#C92A2A] text-white"
                  : "border-[#181613]/15 bg-[#FAF8F4] text-[#181613] hover:bg-[#EFECE4]"
              }`}
            >
              {t("micCheck.no")}
            </button>
          </div>
        )}

        {playbackWhileMicOn.note && (
          <p className="mt-3 rounded-xl bg-[#FAF8F4] px-3 py-2 text-xs text-[#524E46] border border-[#181613]/[0.06]">
            {playbackWhileMicOn.note}
          </p>
        )}

        {playbackWhileMicOn.error && (
          <p
            role="alert"
            className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-900 break-words"
          >
            {playbackWhileMicOn.error}
          </p>
        )}
      </section>

      {/* 8. Speaker Button Test (Direct Tap) */}
      <section
        className="surface-card rounded-[28px] p-5 sm:p-7"
        data-testid="mic-check-playback"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <Volume2 className="h-5 w-5 shrink-0 text-[#0D5C4B]" aria-hidden="true" />
            <h2 className="text-lg font-bold text-[#181613]">
              {t("micCheck.card8.title")}
            </h2>
          </div>
          <StatusBadge
            tone={
              playback.status === "done"
                ? "ok"
                : playback.status === "error"
                  ? "error"
                  : playback.status === "playing"
                    ? "running"
                    : "idle"
            }
            label={
              playback.status === "done"
                ? t("micCheck.card7.played")
                : playback.status === "error"
                  ? t("micCheck.failed")
                  : playback.status === "playing"
                    ? t("micCheck.card7.playing")
                    : t("micCheck.notRun")
            }
          />
        </div>

        <p className="mt-2 text-sm text-[#524E46]">
          {t("micCheck.card8.desc")}
        </p>

        <div className="mt-4 flex flex-col gap-4 sm:flex-row sm:items-center">
          <button
            type="button"
            onClick={handlePlayTestSound}
            data-testid="play-test-sound-btn"
            className="inline-flex min-h-[56px] items-center justify-center gap-2.5 rounded-full border border-[#0D5C4B] bg-white px-6 py-3 text-base font-semibold text-[#0D5C4B] transition-colors hover:bg-[#0D5C4B]/6 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D5C4B]"
          >
            <Play className="h-5 w-5 fill-current shrink-0" aria-hidden="true" />
            <span>{t("micCheck.card8.playBtn")}</span>
          </button>

          {hasPlayedTestSound && (
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="text-sm font-semibold text-[#181613]">
                {t("micCheck.card8.heardPrompt")}
              </span>
              <button
                type="button"
                aria-pressed={playback.heardByUser === "yes"}
                onClick={() =>
                  setPlayback((prev) => ({ ...prev, heardByUser: "yes" }))
                }
                data-testid="heard-yes-btn"
                className={`inline-flex min-h-[48px] min-w-[76px] items-center justify-center rounded-full border px-5 py-2 text-sm font-semibold transition-colors ${
                  playback.heardByUser === "yes"
                    ? "border-[#0D5C4B] bg-[#0D5C4B] text-white"
                    : "border-[#181613]/15 bg-[#FAF8F4] text-[#181613] hover:bg-[#EFECE4]"
                }`}
              >
                {t("micCheck.yes")}
              </button>
              <button
                type="button"
                aria-pressed={playback.heardByUser === "no"}
                onClick={() =>
                  setPlayback((prev) => ({ ...prev, heardByUser: "no" }))
                }
                data-testid="heard-no-btn"
                className={`inline-flex min-h-[48px] min-w-[76px] items-center justify-center rounded-full border px-5 py-2 text-sm font-semibold transition-colors ${
                  playback.heardByUser === "no"
                    ? "border-[#C92A2A] bg-[#C92A2A] text-white"
                    : "border-[#181613]/15 bg-[#FAF8F4] text-[#181613] hover:bg-[#EFECE4]"
                }`}
              >
                {t("micCheck.no")}
              </button>
            </div>
          )}
        </div>

        {hasPlayedTestSound && (
          <dl className="mt-4 grid grid-cols-1 gap-2 rounded-2xl bg-[#FAF8F4] p-4 text-sm sm:grid-cols-2 border border-[#181613]/[0.06]">
            <div className="flex justify-between gap-3">
              <dt className="text-[#524E46]">{t("micCheck.card8.sharedContext")}</dt>
              <dd className="font-mono text-xs font-semibold text-[#181613]">
                {playback.sharedContextStateBefore ?? "—"} →{" "}
                {playback.sharedContextStateAfterUnlock ?? "—"}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[#524E46]">{t("micCheck.card7.started")}</dt>
              <dd className="font-semibold text-[#181613]">
                {fmtBool(playback.started)}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[#524E46]">{t("micCheck.card7.method")}</dt>
              <dd className="font-mono text-xs font-semibold text-[#181613]">
                {playback.method ?? "—"}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[#524E46]">{t("micCheck.card7.finished")}</dt>
              <dd className="font-semibold text-[#181613]">
                {fmtBool(playback.settled)}
                {playback.elapsedMs !== null ? ` (${playback.elapsedMs} ms)` : ""}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[#524E46]">{t("micCheck.card8.userHeard")}</dt>
              <dd className="font-semibold text-[#181613]">
                {playback.heardByUser === "yes"
                  ? t("micCheck.yes")
                  : playback.heardByUser === "no"
                    ? t("micCheck.no")
                    : t("micCheck.card8.notAnswered")}
              </dd>
            </div>
          </dl>
        )}

        {playback.error && (
          <p
            role="alert"
            className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-900 break-words"
          >
            {playback.error}
          </p>
        )}
      </section>

      {/* 9. Copy Plain-Text Report */}
      <section
        className="surface-card rounded-[28px] p-5 sm:p-7"
        data-testid="mic-check-report"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-[#181613]">
              {t("micCheck.card9.title")}
            </h2>
            <p className="mt-0.5 text-xs text-[#635D54]">
              {t("micCheck.card9.desc")}
            </p>
          </div>

          <button
            type="button"
            onClick={() => void handleCopyReport()}
            data-testid="copy-report-btn"
            className="inline-flex min-h-[52px] items-center justify-center gap-2 rounded-full bg-[#181613] px-6 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#33302B] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D5C4B]"
          >
            {copyStatus === "copied" ? (
              <>
                <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{t("micCheck.card9.copiedBtn")}</span>
              </>
            ) : (
              <>
                <Copy className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{t("micCheck.card9.copyBtn")}</span>
              </>
            )}
          </button>
        </div>

        {copyStatus === "copied" && (
          <p
            role="status"
            className="mt-3 text-sm font-semibold text-[#0D5C4B]"
          >
            {t("micCheck.card9.copiedHint")}
          </p>
        )}
        {copyStatus === "failed" && (
          <p
            role="alert"
            className="mt-3 text-sm font-medium text-red-900"
          >
            {t("micCheck.card9.copyFailedHint")}
          </p>
        )}

        <pre
          data-testid="mic-check-report-text"
          aria-label={t("micCheck.card9.textareaAria")}
          className="mt-4 max-h-72 overflow-auto rounded-2xl border border-[#181613]/[0.08] bg-[#FAF8F4] p-4 font-mono text-xs leading-relaxed text-[#181613] whitespace-pre-wrap break-words"
        >
          {plainTextReport}
        </pre>
      </section>
    </div>
  );
}
