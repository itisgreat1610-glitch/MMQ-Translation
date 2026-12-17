import test from "node:test";
import assert from "node:assert/strict";
import {
  INITIAL_CONVERSATION_STATE,
  buildConversationSession,
  buildRecentConversationContext,
  canSendSide,
  canStartSide,
  getTurnLanguages,
  isCancelAvailable,
  isSideMicDisabled,
  resolveHandsFreeSideTap,
  resolveSideForDetectedLang,
  resolveSideLanguageSelection,
  transitionConversation,
  type ConversationTurn,
} from "./conversationState";
import {
  LIVE_MAX_BUFFER_SECONDS,
  MIN_STOP_DRAIN_SAMPLES,
  SAMPLE_RATE_16K,
  TurnAudioBuffer,
} from "./turnBuffer";
import { ScreenWakeLockController } from "./wakeLock";

test("conversation state follows idle -> recording -> translating -> speaking -> idle", () => {
  let state = INITIAL_CONVERSATION_STATE;
  assert.equal(canStartSide(state, "a"), true);
  assert.equal(canStartSide(state, "b"), true);
  assert.equal(isSideMicDisabled(state, "a"), false);
  assert.equal(isSideMicDisabled(state, "b"), false);
  assert.equal(isCancelAvailable(state), false);

  // Person A starts recording: B is disabled, A can send, Cancel is visible
  state = transitionConversation(state, { type: "START_RECORDING", side: "a" });
  assert.deepEqual(state, { phase: "recording", activeSide: "a", handsFree: false });
  assert.equal(canSendSide(state, "a"), true);
  assert.equal(canSendSide(state, "b"), false);
  assert.equal(isSideMicDisabled(state, "a"), false);
  assert.equal(isSideMicDisabled(state, "b"), true);
  assert.equal(isCancelAvailable(state), true);

  // Trying to start B while A is recording is ignored
  const ignored = transitionConversation(state, {
    type: "START_RECORDING",
    side: "b",
  });
  assert.deepEqual(ignored, state);

  // Translating: both mic buttons disabled, Cancel stays visible
  state = transitionConversation(state, { type: "START_TRANSLATING" });
  assert.deepEqual(state, { phase: "translating", activeSide: "a", handsFree: false });
  assert.equal(isSideMicDisabled(state, "a"), true);
  assert.equal(isSideMicDisabled(state, "b"), true);
  assert.equal(isCancelAvailable(state), true);

  // Speaking: both mic buttons stay disabled (mic ignored while speaking)
  state = transitionConversation(state, { type: "START_SPEAKING" });
  assert.deepEqual(state, { phase: "speaking", activeSide: "a", handsFree: false });
  assert.equal(isSideMicDisabled(state, "a"), true);
  assert.equal(isSideMicDisabled(state, "b"), true);
  assert.equal(isCancelAvailable(state), true);

  // Finish turn returns cleanly to idle
  state = transitionConversation(state, { type: "FINISH_TURN" });
  assert.deepEqual(state, INITIAL_CONVERSATION_STATE);
  assert.equal(isSideMicDisabled(state, "a"), false);
  assert.equal(isSideMicDisabled(state, "b"), false);
  assert.equal(isCancelAvailable(state), false);
});

test("CANCEL resets conversation state to idle from any active phase", () => {
  const recording = transitionConversation(INITIAL_CONVERSATION_STATE, {
    type: "START_RECORDING",
    side: "b",
  });
  const translating = transitionConversation(recording, {
    type: "START_TRANSLATING",
  });
  const speaking = transitionConversation(translating, {
    type: "START_SPEAKING",
  });

  assert.deepEqual(
    transitionConversation(recording, { type: "CANCEL" }),
    INITIAL_CONVERSATION_STATE
  );
  assert.deepEqual(
    transitionConversation(translating, { type: "CANCEL" }),
    INITIAL_CONVERSATION_STATE
  );
  assert.deepEqual(
    transitionConversation(speaking, { type: "CANCEL" }),
    INITIAL_CONVERSATION_STATE
  );
});

test("resolveSideLanguageSelection allows any two different languages and swaps on collision", () => {
  assert.deepEqual(resolveSideLanguageSelection("km", "vi", "b", "zh"), {
    langA: "km",
    langB: "zh",
  });
  assert.deepEqual(resolveSideLanguageSelection("km", "zh", "a", "zh"), {
    langA: "zh",
    langB: "km",
  });
  assert.deepEqual(resolveSideLanguageSelection("vi", "en", "b", "vi"), {
    langA: "en",
    langB: "vi",
  });
  assert.deepEqual(getTurnLanguages("km", "zh", "a"), {
    sourceLang: "km",
    targetLang: "zh",
  });
  assert.deepEqual(getTurnLanguages("km", "zh", "b"), {
    sourceLang: "zh",
    targetLang: "km",
  });
});

test("buildRecentConversationContext and buildConversationSession preserve both directions", () => {
  const turns: ConversationTurn[] = [
    {
      id: "t1",
      speakerSide: "a",
      sourceLang: "km",
      targetLang: "zh",
      sourceText: "សួស្តី",
      translatedText: "你好",
      offsetSeconds: 2,
    },
    {
      id: "t2",
      speakerSide: "b",
      sourceLang: "zh",
      targetLang: "km",
      sourceText: "你好，请坐。",
      translatedText: "សួស្តី សូមអង្គុយ។",
      offsetSeconds: 8,
    },
    {
      id: "t3",
      speakerSide: "a",
      sourceLang: "km",
      targetLang: "zh",
      sourceText: "អរគុណច្រើន",
      translatedText: "非常感谢",
      offsetSeconds: 15,
    },
    {
      id: "t4",
      speakerSide: "b",
      sourceLang: "zh",
      targetLang: "km",
      sourceText: "不客气",
      translatedText: "មិនអីទេ",
      offsetSeconds: 21,
    },
  ];

  const recent = buildRecentConversationContext(turns, 3);
  assert.equal(recent.length, 3);
  assert.equal(recent[0].sourceText, "你好，请坐。");
  assert.equal(recent[1].sourceText, "អរគុណច្រើន");
  assert.equal(recent[2].sourceText, "不客气");

  const dir = { pairId: "km-zh" as const, source: "km" as const, target: "zh" as const };
  const session = buildConversationSession(
    turns,
    dir,
    "Khmer ↔ Chinese",
    25,
    new Date("2026-05-01T10:00:00Z")
  );
  assert.equal(session.segments.length, 4);
  assert.equal(session.segments[0].sourceLang, "km");
  assert.equal(session.segments[0].targetLang, "zh");
  assert.equal(session.segments[1].sourceLang, "zh");
  assert.equal(session.segments[1].targetLang, "km");
  assert.equal(session.durationSeconds, 40);
});

test("ScreenWakeLockController acquires, re-acquires on visibilitychange, and releases cleanly", async () => {
  let requests = 0;
  let releases = 0;
  let visibilityListeners: (() => void)[] = [];
  let releaseListeners: (() => void)[] = [];
  let visibilityState = "visible";

  const fakeDoc = {
    get visibilityState() {
      return visibilityState;
    },
    addEventListener(_ev: "visibilitychange", fn: () => void) {
      visibilityListeners.push(fn);
    },
    removeEventListener(_ev: "visibilitychange", fn: () => void) {
      visibilityListeners = visibilityListeners.filter((l) => l !== fn);
    },
  };

  const fakeNav = {
    wakeLock: {
      async request(type: "screen") {
        assert.equal(type, "screen");
        requests += 1;
        const sentinel = {
          released: false,
          async release() {
            this.released = true;
            releases += 1;
          },
          addEventListener(_ev: "release", fn: () => void) {
            releaseListeners.push(fn);
          },
          removeEventListener(_ev: "release", fn: () => void) {
            releaseListeners = releaseListeners.filter((l) => l !== fn);
          },
        };
        return sentinel;
      },
    },
  };

  const ctrl = new ScreenWakeLockController({ nav: fakeNav, doc: fakeDoc });
  assert.equal(ctrl.isSupported(), true);
  assert.equal(await ctrl.start(), true);
  assert.equal(requests, 1);
  assert.equal(ctrl.isHeld(), true);

  // Browser releases wake lock when backgrounded, then tab becomes visible again
  for (const fn of [...releaseListeners]) fn();
  assert.equal(ctrl.isHeld(), false);
  visibilityState = "visible";
  for (const fn of [...visibilityListeners]) fn();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(requests, 2);
  assert.equal(ctrl.isHeld(), true);

  await ctrl.stop();
  assert.equal(releases, 1);
  assert.equal(ctrl.isHeld(), false);
  assert.equal(visibilityListeners.length, 0);
});

test("hands-free mode loops back to listening after each turn, handles unsure side tap, and stops cleanly", () => {
  let state = transitionConversation(INITIAL_CONVERSATION_STATE, {
    type: "START_HANDS_FREE",
  });
  assert.deepEqual(state, { phase: "recording", activeSide: null, handsFree: true });
  // Both buttons stay enabled as manual fallback while hands-free listens
  assert.equal(isSideMicDisabled(state, "a"), false);
  assert.equal(isSideMicDisabled(state, "b"), false);

  // Auto-detect turn: translating -> speaking -> loops back to hands-free recording
  state = transitionConversation(state, { type: "START_TRANSLATING", side: null });
  assert.equal(isSideMicDisabled(state, "a"), true);
  assert.equal(isSideMicDisabled(state, "b"), true);
  state = transitionConversation(state, { type: "START_SPEAKING", side: "b" });
  assert.deepEqual(state, { phase: "speaking", activeSide: "b", handsFree: true });
  state = transitionConversation(state, { type: "FINISH_TURN" });
  assert.deepEqual(state, { phase: "recording", activeSide: null, handsFree: true });

  // Unsure turn: both buttons enabled so speaker taps their side -> translates -> speaks -> resumes hands-free
  state = transitionConversation(state, { type: "START_TRANSLATING", side: null });
  state = transitionConversation(state, { type: "MARK_UNSURE" });
  assert.deepEqual(state, { phase: "unsure", activeSide: null, handsFree: true });
  assert.equal(isSideMicDisabled(state, "a"), false);
  assert.equal(isSideMicDisabled(state, "b"), false);
  assert.equal(isCancelAvailable(state), true);

  state = transitionConversation(state, { type: "START_TRANSLATING", side: "a" });
  state = transitionConversation(state, { type: "START_SPEAKING", side: "a" });
  state = transitionConversation(state, { type: "FINISH_TURN" });
  assert.deepEqual(state, { phase: "recording", activeSide: null, handsFree: true });

  // Stop hands-free returns to idle
  state = transitionConversation(state, { type: "STOP_HANDS_FREE" });
  assert.deepEqual(state, INITIAL_CONVERSATION_STATE);

  assert.equal(resolveSideForDetectedLang("km", "zh", "km"), "a");
  assert.equal(resolveSideForDetectedLang("km", "zh", "zh"), "b");
  assert.equal(resolveSideForDetectedLang("km", "zh", "en"), null);
  assert.equal(resolveSideForDetectedLang("km", "zh", null), null);
});

test("hands-free side-button fallback switches to push-to-talk on pre-gate silence and translates buffered speech when gate opened", () => {
  const buf = new TurnAudioBuffer({ maxBufferSeconds: LIVE_MAX_BUFFER_SECONDS });

  // 1. Pre-gate rolling ambient silence (> 0.15s, even > 1s):
  // totalSamples >= MIN_STOP_DRAIN_SAMPLES is true, yet gate never opened -> must NOT upload silence!
  buf.pushFrame(new Float32Array(SAMPLE_RATE_16K).fill(0.001), false, 1000);
  buf.pushFrame(new Float32Array(SAMPLE_RATE_16K).fill(0.001), false, 2000);
  assert.ok(buf.getTotalSamples() >= MIN_STOP_DRAIN_SAMPLES);
  assert.equal(buf.hasSpeechInCurrentTurn(), false);

  let takeCalls = 0;
  const silentTap = resolveHandsFreeSideTap({
    hasSpeechInCurrentTurn: () => buf.hasSpeechInCurrentTurn(),
    takeBufferedAudio: () => {
      takeCalls += 1;
      return buf.takeAudio({
        minSamples: MIN_STOP_DRAIN_SAMPLES,
        resetBelowMin: true,
      });
    },
  });
  assert.deepEqual(silentTap, { kind: "switch_to_manual" });
  assert.equal(takeCalls, 0);

  // 2. Speech actually opens the gate -> tapping a side button claims & translates buffered speech
  buf.pushFrame(new Float32Array(Math.round(SAMPLE_RATE_16K * 0.5)).fill(0.08), true, 2500);
  assert.equal(buf.hasSpeechInCurrentTurn(), true);

  const speechTap = resolveHandsFreeSideTap({
    hasSpeechInCurrentTurn: () => buf.hasSpeechInCurrentTurn(),
    takeBufferedAudio: () =>
      buf.takeAudio({
        minSamples: MIN_STOP_DRAIN_SAMPLES,
        resetBelowMin: true,
      }),
  });
  assert.equal(speechTap.kind, "translate_buffered");
  if (speechTap.kind === "translate_buffered") {
    assert.ok(speechTap.audio.length >= MIN_STOP_DRAIN_SAMPLES);
  }
  assert.equal(buf.hasSpeechInCurrentTurn(), false);

  // 3. After a speech turn was drained, subsequent trailing silence (> 0.15s) still switches to push-to-talk
  buf.pushFrame(new Float32Array(SAMPLE_RATE_16K).fill(0.001), false, 4000);
  assert.equal(buf.hasGateOpenedInSession(), true);
  assert.equal(buf.hasSpeechInCurrentTurn(), false);
  const trailingSilenceTap = resolveHandsFreeSideTap({
    hasSpeechInCurrentTurn: () => buf.hasSpeechInCurrentTurn(),
    takeBufferedAudio: () =>
      buf.takeAudio({
        minSamples: MIN_STOP_DRAIN_SAMPLES,
        resetBelowMin: true,
      }),
  });
  assert.deepEqual(trailingSilenceTap, { kind: "switch_to_manual" });

  // 4. Tiny sub-threshold gate blip (< MIN_STOP_DRAIN_SAMPLES) falls back to manual push-to-talk
  buf.resetSession();
  buf.pushFrame(new Float32Array(MIN_STOP_DRAIN_SAMPLES - 100).fill(0.08), true, 5000);
  assert.equal(buf.hasSpeechInCurrentTurn(), true);
  const shortBlipTap = resolveHandsFreeSideTap({
    hasSpeechInCurrentTurn: () => buf.hasSpeechInCurrentTurn(),
    takeBufferedAudio: () =>
      buf.takeAudio({
        minSamples: MIN_STOP_DRAIN_SAMPLES,
        resetBelowMin: true,
      }),
  });
  assert.deepEqual(shortBlipTap, { kind: "switch_to_manual" });
});

test("ScreenWakeLockController silently no-ops when navigator.wakeLock is unavailable", async () => {
  const ctrl = new ScreenWakeLockController({ nav: {}, doc: {} });
  assert.equal(ctrl.isSupported(), false);
  assert.equal(await ctrl.start(), false);
  assert.equal(ctrl.isHeld(), false);
  await ctrl.stop();
});
