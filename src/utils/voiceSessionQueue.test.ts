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
    void coord.enqueueVoice(async () => {
      events.push("v1:start");
      await voice1Gate.promise;
      events.push("v1:done");
    }, gen);
  });

  // User presses Stop with a buffered final sentence
  const drainPromise = coord.stopAndDrain(async (gen) => {
    events.push("final:start");
    await finalTurnGate.promise;
    if (!coord.isCurrent(gen)) return;
    events.push("final:caption");
    void coord.enqueueVoice(async () => {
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

test("VoiceSessionCoordinator keeps translation queue decoupled from slow voice playback", async () => {
  const events: string[] = [];
  const slowVoice1 = deferred();

  const coord = new VoiceSessionCoordinator();

  // Turn 1 translates quickly, then starts a slow voice clip
  const t1 = coord.enqueueTranslation(async (gen) => {
    events.push("t1:caption");
    void coord.enqueueVoice(async () => {
      events.push("v1:start");
      await slowVoice1.promise;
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

test("VoiceSessionCoordinator abort cancels pending work and invokes resource cleanup", async () => {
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
  assert.equal(coord.getPendingTranslations(), 0);
  assert.equal(coord.getPendingVoices(), 0);
});
