import {
  encodeFloat32ToWavBase64,
  type NoiseGateResult,
  type NoiseReductionLevel,
} from "./audioPcm";
import type { LangCode } from "./languagePairs";

export const MIC_CHECK_DURATION_MS = 5000;

export function hasMicCheckQueryParam(search: string): boolean {
  try {
    const params = new URLSearchParams(search);
    return params.get("miccheck") === "1";
  } catch {
    return false;
  }
}

/**
 * Picks a server-valid target language for /api/translate-audio given the
 * language the user is speaking during the Mic Check.
 */
export function getMicCheckTargetLang(source: LangCode): LangCode {
  switch (source) {
    case "km":
      return "en";
    case "vi":
      return "km";
    case "zh":
      return "en";
    case "en":
      return "km";
  }
}

export interface FrameStatsAccumulator {
  frameCount: number;
  allZeroFrames: number;
  rawPeakRms: number;
  rawSumRms: number;
  processedPeakRms: number;
  processedSumRms: number;
  gateEverOpened: boolean;
  gateOpenFrames: number;
  initialThreshold: number | null;
  finalThreshold: number | null;
  minThreshold: number | null;
  maxThreshold: number | null;
}

export interface FrameStatsSnapshot {
  frameCount: number;
  allZeroFrames: number;
  rawPeakRms: number;
  rawAvgRms: number;
  processedPeakRms: number;
  processedAvgRms: number;
  gateEverOpened: boolean;
  gateOpenFrames: number;
  initialThreshold: number | null;
  finalThreshold: number | null;
  minThreshold: number | null;
  maxThreshold: number | null;
}

export function createFrameStatsAccumulator(): FrameStatsAccumulator {
  return {
    frameCount: 0,
    allZeroFrames: 0,
    rawPeakRms: 0,
    rawSumRms: 0,
    processedPeakRms: 0,
    processedSumRms: 0,
    gateEverOpened: false,
    gateOpenFrames: 0,
    initialThreshold: null,
    finalThreshold: null,
    minThreshold: null,
    maxThreshold: null,
  };
}

export function recordFrameStat(
  acc: FrameStatsAccumulator,
  frame: NoiseGateResult
): void {
  acc.frameCount += 1;
  if (frame.rawRms === 0) {
    acc.allZeroFrames += 1;
  }
  if (frame.rawRms > acc.rawPeakRms) {
    acc.rawPeakRms = frame.rawRms;
  }
  acc.rawSumRms += frame.rawRms;

  if (frame.outputRms > acc.processedPeakRms) {
    acc.processedPeakRms = frame.outputRms;
  }
  acc.processedSumRms += frame.outputRms;

  if (frame.gateOpen) {
    acc.gateEverOpened = true;
    acc.gateOpenFrames += 1;
  }

  if (Number.isFinite(frame.threshold)) {
    if (acc.initialThreshold === null) {
      acc.initialThreshold = frame.threshold;
    }
    acc.finalThreshold = frame.threshold;
    if (acc.minThreshold === null || frame.threshold < acc.minThreshold) {
      acc.minThreshold = frame.threshold;
    }
    if (acc.maxThreshold === null || frame.threshold > acc.maxThreshold) {
      acc.maxThreshold = frame.threshold;
    }
  }
}

export function snapshotFrameStats(
  acc: FrameStatsAccumulator
): FrameStatsSnapshot {
  const count = acc.frameCount;
  return {
    frameCount: count,
    allZeroFrames: acc.allZeroFrames,
    rawPeakRms: acc.rawPeakRms,
    rawAvgRms: count > 0 ? acc.rawSumRms / count : 0,
    processedPeakRms: acc.processedPeakRms,
    processedAvgRms: count > 0 ? acc.processedSumRms / count : 0,
    gateEverOpened: acc.gateEverOpened,
    gateOpenFrames: acc.gateOpenFrames,
    initialThreshold: acc.initialThreshold,
    finalThreshold: acc.finalThreshold,
    minThreshold: acc.minThreshold,
    maxThreshold: acc.maxThreshold,
  };
}

/**
 * Generates a short, clear two-note WAV chime (C5 -> E5, ~0.7s) encoded as
 * Base64 so the test playback exercises the exact playBase64Audio path without
 * requiring network access or an API key.
 */
export function generateTestToneWavBase64(sampleRate = 16000): string {
  const note1Sec = 0.28;
  const note2Sec = 0.42;
  const totalSamples = Math.round((note1Sec + note2Sec) * sampleRate);
  const splitSample = Math.round(note1Sec * sampleRate);
  const fadeSamples = Math.max(1, Math.round(0.015 * sampleRate));
  const samples = new Float32Array(totalSamples);

  const amplitude = 0.35;
  const freq1 = 523.25; // C5
  const freq2 = 659.25; // E5

  for (let i = 0; i < totalSamples; i += 1) {
    const isFirst = i < splitSample;
    const localIdx = isFirst ? i : i - splitSample;
    const noteLen = isFirst ? splitSample : totalSamples - splitSample;
    const freq = isFirst ? freq1 : freq2;

    let env = 1;
    if (localIdx < fadeSamples) {
      env = localIdx / fadeSamples;
    } else if (localIdx > noteLen - fadeSamples) {
      env = Math.max(0, (noteLen - localIdx) / fadeSamples);
    }

    const t = localIdx / sampleRate;
    samples[i] = Math.sin(2 * Math.PI * freq * t) * amplitude * env;
  }

  return encodeFloat32ToWavBase64(samples, sampleRate);
}

export interface MicCheckEnvironment {
  userAgent: string;
  isSecureContext: boolean;
  protocol: string;
  hasMediaDevices: boolean;
  hasGetUserMedia: boolean;
  hasAudioContext: boolean;
  permissionQueryState: string;
}

export interface MicCheckHealthResult {
  status: "idle" | "running" | "ok" | "error";
  httpStatus: number | null;
  ok: boolean | null;
  mode: string | null;
  apiKeyConfigured: boolean | null;
  authEnabled: boolean | null;
  translationEnabled: boolean | null;
  error: string | null;
}

export interface MicCheckPermissionResult {
  status: "idle" | "running" | "granted" | "error";
  errorName: string | null;
  errorMessage: string | null;
}

export interface MicCheckTrackResult {
  readyState: string | null;
  muted: boolean | null;
  sampleRate: number | null;
  echoCancellation: boolean | null;
  noiseSuppression: boolean | null;
  autoGainControl: boolean | null;
  channelCount: number | null;
  events: string[];
}

export interface MicCheckAudioContextResult {
  stateBeforeGetUserMedia: string | null;
  stateAfterGetUserMedia: string | null;
  stateAfterResume: string | null;
  sampleRate: number | null;
  processorMode?: string | null;
  stateTransitions: string[];
  resumeError: string | null;
}

export interface MicCheckFramesResult extends FrameStatsSnapshot {
  status: "idle" | "recording" | "done" | "skipped" | "error";
  noiseReduction: NoiseReductionLevel;
  durationMs: number;
  error: string | null;
}

export interface MicCheckTranslateResult {
  status: "idle" | "running" | "done" | "skipped" | "error";
  sourceLang: LangCode;
  targetLang: LangCode;
  httpStatus: number | null;
  hasSpeech: boolean | null;
  error: string | null;
  note: string | null;
}

export const PLAYBACK_NEVER_STARTED_MSG = "Playback never started";

export interface PlaybackOutcomeInput {
  started: boolean;
  method: "web-audio" | "html-audio" | null;
  durationSec: number | null;
  error: string | null;
  timedOut: boolean;
  elapsedMs: number;
}

export interface PlaybackOutcomeResult {
  status: "done" | "error";
  started: boolean;
  method: "web-audio" | "html-audio" | "none";
  durationSec: number | null;
  settled: boolean;
  elapsedMs: number;
  error: string | null;
}

/**
 * Resolves the final diagnostic outcome of a playBase64Audio run.
 * playBase64Audio can settle without calling onStart or onError; never report
 * "done" ("Played") unless onStart actually fired without an error or timeout.
 */
export function resolvePlaybackOutcome(
  input: PlaybackOutcomeInput
): PlaybackOutcomeResult {
  if (input.timedOut) {
    return {
      status: "error",
      started: input.started,
      method: input.method ?? "none",
      durationSec: input.durationSec,
      settled: false,
      elapsedMs: input.elapsedMs,
      error: input.error ?? "Playback did not finish in time.",
    };
  }

  if (input.error) {
    return {
      status: "error",
      started: input.started,
      method: input.method ?? "none",
      durationSec: input.durationSec,
      settled: true,
      elapsedMs: input.elapsedMs,
      error: input.error,
    };
  }

  if (!input.started) {
    return {
      status: "error",
      started: false,
      method: "none",
      durationSec: null,
      settled: true,
      elapsedMs: input.elapsedMs,
      error: PLAYBACK_NEVER_STARTED_MSG,
    };
  }

  return {
    status: "done",
    started: true,
    method: input.method ?? "web-audio",
    durationSec: input.durationSec,
    settled: true,
    elapsedMs: input.elapsedMs,
    error: null,
  };
}

export interface MicCheckPlaybackWhileMicOnResult {
  status: "idle" | "playing" | "done" | "skipped" | "error";
  sharedContextStateBefore: string | null;
  sharedContextStateAfter: string | null;
  started: boolean | null;
  method: "web-audio" | "html-audio" | "none" | null;
  durationSec: number | null;
  settled: boolean | null;
  elapsedMs: number | null;
  error: string | null;
  note: string | null;
  heardByUser: "yes" | "no" | null;
}

export interface MicCheckPlaybackResult {
  status: "idle" | "playing" | "done" | "error";
  sharedContextStateBefore: string | null;
  sharedContextStateAfterUnlock: string | null;
  sharedContextStateAfter: string | null;
  started: boolean | null;
  method: "web-audio" | "html-audio" | "none" | null;
  durationSec: number | null;
  settled: boolean | null;
  elapsedMs: number | null;
  error: string | null;
  heardByUser: "yes" | "no" | null;
}

export interface MicCheckReportData {
  timestamp: string;
  environment: MicCheckEnvironment;
  health: MicCheckHealthResult;
  permission: MicCheckPermissionResult;
  track: MicCheckTrackResult;
  audioContext: MicCheckAudioContextResult;
  frames: MicCheckFramesResult;
  translateAudio: MicCheckTranslateResult;
  playbackWhileMicOn: MicCheckPlaybackWhileMicOnResult;
  playback: MicCheckPlaybackResult;
}

function fmtBool(val: boolean | null | undefined): string {
  if (val === true) return "Yes";
  if (val === false) return "No";
  return "n/a";
}

function fmtNum(val: number | null | undefined, digits = 4): string {
  if (typeof val !== "number" || !Number.isFinite(val)) return "n/a";
  return val.toFixed(digits);
}

function fmtOpt(val: string | number | null | undefined): string {
  if (val === null || val === undefined || val === "") return "n/a";
  return String(val);
}

/**
 * Formats the diagnostic check results as plain text for sharing with support.
 * Never includes audio data, cookies, tokens, API keys, or spoken transcripts.
 */
export function formatMicCheckReport(data: MicCheckReportData): string {
  const lines: string[] = [
    "MMQTranslator Mic Check Report",
    `Timestamp: ${data.timestamp}`,
    "",
    "[Environment]",
    `User-Agent: ${data.environment.userAgent}`,
    `Secure Context: ${fmtBool(data.environment.isSecureContext)}`,
    `Protocol: ${fmtOpt(data.environment.protocol)}`,
    `mediaDevices available: ${fmtBool(data.environment.hasMediaDevices)}`,
    `getUserMedia available: ${fmtBool(data.environment.hasGetUserMedia)}`,
    `AudioContext available: ${fmtBool(data.environment.hasAudioContext)}`,
    `Permissions API (microphone): ${fmtOpt(data.environment.permissionQueryState)}`,
    "",
    "[Server Health (/api/health)]",
    `Status: ${data.health.status}`,
    `HTTP Status: ${fmtOpt(data.health.httpStatus)}`,
    `OK: ${fmtBool(data.health.ok)}`,
    `Mode: ${fmtOpt(data.health.mode)}`,
    `API Key Configured: ${fmtBool(data.health.apiKeyConfigured)}`,
    `Auth Enabled: ${fmtBool(data.health.authEnabled)}`,
    `Translation Enabled: ${fmtBool(data.health.translationEnabled)}`,
    `Error: ${fmtOpt(data.health.error)}`,
    "",
    "[Microphone Permission]",
    `Result: ${data.permission.status}`,
    `Error Name: ${fmtOpt(data.permission.errorName)}`,
    `Error Message: ${fmtOpt(data.permission.errorMessage)}`,
    "",
    "[Audio Track]",
    `readyState: ${fmtOpt(data.track.readyState)}`,
    `muted: ${fmtBool(data.track.muted)}`,
    `sampleRate: ${data.track.sampleRate !== null ? `${data.track.sampleRate} Hz` : "n/a"}`,
    `echoCancellation: ${fmtBool(data.track.echoCancellation)}`,
    `noiseSuppression: ${fmtBool(data.track.noiseSuppression)}`,
    `autoGainControl: ${fmtBool(data.track.autoGainControl)}`,
    `channelCount: ${fmtOpt(data.track.channelCount)}`,
    `Track events: ${data.track.events.length > 0 ? data.track.events.join(", ") : "none"}`,
    "",
    "[AudioContext]",
    `State before getUserMedia: ${fmtOpt(data.audioContext.stateBeforeGetUserMedia)}`,
    `State after getUserMedia: ${fmtOpt(data.audioContext.stateAfterGetUserMedia)}`,
    `State after resume(): ${fmtOpt(data.audioContext.stateAfterResume)}`,
    `Sample Rate: ${data.audioContext.sampleRate !== null ? `${data.audioContext.sampleRate} Hz` : "n/a"}`,
    `Capture Processor: ${fmtOpt(data.audioContext.processorMode)}`,
    `State changes during check: ${
      data.audioContext.stateTransitions.length > 0
        ? data.audioContext.stateTransitions.join(" -> ")
        : "none"
    }`,
    `Resume Error: ${fmtOpt(data.audioContext.resumeError)}`,
    "",
    "[Audio Frames & Levels]",
    `Status: ${data.frames.status}`,
    `Noise Reduction: ${data.frames.noiseReduction}`,
    `Recorded Duration: ${data.frames.durationMs > 0 ? `${(data.frames.durationMs / 1000).toFixed(1)} s` : "n/a"}`,
    `Frames Received: ${data.frames.frameCount}`,
    `All-Zero Frames: ${data.frames.allZeroFrames}`,
    `Before Processing (raw RMS): peak=${fmtNum(data.frames.rawPeakRms)} avg=${fmtNum(data.frames.rawAvgRms)}`,
    `After Processing (output RMS): peak=${fmtNum(data.frames.processedPeakRms)} avg=${fmtNum(data.frames.processedAvgRms)}`,
    `Speech-Gate Threshold: final=${fmtNum(data.frames.finalThreshold)} (min=${fmtNum(data.frames.minThreshold)}, max=${fmtNum(data.frames.maxThreshold)})`,
    `Gate Ever Opened: ${fmtBool(data.frames.gateEverOpened)} (${data.frames.gateOpenFrames}/${data.frames.frameCount} frames)`,
    `Error: ${fmtOpt(data.frames.error)}`,
    "",
    "[Audio Translation (/api/translate-audio)]",
    `Status: ${data.translateAudio.status}`,
    `Direction: ${data.translateAudio.sourceLang} -> ${data.translateAudio.targetLang}`,
    `HTTP Status: ${fmtOpt(data.translateAudio.httpStatus)}`,
    `hasSpeech: ${fmtBool(data.translateAudio.hasSpeech)}`,
    `Error: ${fmtOpt(data.translateAudio.error)}`,
    `Note: ${fmtOpt(data.translateAudio.note)}`,
    "",
    "[Playback While Mic Is On (playBase64Audio, no new tap)]",
    `Status: ${data.playbackWhileMicOn.status}`,
    `Shared AudioContext state: ${fmtOpt(data.playbackWhileMicOn.sharedContextStateBefore)} -> ${fmtOpt(data.playbackWhileMicOn.sharedContextStateAfter)}`,
    `Started: ${fmtBool(data.playbackWhileMicOn.started)}`,
    `Playback Method: ${fmtOpt(data.playbackWhileMicOn.method)}`,
    `Duration: ${data.playbackWhileMicOn.durationSec !== null ? `${data.playbackWhileMicOn.durationSec.toFixed(2)} s` : "n/a"}`,
    `Finished: ${fmtBool(data.playbackWhileMicOn.settled)}`,
    `Elapsed: ${data.playbackWhileMicOn.elapsedMs !== null ? `${data.playbackWhileMicOn.elapsedMs} ms` : "n/a"}`,
    `Error: ${fmtOpt(data.playbackWhileMicOn.error)}`,
    `Note: ${fmtOpt(data.playbackWhileMicOn.note)}`,
    `Did you hear it?: ${
      data.playbackWhileMicOn.heardByUser === "yes"
        ? "Yes"
        : data.playbackWhileMicOn.heardByUser === "no"
          ? "No"
          : "Not answered"
    }`,
    "",
    "[Playback Button Test (playBase64Audio, inside tap)]",
    `Status: ${data.playback.status}`,
    `Shared AudioContext before unlock: ${fmtOpt(data.playback.sharedContextStateBefore)}`,
    `Shared AudioContext after unlock: ${fmtOpt(data.playback.sharedContextStateAfterUnlock)}`,
    `Shared AudioContext after playback: ${fmtOpt(data.playback.sharedContextStateAfter)}`,
    `Started: ${fmtBool(data.playback.started)}`,
    `Playback Method: ${fmtOpt(data.playback.method)}`,
    `Duration: ${data.playback.durationSec !== null ? `${data.playback.durationSec.toFixed(2)} s` : "n/a"}`,
    `Finished: ${fmtBool(data.playback.settled)}`,
    `Elapsed: ${data.playback.elapsedMs !== null ? `${data.playback.elapsedMs} ms` : "n/a"}`,
    `Error: ${fmtOpt(data.playback.error)}`,
    `Did you hear it?: ${
      data.playback.heardByUser === "yes"
        ? "Yes"
        : data.playback.heardByUser === "no"
          ? "No"
          : "Not answered"
    }`,
  ];

  return lines.join("\n");
}
