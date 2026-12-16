import test from "node:test";
import assert from "node:assert/strict";
import { encodeFloat32ToWavBase64 } from "./audioPcm";
import {
  LIVE_MAX_BUFFER_SECONDS,
  MIN_SEND_SAMPLES,
  PRE_ROLL_SAMPLES,
  QUIET_RECORDING_WARN_MS,
  ROOM_MAX_BUFFER_SECONDS,
  SAMPLE_RATE_16K,
  TurnAudioBuffer,
} from "./turnBuffer";

test("TurnAudioBuffer allows manual Translate Now after 0.45s even when gate never opens", () => {
  const buf = new TurnAudioBuffer({ maxBufferSeconds: LIVE_MAX_BUFFER_SECONDS });

  // Push 0.30s (4800 samples) with gate closed -> not yet sendable
  const r1 = buf.pushFrame(new Float32Array(4800).fill(0.003), false, 1000);
  assert.equal(r1.canManualSend, false);
  assert.equal(r1.hasSpeech, false);
  assert.equal(r1.autoFlushReason, null);

  // Push another 0.20s (3200 samples, total 8000 >= 7200) with gate STILL closed
  const r2 = buf.pushFrame(new Float32Array(3200).fill(0.004), false, 1200);
  assert.equal(r2.canManualSend, true);
  assert.equal(r2.hasSpeech, false);
  assert.equal(r2.autoFlushReason, null);

  // Manual takeAudio returns all 8000 samples and resets turn buffer
  const taken = buf.takeAudio({ minSamples: MIN_SEND_SAMPLES });
  assert.ok(taken !== null);
  assert.equal(taken.length, 8000);
  assert.equal(buf.getTotalSamples(), 0);
  assert.equal(buf.canManualSend(), false);
});

test("TurnAudioBuffer keeps rolling window before gate opens, trims leading silence to ~1s pre-roll, and counts cap from gate open", () => {
  const buf = new TurnAudioBuffer({
    maxBufferSeconds: LIVE_MAX_BUFFER_SECONDS,
    maxSpeechTurnMs: 60_000, // isolate cap behavior from 14s turn timer
  });

  // 1. 50 seconds of quiet (gate closed): NEVER auto-sends, stays bounded at 45s rolling window
  let t = 1000;
  for (let sec = 0; sec < 50; sec += 1) {
    const res = buf.pushFrame(new Float32Array(SAMPLE_RATE_16K).fill(0.002), false, t);
    assert.equal(res.autoFlushReason, null, "Must never auto-send before gate opens");
    assert.equal(res.canManualSend, true);
    t += 1000;
  }
  assert.equal(buf.getTotalSamples(), LIVE_MAX_BUFFER_SECONDS * SAMPLE_RATE_16K);

  // 2. 20s quiet + 3s speech -> only ~1s pre-roll + 3s speech = 4s clip (NOT 23-24s!)
  buf.resetSession();
  t = 1000;
  for (let sec = 0; sec < 20; sec += 1) {
    const res = buf.pushFrame(new Float32Array(SAMPLE_RATE_16K).fill(0.001), false, t);
    assert.equal(res.autoFlushReason, null);
    t += 1000;
  }
  // Gate opens and stays open for 3 seconds (3 frames of 1s each)
  for (let sec = 0; sec < 3; sec += 1) {
    const res = buf.pushFrame(new Float32Array(SAMPLE_RATE_16K).fill(0.08), true, t);
    assert.equal(res.hasSpeech, true);
    assert.equal(res.autoFlushReason, null);
    t += 1000;
  }
  assert.equal(
    buf.getTotalSamples(),
    PRE_ROLL_SAMPLES + 3 * SAMPLE_RATE_16K,
    "Expected ~1s pre-roll + 3s speech = 4s total"
  );

  const taken = buf.takeAudio();
  assert.ok(taken);
  assert.equal(taken.length, 4 * SAMPLE_RATE_16K);
});

test("TurnAudioBuffer enforces 45s live cap and 30s room cap counted from gate open, safely below server limits", () => {
  const liveBuf = new TurnAudioBuffer({
    maxBufferSeconds: LIVE_MAX_BUFFER_SECONDS,
    maxSpeechTurnMs: 60_000,
  });
  // Leading 20s quiet does NOT eat into the 45s cap
  liveBuf.pushFrame(new Float32Array(20 * SAMPLE_RATE_16K), false, 1000);
  const openRes = liveBuf.pushFrame(
    new Float32Array(SAMPLE_RATE_16K).fill(0.08),
    true,
    21000
  );
  assert.equal(openRes.totalSamples, PRE_ROLL_SAMPLES + SAMPLE_RATE_16K);
  assert.equal(openRes.autoFlushReason, null);

  // 43 more seconds of speech -> reaches 45s total (1s pre-roll + 44s speech) -> triggers max_cap
  const capRes = liveBuf.pushFrame(
    new Float32Array(43 * SAMPLE_RATE_16K).fill(0.08),
    true,
    64000
  );
  assert.equal(capRes.autoFlushReason, "max_cap");
  const liveTaken = liveBuf.takeAudio();
  assert.ok(liveTaken);
  const liveB64 = encodeFloat32ToWavBase64(liveTaken, SAMPLE_RATE_16K);
  assert.ok(
    liveB64.length < 2_500_000,
    `Expected 45s WAV base64 (${liveB64.length}) < 2,500,000 HTTP limit`
  );

  const roomBuf = new TurnAudioBuffer({
    maxBufferSeconds: ROOM_MAX_BUFFER_SECONDS,
    maxSpeechTurnMs: 60_000,
  });
  roomBuf.pushFrame(new Float32Array(15 * SAMPLE_RATE_16K), false, 1000);
  roomBuf.pushFrame(new Float32Array(SAMPLE_RATE_16K).fill(0.08), true, 16000);
  const roomRes = roomBuf.pushFrame(
    new Float32Array(28 * SAMPLE_RATE_16K).fill(0.08),
    true,
    44000
  );
  assert.equal(roomRes.autoFlushReason, "max_cap");
  const roomTaken = roomBuf.takeAudio();
  assert.ok(roomTaken);
  const roomB64 = encodeFloat32ToWavBase64(roomTaken, SAMPLE_RATE_16K);
  assert.ok(
    roomB64.length < 1_500_000,
    `Expected 30s WAV base64 (${roomB64.length}) < 1,500,000 Room limit`
  );
});

test("TurnAudioBuffer auto-flushes on silence and max speech turn when gate opens", () => {
  const buf = new TurnAudioBuffer({
    maxBufferSeconds: LIVE_MAX_BUFFER_SECONDS,
    silenceFlushMs: 1150,
    maxSpeechTurnMs: 14000,
  });

  // Gate opens at t=1000
  const open = buf.pushFrame(new Float32Array(4000).fill(0.05), true, 1000);
  assert.equal(open.hasSpeech, true);
  assert.equal(open.autoFlushReason, null);

  // 600ms of silence -> not flushed yet
  const mid = buf.pushFrame(new Float32Array(4000).fill(0.001), false, 1600);
  assert.equal(mid.autoFlushReason, null);

  // 1200ms of silence -> auto-flushes with reason "silence"
  const end = buf.pushFrame(new Float32Array(1600).fill(0.001), false, 2200);
  assert.equal(end.autoFlushReason, "silence");

  const taken = buf.takeAudio();
  assert.ok(taken && taken.length === 9600);

  // Continuous speech for >= 14s -> auto-flushes with reason "max_turn"
  buf.pushFrame(new Float32Array(4000).fill(0.05), true, 5000);
  const longSpeech = buf.pushFrame(new Float32Array(4000).fill(0.05), true, 19000);
  assert.equal(longSpeech.autoFlushReason, "max_turn");
});

test("TurnAudioBuffer takeAudioForStop skips trailing silence after a sent sentence, but sends speech or quiet-mic audio", () => {
  // Case A: quiet mic (gate NEVER opened since Start) -> Stop DOES send leftover
  const quietBuf = new TurnAudioBuffer({ maxBufferSeconds: LIVE_MAX_BUFFER_SECONDS });
  quietBuf.pushFrame(new Float32Array(16000).fill(0.003), false, 1000);
  const quietDrain = quietBuf.takeAudioForStop();
  assert.ok(quietDrain && quietDrain.length === 16000);

  // Case B: sentence 1 opened gate & was sent; user then stays quiet for 2s and presses Stop -> MUST NOT send silence
  const normalBuf = new TurnAudioBuffer({ maxBufferSeconds: LIVE_MAX_BUFFER_SECONDS });
  normalBuf.pushFrame(new Float32Array(8000).fill(0.08), true, 1000);
  const sent1 = normalBuf.takeAudio();
  assert.ok(sent1);
  // 2 seconds of leftover trailing silence
  normalBuf.pushFrame(new Float32Array(32000).fill(0.001), false, 3000);
  assert.equal(
    normalBuf.takeAudioForStop(),
    null,
    "Stop must not upload trailing silence after a sentence was already sent"
  );

  // Case C: sentence 1 was sent, then user starts sentence 2 (gate opens!) and presses Stop -> DOES send sentence 2
  normalBuf.pushFrame(new Float32Array(8000).fill(0.09), true, 4000);
  const sent2 = normalBuf.takeAudioForStop();
  assert.ok(sent2 && sent2.length === 8000);
});

test("TurnAudioBuffer shows quiet-mic warning ONLY before the gate has ever opened since Start", () => {
  const buf = new TurnAudioBuffer({ maxBufferSeconds: LIVE_MAX_BUFFER_SECONDS });
  const r1 = buf.pushFrame(new Float32Array(1600).fill(0.002), false, 1000);
  assert.equal(r1.isQuietWarning, false);

  // 4 seconds without gate ever opening -> warning shows
  const r2 = buf.pushFrame(
    new Float32Array(1600).fill(0.002),
    false,
    1000 + QUIET_RECORDING_WARN_MS
  );
  assert.equal(r2.isQuietWarning, true);

  // Gate opens for sentence 1 -> warning clears and sentence 1 is sent
  const r3 = buf.pushFrame(
    new Float32Array(8000).fill(0.08),
    true,
    1000 + QUIET_RECORDING_WARN_MS + 100
  );
  assert.equal(r3.isQuietWarning, false);
  assert.ok(buf.takeAudio());

  // Normal 6-second pause after sentence 1 -> warning MUST NOT reappear!
  const pauseStart = 1000 + QUIET_RECORDING_WARN_MS + 1000;
  buf.pushFrame(new Float32Array(1600).fill(0.001), false, pauseStart);
  const longPause = buf.pushFrame(
    new Float32Array(1600).fill(0.001),
    false,
    pauseStart + 6000
  );
  assert.equal(
    longPause.isQuietWarning,
    false,
    "Quiet-mic warning must not appear during normal pauses after speech was already heard"
  );
});
