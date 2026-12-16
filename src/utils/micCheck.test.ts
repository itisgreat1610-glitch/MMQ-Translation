import test from "node:test";
import assert from "node:assert/strict";
import {
  applyNoiseGate,
  computeNoiseGateThreshold,
  createNoiseGateState,
} from "./audioPcm";
import { base64ToUint8Array } from "./audioPlayback";
import { isValidDirection, type LangCode } from "./languagePairs";
import {
  PLAYBACK_NEVER_STARTED_MSG,
  createFrameStatsAccumulator,
  formatMicCheckReport,
  generateTestToneWavBase64,
  getMicCheckTargetLang,
  hasMicCheckQueryParam,
  recordFrameStat,
  resolvePlaybackOutcome,
  snapshotFrameStats,
  type MicCheckReportData,
} from "./micCheck";

test("hasMicCheckQueryParam detects ?miccheck=1 accurately", () => {
  assert.equal(hasMicCheckQueryParam("?miccheck=1"), true);
  assert.equal(hasMicCheckQueryParam("?room=ABCD&miccheck=1"), true);
  assert.equal(hasMicCheckQueryParam("?miccheck=0"), false);
  assert.equal(hasMicCheckQueryParam("?miccheck=true"), false);
  assert.equal(hasMicCheckQueryParam(""), false);
});

test("getMicCheckTargetLang always returns a server-valid direction", () => {
  const langs: LangCode[] = ["km", "vi", "zh", "en"];
  for (const src of langs) {
    const tgt = getMicCheckTargetLang(src);
    assert.notEqual(src, tgt);
    assert.equal(
      isValidDirection(src, tgt),
      true,
      `Expected ${src} -> ${tgt} to be a valid translation direction`
    );
  }
});

test("applyNoiseGate exposes accurate threshold across noise reduction levels", () => {
  const quiet = new Float32Array(160).fill(0.001);
  const loud = new Float32Array(160).fill(0.08);

  const offRes = applyNoiseGate(quiet, "off", createNoiseGateState());
  assert.equal(offRes.threshold, 0.012);
  assert.equal(offRes.gateOpen, false);

  const balState = createNoiseGateState();
  const expectedBalThreshold = computeNoiseGateThreshold("balanced", balState.noiseFloor);
  const balRes = applyNoiseGate(loud, "balanced", balState);
  assert.equal(balRes.threshold, expectedBalThreshold);
  assert.equal(balRes.gateOpen, true);

  const strongState = createNoiseGateState();
  const expectedStrongThreshold = computeNoiseGateThreshold(
    "strong",
    strongState.noiseFloor
  );
  const strongRes = applyNoiseGate(quiet, "strong", strongState);
  assert.equal(strongRes.threshold, expectedStrongThreshold);
  assert.equal(strongRes.gateOpen, false);
});

test("frame stats accumulator tracks frame counts, silence, levels, and gate state", () => {
  const acc = createFrameStatsAccumulator();
  const state = createNoiseGateState();

  // Frame 1: all zeros
  const zeroFrame = applyNoiseGate(new Float32Array(160), "balanced", state);
  recordFrameStat(acc, zeroFrame);

  // Frame 2: quiet room noise (below gate)
  const quietSamples = new Float32Array(160).fill(0.004);
  const quietFrame = applyNoiseGate(quietSamples, "balanced", state);
  recordFrameStat(acc, quietFrame);

  // Frame 3: clear speech (above gate)
  const speechSamples = new Float32Array(160);
  for (let i = 0; i < speechSamples.length; i++) {
    speechSamples[i] = Math.sin((2 * Math.PI * 440 * i) / 16000) * 0.1;
  }
  const speechFrame = applyNoiseGate(speechSamples, "balanced", state);
  recordFrameStat(acc, speechFrame);

  const snap = snapshotFrameStats(acc);
  assert.equal(snap.frameCount, 3);
  assert.equal(snap.allZeroFrames, 1);
  assert.equal(snap.gateEverOpened, true);
  assert.equal(snap.gateOpenFrames, 1);
  assert.ok(snap.rawPeakRms > 0.05);
  assert.ok(snap.rawAvgRms > 0 && snap.rawAvgRms < snap.rawPeakRms);
  assert.ok(snap.processedPeakRms > 0.04);
  assert.ok(snap.finalThreshold !== null && snap.finalThreshold >= 0.011);
  assert.ok(snap.minThreshold !== null && snap.maxThreshold !== null);
  assert.ok(snap.minThreshold <= snap.maxThreshold);
});

test("generateTestToneWavBase64 produces a valid audible 16kHz RIFF WAV", () => {
  const b64 = generateTestToneWavBase64(16000);
  const bytes = base64ToUint8Array(b64);

  // RIFF....WAVE header
  assert.ok(bytes.byteLength > 44);
  assert.equal(String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]), "RIFF");
  assert.equal(String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]), "WAVE");

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(view.getUint16(20, true), 1); // PCM
  assert.equal(view.getUint16(22, true), 1); // mono
  assert.equal(view.getUint32(24, true), 16000); // 16kHz
  assert.equal(view.getUint16(34, true), 16); // 16-bit

  // Verify non-zero audible signal in PCM data
  let maxAbs = 0;
  for (let offset = 44; offset + 1 < bytes.byteLength; offset += 2) {
    const sample = Math.abs(view.getInt16(offset, true));
    if (sample > maxAbs) maxAbs = sample;
  }
  assert.ok(maxAbs > 5000, `Expected audible test tone, got peak ${maxAbs}`);
});

test("resolvePlaybackOutcome never marks playback done when onStart never fired", () => {
  // Silent settlement without onStart or onError MUST fail with "Playback never started"
  const silentFail = resolvePlaybackOutcome({
    started: false,
    method: null,
    durationSec: null,
    error: null,
    timedOut: false,
    elapsedMs: 12,
  });
  assert.equal(silentFail.status, "error");
  assert.equal(silentFail.started, false);
  assert.equal(silentFail.method, "none");
  assert.equal(silentFail.settled, true);
  assert.equal(silentFail.error, PLAYBACK_NEVER_STARTED_MSG);
  assert.equal(silentFail.error, "Playback never started");

  // Successful playback with onStart fired
  const ok = resolvePlaybackOutcome({
    started: true,
    method: "web-audio",
    durationSec: 0.7,
    error: null,
    timedOut: false,
    elapsedMs: 710,
  });
  assert.equal(ok.status, "done");
  assert.equal(ok.started, true);
  assert.equal(ok.method, "web-audio");
  assert.equal(ok.settled, true);
  assert.equal(ok.error, null);

  // Explicit error reported by playBase64Audio
  const errored = resolvePlaybackOutcome({
    started: false,
    method: null,
    durationSec: null,
    error: "Browser blocked automatic sound playback.",
    timedOut: false,
    elapsedMs: 25,
  });
  assert.equal(errored.status, "error");
  assert.equal(errored.started, false);
  assert.equal(errored.error, "Browser blocked automatic sound playback.");

  // Timeout before settling
  const timedOut = resolvePlaybackOutcome({
    started: true,
    method: "web-audio",
    durationSec: 0.7,
    error: "Playback did not finish within 4s (shared AudioContext state: suspended).",
    timedOut: true,
    elapsedMs: 4000,
  });
  assert.equal(timedOut.status, "error");
  assert.equal(timedOut.settled, false);
  assert.match(timedOut.error ?? "", /did not finish within 4s/);
});

test("formatMicCheckReport includes all diagnostic sections and excludes sensitive data", () => {
  const sample: MicCheckReportData = {
    timestamp: "2026-12-16T13:00:00.000Z",
    environment: {
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) Safari/604.1",
      isSecureContext: true,
      protocol: "https:",
      hasMediaDevices: true,
      hasGetUserMedia: true,
      hasAudioContext: true,
      permissionQueryState: "unsupported",
    },
    health: {
      status: "ok",
      httpStatus: 200,
      ok: true,
      mode: "production",
      apiKeyConfigured: false,
      authEnabled: false,
      translationEnabled: true,
      error: null,
    },
    permission: {
      status: "error",
      errorName: "NotAllowedError",
      errorMessage: "Permission denied by user",
    },
    track: {
      readyState: "live",
      muted: false,
      sampleRate: 48000,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1,
      events: ["mute", "unmute"],
    },
    audioContext: {
      stateBeforeGetUserMedia: "suspended",
      stateAfterGetUserMedia: "suspended",
      stateAfterResume: "running",
      sampleRate: 48000,
      stateTransitions: ["running"],
      resumeError: null,
    },
    frames: {
      status: "done",
      noiseReduction: "balanced",
      durationMs: 5012,
      frameCount: 58,
      allZeroFrames: 0,
      rawPeakRms: 0.0821,
      rawAvgRms: 0.0214,
      processedPeakRms: 0.0795,
      processedAvgRms: 0.0156,
      gateEverOpened: true,
      gateOpenFrames: 24,
      initialThreshold: 0.0152,
      finalThreshold: 0.0138,
      minThreshold: 0.011,
      maxThreshold: 0.0152,
      error: null,
    },
    translateAudio: {
      status: "error",
      sourceLang: "km",
      targetLang: "en",
      httpStatus: 503,
      hasSpeech: null,
      error: "GEMINI_API_KEY is not configured on the server.",
      note: null,
    },
    playbackWhileMicOn: {
      status: "error",
      sharedContextStateBefore: "suspended",
      sharedContextStateAfter: "suspended",
      started: false,
      method: "none",
      durationSec: null,
      settled: true,
      elapsedMs: 260,
      error: PLAYBACK_NEVER_STARTED_MSG,
      note: null,
      heardByUser: "no",
    },
    playback: {
      status: "done",
      sharedContextStateBefore: "not-created",
      sharedContextStateAfterUnlock: "running",
      sharedContextStateAfter: "running",
      started: true,
      method: "web-audio",
      durationSec: 0.7,
      settled: true,
      elapsedMs: 720,
      error: null,
      heardByUser: "yes",
    },
  };

  const text = formatMicCheckReport(sample);

  assert.match(text, /MMQTranslator Mic Check Report/);
  assert.match(text, /Secure Context: Yes/);
  assert.match(text, /Safari\/604\.1/);
  assert.match(text, /Error Name: NotAllowedError/);
  assert.match(text, /Error Message: Permission denied by user/);
  assert.match(text, /readyState: live/);
  assert.match(text, /muted: No/);
  assert.match(text, /sampleRate: 48000 Hz/);
  assert.match(text, /echoCancellation: Yes/);
  assert.match(text, /State before getUserMedia: suspended/);
  assert.match(text, /State after getUserMedia: suspended/);
  assert.match(text, /State after resume\(\): running/);
  assert.match(text, /Frames Received: 58/);
  assert.match(text, /Before Processing \(raw RMS\): peak=0\.0821 avg=0\.0214/);
  assert.match(text, /After Processing \(output RMS\): peak=0\.0795 avg=0\.0156/);
  assert.match(text, /Speech-Gate Threshold: final=0\.0138/);
  assert.match(text, /Gate Ever Opened: Yes \(24\/58 frames\)/);
  assert.match(text, /HTTP Status: 503/);
  assert.match(text, /GEMINI_API_KEY is not configured/);
  assert.match(text, /\[Playback While Mic Is On \(playBase64Audio, no new tap\)\]/);
  assert.match(text, /Shared AudioContext state: suspended -> suspended/);
  assert.match(text, /Started: No/);
  assert.match(text, /Error: Playback never started/);
  assert.match(text, /Did you hear it\?: No/);
  assert.match(text, /\[Playback Button Test \(playBase64Audio, inside tap\)\]/);
  assert.match(text, /Started: Yes/);
  assert.match(text, /Playback Method: web-audio/);
  assert.match(text, /Did you hear it\?: Yes/);

  // Privacy guard: must not include audio payloads, cookies, or key values
  assert.doesNotMatch(text, /data:audio|RIFF|cookie|AIza/i);
});
