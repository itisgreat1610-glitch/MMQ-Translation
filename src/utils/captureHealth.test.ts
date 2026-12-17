import test from "node:test";
import assert from "node:assert/strict";
import {
  CaptureHealthTracker,
  NO_FRAMES_TIMEOUT_MS,
  ZERO_AUDIO_TIMEOUT_MS,
} from "./captureHealth";
import { startNoiseReducedCapture } from "./audioCapture";

test("CaptureHealthTracker flags no frames after 2s and recovers on non-zero frame", () => {
  const tracker = new CaptureHealthTracker(1000);
  assert.equal(tracker.checkTimers(2500), null);

  const issue = tracker.checkTimers(1000 + NO_FRAMES_TIMEOUT_MS);
  assert.ok(issue);
  assert.equal(issue.code, "no_frames");

  // Does not spam duplicate issue
  assert.equal(tracker.checkTimers(1000 + NO_FRAMES_TIMEOUT_MS + 500), null);

  // Recovers when real audio frame arrives
  const rec = tracker.onFrame(0.02, 4000);
  assert.equal(rec.issue, null);
  assert.equal(rec.recovered, true);
});

test("CaptureHealthTracker flags 3s of all-zero samples and clears on real audio", () => {
  const tracker = new CaptureHealthTracker(1000);
  assert.equal(tracker.onFrame(0, 1200).issue, null);
  assert.equal(tracker.onFrame(0, 3500).issue, null);

  const zeroIssue = tracker.onFrame(0, 1200 + ZERO_AUDIO_TIMEOUT_MS);
  assert.ok(zeroIssue.issue);
  assert.equal(zeroIssue.issue.code, "silent_zeros");

  const recovered = tracker.onFrame(0.015, 5000);
  assert.equal(recovered.recovered, true);
});

test("CaptureHealthTracker watches track mute/end and context suspended/interrupted", () => {
  const tracker = new CaptureHealthTracker(1000);

  const muteIssue = tracker.onTrackMute();
  assert.equal(muteIssue?.code, "track_muted");
  assert.equal(muteIssue?.fatal, false);
  assert.equal(tracker.onTrackUnmute(), true);

  const intUpdate = tracker.onContextStateChange("interrupted");
  assert.equal(intUpdate.issue?.code, "context_interrupted");
  const resumeUpdate = tracker.onContextStateChange("running");
  assert.equal(resumeUpdate.recovered, true);

  const endIssue = tracker.onTrackEnded();
  assert.equal(endIssue?.code, "track_ended");
  assert.equal(endIssue?.fatal, true);
});

test("CaptureHealthTracker.resetClock clears no_frames timer after async startup or fallback", () => {
  const tracker = new CaptureHealthTracker(1000);
  assert.equal(tracker.checkTimers(1000 + NO_FRAMES_TIMEOUT_MS)?.code, "no_frames");

  tracker.resetClock(5000);
  assert.equal(tracker.checkTimers(6500), null);
  assert.equal(tracker.checkTimers(5000 + NO_FRAMES_TIMEOUT_MS)?.code, "no_frames");
});

test("startNoiseReducedCapture hot-swaps from a silent AudioWorklet to ScriptProcessorNode and kicks a frozen AudioContext", async () => {
  const origNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const origWorkletNode = Object.getOwnPropertyDescriptor(
    globalThis,
    "AudioWorkletNode"
  );

  let suspendCalls = 0;
  let resumeCalls = 0;
  let scriptProcessorHandler:
    | ((ev: { inputBuffer: { getChannelData: (c: number) => Float32Array } }) => void)
    | null = null;
  let receivedFrames = 0;

  class FakeAudioWorkletNode {
    port = {
      onmessage: null as ((ev: MessageEvent) => void) | null,
      postMessage: () => {},
    };
    onprocessorerror: (() => void) | null = null;
    connect() {}
    disconnect() {}
  }

  const fakeTrack = {
    muted: false,
    stop: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const fakeStream = {
    getTracks: () => [fakeTrack],
    getAudioTracks: () => [fakeTrack],
  } as unknown as MediaStream;

  const makeNode = () => ({
    connect() {},
    disconnect() {},
    frequency: { value: 0 },
    Q: { value: 0 },
    threshold: { value: 0 },
    knee: { value: 0 },
    ratio: { value: 0 },
    attack: { value: 0 },
    release: { value: 0 },
    gain: { value: 1 },
    fftSize: 256,
    type: "highpass",
  });

  let ctxState: AudioContextState = "running";
  const fakeContext = {
    get state(): AudioContextState {
      return ctxState;
    },
    sampleRate: 48000,
    currentTime: 0, // frozen clock simulation (iOS Safari)
    destination: makeNode(),
    audioWorklet: {
      addModule: async () => {},
    },
    async suspend() {
      suspendCalls += 1;
      ctxState = "suspended";
    },
    async resume() {
      resumeCalls += 1;
      ctxState = "running";
    },
    async close() {
      ctxState = "closed";
    },
    addEventListener() {},
    removeEventListener() {},
    createMediaStreamSource: () => makeNode(),
    createBiquadFilter: () => makeNode(),
    createDynamicsCompressor: () => makeNode(),
    createAnalyser: () => makeNode(),
    createGain: () => makeNode(),
    createScriptProcessor: () => {
      const sp = {
        ...makeNode(),
        set onaudioprocess(
          fn:
            | ((ev: { inputBuffer: { getChannelData: (c: number) => Float32Array } }) => void)
            | null
        ) {
          scriptProcessorHandler = fn;
        },
        get onaudioprocess() {
          return scriptProcessorHandler;
        },
      };
      return sp;
    },
  } as unknown as AudioContext;

  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia: async () => fakeStream,
      },
    },
  });
  Object.defineProperty(globalThis, "AudioWorkletNode", {
    configurable: true,
    value: FakeAudioWorkletNode,
  });

  try {
    const capture = await startNoiseReducedCapture({
      noiseReduction: "balanced",
      context: fakeContext,
      workletFallbackTimeoutMs: 40,
      onAudioFrame: () => {
        receivedFrames += 1;
      },
    });

    assert.equal(capture.processorMode, "worklet");

    // Wait past the worklet startup fallback timeout with 0 worklet frames arriving
    await new Promise((r) => setTimeout(r, 90));

    assert.equal(capture.processorMode, "script-processor");
    assert.ok(suspendCalls >= 1, "Expected frozen iOS clock to be kicked via suspend()");
    assert.ok(resumeCalls >= 1, "Expected frozen iOS clock to be resumed");
    assert.ok(scriptProcessorHandler !== null);

    // Feed a frame through the fallback ScriptProcessorNode
    const handler = scriptProcessorHandler as
      | ((ev: { inputBuffer: { getChannelData: (c: number) => Float32Array } }) => void)
      | null;
    assert.ok(handler !== null);
    handler({
      inputBuffer: {
        getChannelData: () => new Float32Array(4096).fill(0.05),
      },
    });
    assert.equal(receivedFrames, 1);

    capture.stop();
  } finally {
    if (origNavigator) {
      Object.defineProperty(globalThis, "navigator", origNavigator);
    }
    if (origWorkletNode) {
      Object.defineProperty(globalThis, "AudioWorkletNode", origWorkletNode);
    } else {
      delete (globalThis as Record<string, unknown>).AudioWorkletNode;
    }
  }
});
