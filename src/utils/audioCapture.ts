import {
  applyNoiseGate,
  createNoiseGateState,
  resampleTo16k,
  type NoiseGateResult,
  type NoiseReductionLevel,
} from "./audioPcm";
import {
  CaptureHealthTracker,
  type CaptureHealthIssue,
} from "./captureHealth";

export type { CaptureHealthIssue, CaptureHealthIssueCode } from "./captureHealth";

export const PCM_CAPTURE_WORKLET_URL = "/pcm-capture-worklet.js";
export const PCM_CAPTURE_WORKLET_NAME = "mmq-pcm-capture-processor";
export const WORKLET_STARTUP_FALLBACK_MS = 900;

export type CaptureProcessorMode = "worklet" | "script-processor";

export interface AudioInputOption {
  deviceId: string;
  label: string;
}

export interface CaptureDiagnosticEvent {
  stage:
    | "before-getUserMedia"
    | "getUserMedia-error"
    | "after-getUserMedia"
    | "after-resume"
    | "resume-error"
    | "processor-ready";
  contextState: AudioContextState | "not-provided" | "unavailable";
  sampleRate: number | null;
  processorMode?: CaptureProcessorMode;
  errorName?: string;
  errorMessage?: string;
}

export interface NoiseReducedCapture {
  context: AudioContext;
  stream: MediaStream;
  analyser: AnalyserNode;
  processorMode: CaptureProcessorMode;
  setNoiseReduction: (level: NoiseReductionLevel) => void;
  stop: () => void;
}

export class AudioContextNotRunningError extends Error {
  readonly contextState: string;

  constructor(state: string) {
    super(
      `Microphone audio is paused by the browser (AudioContext state: ${state}). Please tap again to start.`
    );
    this.name = "AudioContextNotRunningError";
    this.contextState = state;
  }
}

function getAudioContextCtor(): (typeof AudioContext) | null {
  if (typeof globalThis === "undefined") return null;
  const g = globalThis as typeof globalThis & {
    webkitAudioContext?: typeof AudioContext;
  };
  return g.AudioContext ?? g.webkitAudioContext ?? null;
}

/**
 * Creates an AudioContext and synchronously kicks off resume() inside a user
 * tap gesture (required for Safari/iOS). Safe when AudioContext is unavailable.
 */
export function createTapAudioContext(): AudioContext | undefined {
  const Ctor = getAudioContextCtor();
  if (!Ctor) return undefined;
  const ctx = new Ctor();
  try {
    void ctx.resume().catch(() => {});
  } catch {
    // Ignore synchronous resume rejection; startNoiseReducedCapture checks state
  }
  return ctx;
}

export async function listAudioInputDevices(): Promise<AudioInputOption[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((d) => d.kind === "audioinput")
      .map((d, idx) => ({
        deviceId: d.deviceId,
        label: d.label || `Microphone ${idx + 1}`,
      }));
  } catch {
    return [];
  }
}

async function resumeContextWithTimeout(
  context: AudioContext,
  timeoutMs: number
): Promise<void> {
  if (context.state === "running") return;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    await Promise.race([
      context.resume(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

/**
 * Opens a microphone (including Bluetooth clip-on mics via deviceId),
 * builds a hardware-friendly Web Audio DSP chain (high-pass rumble filter,
 * voice low-pass anti-alias filter, dynamics compressor, adaptive noise gate),
 * captures PCM frames via AudioWorklet (with ScriptProcessorNode fallback),
 * resamples to exact 16,000 Hz, monitors capture health (context state, track
 * mute/end, 2s no-frames, 3s silent zeros), and routes through a zero-gain sink
 * so raw mic audio never echoes back through local speakers.
 */
export async function startNoiseReducedCapture(options: {
  deviceId?: string;
  noiseReduction: NoiseReductionLevel;
  onAudioFrame: (frame: NoiseGateResult) => void;
  context?: AudioContext;
  onFallbackToDefault?: () => void;
  onDiagnostics?: (event: CaptureDiagnosticEvent) => void;
  onHealthIssue?: (issue: CaptureHealthIssue) => void;
  onHealthRecovered?: () => void;
  /**
   * When true (default), throws AudioContextNotRunningError if context.state
   * is not "running" after resume(). Set false for raw diagnostic inspection.
   */
  requireRunningContext?: boolean;
  workletUrl?: string;
  /**
   * Milliseconds to wait for the first AudioWorklet frame before hot-swapping
   * to ScriptProcessorNode (default 900ms). Guards against iOS Safari WebKit
   * silent AudioWorklet stalls.
   */
  workletFallbackTimeoutMs?: number;
}): Promise<NoiseReducedCapture> {
  const requireRunning = options.requireRunningContext ?? true;
  const workletUrl = options.workletUrl ?? PCM_CAPTURE_WORKLET_URL;
  const workletFallbackTimeoutMs =
    options.workletFallbackTimeoutMs ?? WORKLET_STARTUP_FALLBACK_MS;

  options.onDiagnostics?.({
    stage: "before-getUserMedia",
    contextState: options.context ? options.context.state : "not-provided",
    sampleRate: options.context ? options.context.sampleRate : null,
  });

  if (!navigator.mediaDevices?.getUserMedia) {
    const err = new Error(
      "Microphone capture is unavailable in this browser context. Use HTTPS or localhost."
    );
    options.onDiagnostics?.({
      stage: "getUserMedia-error",
      contextState: options.context ? options.context.state : "not-provided",
      sampleRate: options.context ? options.context.sampleRate : null,
      errorName: err.name,
      errorMessage: err.message,
    });
    throw err;
  }

  let currentLevel: NoiseReductionLevel = options.noiseReduction;
  const gateState = createNoiseGateState();

  const baseConstraints: MediaTrackConstraints = {
    channelCount: 1,
    echoCancellation: true,
    noiseSuppression: currentLevel !== "off",
    autoGainControl: true,
  };

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: options.deviceId
        ? { ...baseConstraints, deviceId: { exact: options.deviceId } }
        : baseConstraints,
    });
  } catch (err) {
    const errName =
      err && typeof err === "object" && "name" in err
        ? String((err as { name?: unknown }).name)
        : "";
    if (
      options.deviceId &&
      (errName === "OverconstrainedError" || errName === "NotFoundError")
    ) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: baseConstraints,
        });
        options.onFallbackToDefault?.();
      } catch (fallbackErr) {
        options.onDiagnostics?.({
          stage: "getUserMedia-error",
          contextState: options.context ? options.context.state : "not-provided",
          sampleRate: options.context ? options.context.sampleRate : null,
          errorName:
            fallbackErr instanceof Error
              ? fallbackErr.name
              : typeof fallbackErr === "object" &&
                  fallbackErr !== null &&
                  "name" in fallbackErr
                ? String((fallbackErr as { name?: unknown }).name)
                : "Error",
          errorMessage:
            fallbackErr instanceof Error
              ? fallbackErr.message
              : String(fallbackErr),
        });
        throw fallbackErr;
      }
    } else {
      options.onDiagnostics?.({
        stage: "getUserMedia-error",
        contextState: options.context ? options.context.state : "not-provided",
        sampleRate: options.context ? options.context.sampleRate : null,
        errorName: errName || (err instanceof Error ? err.name : "Error"),
        errorMessage: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }

  const cleanupOnSetupFail = (ctx: AudioContext | null) => {
    for (const track of stream.getTracks()) {
      track.stop();
    }
    if (ctx && ctx.state !== "closed") {
      void ctx.close().catch(() => {});
    }
  };

  const Ctor = getAudioContextCtor();
  const context = options.context ?? (Ctor ? new Ctor() : null);
  if (!context) {
    cleanupOnSetupFail(null);
    throw new Error("Web Audio API (AudioContext) is unavailable in this browser.");
  }

  options.onDiagnostics?.({
    stage: "after-getUserMedia",
    contextState: context.state,
    sampleRate: context.sampleRate,
  });

  try {
    if (context.state !== "running") {
      if (requireRunning) {
        await resumeContextWithTimeout(context, 3500);
      } else {
        await context.resume();
      }
    }
    options.onDiagnostics?.({
      stage: "after-resume",
      contextState: context.state,
      sampleRate: context.sampleRate,
    });
  } catch (err) {
    options.onDiagnostics?.({
      stage: "resume-error",
      contextState: context.state,
      sampleRate: context.sampleRate,
      errorName: err instanceof Error ? err.name : "Error",
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    cleanupOnSetupFail(context);
    throw err;
  }

  if (requireRunning && context.state !== "running") {
    const state = String(context.state);
    cleanupOnSetupFail(context);
    throw new AudioContextNotRunningError(state);
  }

  const source = context.createMediaStreamSource(stream);

  // 1. High-pass filter cuts AC hum, air-conditioner rumble, and table/wind thumps
  const highPass = context.createBiquadFilter();
  highPass.type = "highpass";
  highPass.Q.value = 0.707;

  // 2. Low-pass filter removes high-frequency hiss above voice clarity band
  const lowPass = context.createBiquadFilter();
  lowPass.type = "lowpass";
  lowPass.Q.value = 0.707;

  // 3. Gentle vocal compressor evens out Bluetooth & distant speakers
  const compressor = context.createDynamicsCompressor();
  compressor.threshold.value = -24;
  compressor.knee.value = 18;
  compressor.ratio.value = 3.2;
  compressor.attack.value = 0.008;
  compressor.release.value = 0.18;

  const applyFilterTuning = (level: NoiseReductionLevel) => {
    const nyquistSafeMax = context.sampleRate / 2 - 100;
    if (level === "off") {
      highPass.frequency.value = 20;
      lowPass.frequency.value = Math.min(7600, nyquistSafeMax);
      compressor.ratio.value = 1;
    } else if (level === "balanced") {
      highPass.frequency.value = 95;
      lowPass.frequency.value = Math.min(7400, nyquistSafeMax);
      compressor.ratio.value = 3.0;
    } else {
      highPass.frequency.value = 135;
      lowPass.frequency.value = Math.min(6800, nyquistSafeMax);
      compressor.ratio.value = 4.0;
    }
  };

  applyFilterTuning(currentLevel);

  const analyser = context.createAnalyser();
  analyser.fftSize = 256;

  // Use an imperceptible non-zero sink (-140 dB) on an already all-zero processor
  // output so WebKit/iOS Safari does not prune the upstream AudioWorklet graph.
  const silentSink = context.createGain();
  silentSink.gain.value = 1e-7;

  source.connect(highPass);
  highPass.connect(lowPass);
  lowPass.connect(compressor);
  compressor.connect(analyser);

  let stopped = false;
  let framesReceived = 0;
  let hasKickedClock = false;
  let workletFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  const healthTracker = new CaptureHealthTracker(Date.now());

  const clearWorkletFallbackTimer = () => {
    if (workletFallbackTimer !== null) {
      clearTimeout(workletFallbackTimer);
      workletFallbackTimer = null;
    }
  };

  const processRawChannel = (rawChannel: Float32Array) => {
    if (stopped || rawChannel.length === 0) return;
    framesReceived += 1;
    clearWorkletFallbackTimer();
    const samples16k =
      context.sampleRate === 16000
        ? new Float32Array(rawChannel)
        : resampleTo16k(rawChannel, context.sampleRate);
    const gated = applyNoiseGate(samples16k, currentLevel, gateState);

    const healthUpdate = healthTracker.onFrame(gated.rawRms, Date.now());
    if (healthUpdate.issue) {
      options.onHealthIssue?.(healthUpdate.issue);
    } else if (healthUpdate.recovered) {
      options.onHealthRecovered?.();
    }

    options.onAudioFrame(gated);
  };

  let processorMode: CaptureProcessorMode = "script-processor";
  let workletNode: AudioWorkletNode | null = null;
  let scriptProcessor: ScriptProcessorNode | null = null;

  const teardownWorkletNode = () => {
    clearWorkletFallbackTimer();
    if (!workletNode) return;
    const node = workletNode;
    workletNode = null;
    node.port.onmessage = null;
    node.onprocessorerror = null;
    try {
      node.port.postMessage({ type: "stop" });
    } catch {
      // Ignore port errors on teardown
    }
    try {
      analyser.disconnect(node);
    } catch {
      // Ignore partial disconnect errors
    }
    try {
      node.disconnect();
    } catch {
      // Ignore disconnect errors
    }
  };

  const kickAudioContextIfStalled = (initialTime: number) => {
    if (stopped || hasKickedClock || context.state === "closed") return;
    hasKickedClock = true;
    const isFrozenRunning =
      context.state === "running" &&
      typeof context.currentTime === "number" &&
      context.currentTime <= initialTime;
    if (isFrozenRunning && typeof context.suspend === "function") {
      void context
        .suspend()
        .then(() => {
          if (!stopped && context.state !== "closed") {
            return context.resume();
          }
        })
        .catch(() => {
          if (!stopped && context.state !== "closed") {
            void context.resume().catch(() => {});
          }
        });
    } else if (context.state !== "running") {
      void context.resume().catch(() => {});
    }
  };

  const attachScriptProcessor = (resetWatchdog: boolean) => {
    if (stopped || scriptProcessor) return;
    teardownWorkletNode();
    scriptProcessor = context.createScriptProcessor(4096, 1, 1);
    scriptProcessor.onaudioprocess = (event) => {
      processRawChannel(event.inputBuffer.getChannelData(0));
    };
    analyser.connect(scriptProcessor);
    scriptProcessor.connect(silentSink);
    silentSink.connect(context.destination);
    processorMode = "script-processor";
    if (resetWatchdog) {
      healthTracker.resetClock(Date.now());
      options.onDiagnostics?.({
        stage: "processor-ready",
        contextState: context.state,
        sampleRate: context.sampleRate,
        processorMode,
      });
    }
  };

  // Prefer AudioWorklet; fall back cleanly to ScriptProcessorNode on setup failure,
  // processorerror, or iOS Safari silent startup stall (0 frames within 900ms).
  const canUseWorklet =
    typeof AudioWorkletNode !== "undefined" &&
    typeof context.audioWorklet?.addModule === "function";

  if (canUseWorklet) {
    try {
      await context.audioWorklet.addModule(workletUrl);
      if (stopped) {
        cleanupOnSetupFail(context);
        throw new Error("Capture stopped during AudioWorklet initialization.");
      }
      workletNode = new AudioWorkletNode(context, PCM_CAPTURE_WORKLET_NAME, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: 1,
        channelCountMode: "explicit",
      });
      workletNode.port.onmessage = (event: MessageEvent) => {
        const data = event.data;
        if (data instanceof Float32Array) {
          processRawChannel(data);
        } else if (data instanceof ArrayBuffer) {
          processRawChannel(new Float32Array(data));
        } else if (ArrayBuffer.isView(data)) {
          processRawChannel(
            new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4)
          );
        }
      };
      workletNode.onprocessorerror = () => {
        if (stopped) return;
        attachScriptProcessor(true);
      };
      analyser.connect(workletNode);
      workletNode.connect(silentSink);
      silentSink.connect(context.destination);
      processorMode = "worklet";
    } catch {
      teardownWorkletNode();
    }
  }

  if (!workletNode) {
    attachScriptProcessor(false);
  }

  // Ensure context is still running after async AudioWorklet module loading (iOS Safari)
  if (context.state !== "running") {
    try {
      await resumeContextWithTimeout(context, 1500);
    } catch {
      // Health tracker will report context state if still not running
    }
  }

  // Start health watchdog clock AFTER processor & graph are wired (never before addModule)
  const initialContextTime =
    typeof context.currentTime === "number" ? context.currentTime : 0;
  healthTracker.resetClock(Date.now());

  if (processorMode === "worklet" && workletFallbackTimeoutMs > 0) {
    workletFallbackTimer = setTimeout(() => {
      workletFallbackTimer = null;
      if (stopped || framesReceived > 0 || !workletNode) return;
      kickAudioContextIfStalled(initialContextTime);
      attachScriptProcessor(true);
    }, workletFallbackTimeoutMs);
  }

  options.onDiagnostics?.({
    stage: "processor-ready",
    contextState: context.state,
    sampleRate: context.sampleRate,
    processorMode,
  });

  // Watch AudioContext state changes and track mute / ended
  const audioTrack = stream.getAudioTracks()[0] ?? null;

  const onContextStateChange = () => {
    if (stopped) return;
    const state = String(context.state);
    if (state === "suspended") {
      void context.resume().catch(() => {});
    }
    const update = healthTracker.onContextStateChange(state);
    if (update.issue) {
      options.onHealthIssue?.(update.issue);
    } else if (update.recovered) {
      options.onHealthRecovered?.();
    }
  };

  const onTrackMute = () => {
    if (stopped) return;
    const issue = healthTracker.onTrackMute();
    if (issue) {
      options.onHealthIssue?.(issue);
    }
  };

  const onTrackUnmute = () => {
    if (stopped) return;
    if (healthTracker.onTrackUnmute()) {
      options.onHealthRecovered?.();
    }
  };

  const onTrackEnded = () => {
    if (stopped) return;
    const issue = healthTracker.onTrackEnded();
    if (issue) {
      options.onHealthIssue?.(issue);
    }
  };

  context.addEventListener?.("statechange", onContextStateChange);
  audioTrack?.addEventListener?.("mute", onTrackMute);
  audioTrack?.addEventListener?.("unmute", onTrackUnmute);
  audioTrack?.addEventListener?.("ended", onTrackEnded);

  // If the track already started muted, report it right away
  if (audioTrack?.muted) {
    onTrackMute();
  }

  // Periodic health watchdog: flags 2s no-frames or 3s all-zero frames
  const healthTimer = setInterval(() => {
    if (stopped) return;
    if (framesReceived === 0 && processorMode === "script-processor") {
      kickAudioContextIfStalled(initialContextTime);
    }
    const issue = healthTracker.checkTimers(Date.now());
    if (issue) {
      options.onHealthIssue?.(issue);
    }
  }, 500);

  return {
    context,
    stream,
    analyser,
    get processorMode() {
      return processorMode;
    },
    setNoiseReduction(level: NoiseReductionLevel) {
      currentLevel = level;
      applyFilterTuning(level);
    },
    stop() {
      if (stopped) return;
      stopped = true;
      clearWorkletFallbackTimer();
      clearInterval(healthTimer);
      context.removeEventListener?.("statechange", onContextStateChange);
      audioTrack?.removeEventListener?.("mute", onTrackMute);
      audioTrack?.removeEventListener?.("unmute", onTrackUnmute);
      audioTrack?.removeEventListener?.("ended", onTrackEnded);

      teardownWorkletNode();

      if (scriptProcessor) {
        scriptProcessor.onaudioprocess = null;
        try {
          scriptProcessor.disconnect();
        } catch {
          // Ignore disconnect errors
        }
        scriptProcessor = null;
      }

      try {
        silentSink.disconnect();
        analyser.disconnect();
        compressor.disconnect();
        lowPass.disconnect();
        highPass.disconnect();
        source.disconnect();
      } catch {
        // Ignore teardown errors
      }
      for (const track of stream.getTracks()) {
        track.stop();
      }
      if (context.state !== "closed") {
        void context.close().catch(() => {});
      }
    },
  };
}
