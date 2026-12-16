import test from "node:test";
import assert from "node:assert/strict";
import { encodeFloat32ToWavBase64 } from "./audioPcm";
import {
  LIVE_MAX_BUFFER_SECONDS,
  MIN_SEND_SAMPLES,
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

  // Manual takeAudio returns all 8000 samples and resets buffer
  const taken = buf.takeAudio({ minSamples: MIN_SEND_SAMPLES });
  assert.ok(taken !== null);
  assert.equal(taken.length, 8000);
  assert.equal(buf.getTotalSamples(), 0);
  assert.equal(buf.canManualSend(), false);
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

test("TurnAudioBuffer enforces 45s live cap and 30s room cap safely below server base64 limits", () => {
  const liveBuf = new TurnAudioBuffer({ maxBufferSeconds: LIVE_MAX_BUFFER_SECONDS });
  const liveSamples = new Float32Array(LIVE_MAX_BUFFER_SECONDS * SAMPLE_RATE_16K);
  const liveRes = liveBuf.pushFrame(liveSamples, false, 1000);
  assert.equal(liveRes.autoFlushReason, "max_cap");
  const liveTaken = liveBuf.takeAudio();
  assert.ok(liveTaken);
  const liveB64 = encodeFloat32ToWavBase64(liveTaken, SAMPLE_RATE_16K);
  assert.ok(
    liveB64.length < 2_500_000,
    `Expected 45s WAV base64 (${liveB64.length}) < 2,500,000 HTTP limit`
  );

  const roomBuf = new TurnAudioBuffer({ maxBufferSeconds: ROOM_MAX_BUFFER_SECONDS });
  const roomSamples = new Float32Array(ROOM_MAX_BUFFER_SECONDS * SAMPLE_RATE_16K);
  const roomRes = roomBuf.pushFrame(roomSamples, false, 1000);
  assert.equal(roomRes.autoFlushReason, "max_cap");
  const roomTaken = roomBuf.takeAudio();
  assert.ok(roomTaken);
  const roomB64 = encodeFloat32ToWavBase64(roomTaken, SAMPLE_RATE_16K);
  assert.ok(
    roomB64.length < 1_500_000,
    `Expected 30s WAV base64 (${roomB64.length}) < 1,500,000 Room limit`
  );
});

test("TurnAudioBuffer raises quiet recording warning after 4s with gate closed", () => {
  const buf = new TurnAudioBuffer({ maxBufferSeconds: LIVE_MAX_BUFFER_SECONDS });
  const r1 = buf.pushFrame(new Float32Array(1600).fill(0.002), false, 1000);
  assert.equal(r1.isQuietWarning, false);

  const r2 = buf.pushFrame(
    new Float32Array(1600).fill(0.002),
    false,
    1000 + QUIET_RECORDING_WARN_MS
  );
  assert.equal(r2.isQuietWarning, true);

  // Opening the gate clears the quiet warning
  const r3 = buf.pushFrame(
    new Float32Array(1600).fill(0.05),
    true,
    1000 + QUIET_RECORDING_WARN_MS + 100
  );
  assert.equal(r3.isQuietWarning, false);
});
