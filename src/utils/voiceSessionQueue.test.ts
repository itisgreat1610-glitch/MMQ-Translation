import test from "node:test";
import assert from "node:assert/strict";
import { VoiceSessionCoordinator } from "./voiceSessionQueue";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

test("VoiceSessionCoordinator reports speaking ONLY while audio is actually playing, not during /api/tts fetch", async () => {
  const speakingHistory: boolean[] = [];
  const ttsFetchStarted = deferred();
  const ttsFetchGate = deferred();
  const audioPlayGate = deferred();

  const coord = new VoiceSessionCoordinator({
    onSpeakingChange: (playing) => speakingHistory.push(playing),
  });

  const voicePromise = coord.enqueueVoice(async (_gen, setPlaying) => {
    // Phase 1: fetching /api/tts — mic MUST stay active (speaking = false)
    ttsFetchStarted.resolve();
    await ttsFetchGate.promise;

    // Phase 2: actual audio playback — mic pauses ONLY here
    setPlaying(true);
    try {
      await audioPlayGate.promise;
    } finally {
      setPlaying(false);
    }
  });

  await ttsFetchStarted.promise;
  assert.equal(coord.isPlayingAudio(), false);
  assert.deepEqual(
    speakingHistory,
    [],
    "onSpeakingChange must not fire while fetching /api/tts"
  );

  // TTS finishes -> audio starts playing
  ttsFetchGate.resolve();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(coord.isPlayingAudio(), true);
  assert.deepEqual(speakingHistory, [true]);

  // Audio playback finishes -> mic resumes immediately
  audioPlayGate.resolve();
  await voicePromise;
  assert.equal(coord.isPlayingAudio(), false);
  assert.deepEqual(speakingHistory, [true, false]);
});

test("VoiceSessionCoordinator stopAndDrain lets in-flight and buffered final turns finish and speak", async () => {
  const events: string[] = [];
  const turn1Gate = deferred();
  const voice1Gate = deferred();
  const finalTurnGate = deferred();

  const coord = new VoiceSessionCoordinator({
    onTranslatingChange: (v) => events.push(`translating:${v}`),
    onSpeakingChange: (v) => events.push(`speaking:${v}`),
  });

  // Turn 1 is already in flight when user taps Stop
  void coord.enqueueTranslation(async (gen) => {
    events.push("t1:start");
    await turn1Gate.promise;
    if (!coord.isCurrent(gen)) return;
    events.push("t1:caption");
    void coord.enqueueVoice(async (_vGen, setPlaying) => {
      events.push("v1:start");
      setPlaying(true);
      await voice1Gate.promise;
      setPlaying(false);
      events.push("v1:done");
    }, gen);
  });

  // User presses Stop with a buffered final sentence
  const drainPromise = coord.stopAndDrain(async (gen) => {
    events.push("final:start");
    await finalTurnGate.promise;
    if (!coord.isCurrent(gen)) return;
    events.push("final:caption");
    void coord.enqueueVoice(async (_vGen, setPlaying) => {
      setPlaying(true);
      setPlaying(false);
      events.push("vfinal:done");
    }, gen);
  });

  assert.equal(coord.isDraining(), true);

  // Resolve in-flight turn 1, final turn, and voice 1
  turn1Gate.resolve();
  finalTurnGate.resolve();
  voice1Gate.resolve();
  await drainPromise;

  assert.equal(coord.isDraining(), false);
  assert.ok(events.includes("t1:caption"));
  assert.ok(events.includes("final:caption"));
  assert.ok(events.includes("v1:done"));
  assert.ok(events.includes("vfinal:done"));
  assert.equal(coord.getPendingTranslations(), 0);
  assert.equal(coord.getPendingVoices(), 0);
});

test("VoiceSessionCoordinator resumeSession after Stop preserves pending translations from the last Stop", async () => {
  const captions: string[] = [];
  const stopTurnStarted = deferred();
  const stopTurnGate = deferred();

  const coord = new VoiceSessionCoordinator();

  // User presses Stop with a buffered final sentence still translating
  const drainPromise = coord.stopAndDrain(async (gen) => {
    stopTurnStarted.resolve();
    await stopTurnGate.promise;
    if (coord.isCurrent(gen)) {
      captions.push("last-sentence-before-stop");
    }
  });

  await stopTurnStarted.promise;

  // User immediately taps Start (or Retry Mic) BEFORE the last Stop translation finished!
  coord.resumeSession();
  assert.equal(coord.isDraining(), false);

  const nextTurnPromise = coord.enqueueTranslation(async (gen) => {
    if (coord.isCurrent(gen)) {
      captions.push("first-sentence-after-restart");
    }
  });

  // Resolve the Stop turn -> BOTH captions MUST appear in order!
  stopTurnGate.resolve();
  await Promise.all([drainPromise, nextTurnPromise]);

  assert.deepEqual(captions, [
    "last-sentence-before-stop",
    "first-sentence-after-restart",
  ]);
});

test("VoiceSessionCoordinator keeps translation queue decoupled from slow voice playback", async () => {
  const events: string[] = [];
  const slowVoice1 = deferred();

  const coord = new VoiceSessionCoordinator();

  // Turn 1 translates quickly, then starts a slow voice clip
  const t1 = coord.enqueueTranslation(async (gen) => {
    events.push("t1:caption");
    void coord.enqueueVoice(async (_vGen, setPlaying) => {
      events.push("v1:start");
      setPlaying(true);
      await slowVoice1.promise;
      setPlaying(false);
      events.push("v1:done");
    }, gen);
  });

  // Turn 2 translates immediately without waiting for v1 to finish!
  const t2 = coord.enqueueTranslation(async () => {
    events.push("t2:caption");
  });

  await Promise.all([t1, t2]);

  // Turn 2 caption MUST appear BEFORE voice 1 finishes
  assert.deepEqual(events, ["t1:caption", "v1:start", "t2:caption"]);

  slowVoice1.resolve();
  await coord.stopAndDrain();
  assert.deepEqual(events, ["t1:caption", "v1:start", "t2:caption", "v1:done"]);
});

test("VoiceSessionCoordinator abort cancels pending work, resets playing state, and invokes resource cleanup", async () => {
  let abortedCount = 0;
  const ran: string[] = [];
  const t1Started = deferred();
  const gate = deferred();

  const coord = new VoiceSessionCoordinator({
    onAbortResources: () => {
      abortedCount += 1;
    },
  });

  void coord.enqueueTranslation(async (gen) => {
    ran.push("t1:start");
    t1Started.resolve();
    await gate.promise;
    if (coord.isCurrent(gen)) {
      ran.push("t1:should-not-commit");
    }
  });

  void coord.enqueueTranslation(async () => {
    ran.push("t2:should-not-run");
  });

  await t1Started.promise;
  coord.abort();
  gate.resolve();
  await new Promise((r) => setTimeout(r, 15));

  assert.equal(abortedCount, 1);
  assert.deepEqual(ran, ["t1:start"]);
  assert.equal(coord.isPlayingAudio(), false);
  assert.equal(coord.getPendingTranslations(), 0);
  assert.equal(coord.getPendingVoices(), 0);
});
