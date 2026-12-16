import test from "node:test";
import assert from "node:assert/strict";
import {
  ensureWavAudio,
  formatRecentContextPrompt,
  hasDisallowedKhmerScriptLeak,
  isValidWavBuffer,
  needsKhmerScriptRepair,
  parseSampleRateFromMime,
  sanitizeRecentContext,
  wrapPcm16ToWavBuffer,
} from "./khmerAndAudio";

test("parseSampleRateFromMime extracts sample rate safely with fallback", () => {
  assert.equal(parseSampleRateFromMime("audio/L16;codec=pcm;rate=24000"), 24000);
  assert.equal(parseSampleRateFromMime("audio/pcm; rate=16000"), 16000);
  assert.equal(parseSampleRateFromMime("audio/wav"), 24000);
  assert.equal(parseSampleRateFromMime(undefined, 22050), 22050);
});

test("ensureWavAudio wraps raw L16 PCM into valid RIFF WAV and never double-wraps WAV", () => {
  const rawPcm = Buffer.alloc(480, 0x11);
  const wrapped = ensureWavAudio(
    rawPcm.toString("base64"),
    "audio/L16;codec=pcm;rate=24000"
  );
  assert.equal(wrapped.wrappedFromPcm, true);
  assert.equal(wrapped.mimeType, "audio/wav");

  const wavBuf = Buffer.from(wrapped.audioBase64, "base64");
  assert.equal(isValidWavBuffer(wavBuf), true);
  assert.equal(wavBuf.length, 44 + rawPcm.length);
  assert.equal(wavBuf.readUInt32LE(24), 24000); // sample rate
  assert.equal(wavBuf.readUInt32LE(40), rawPcm.length); // data chunk size

  // Passing an already-valid WAV must NOT double-wrap
  const secondPass = ensureWavAudio(wrapped.audioBase64, "audio/wav");
  assert.equal(secondPass.wrappedFromPcm, false);
  assert.equal(secondPass.audioBase64, wrapped.audioBase64);

  // Explicit helper check
  const direct = wrapPcm16ToWavBuffer(rawPcm, 16000);
  assert.equal(direct.readUInt32LE(24), 16000);
});

test("Khmer script leak detection catches Thai/Lao mixing and non-Khmer Latin leakage", () => {
  // Clean Cambodian Khmer passes
  assert.equal(hasDisallowedKhmerScriptLeak("សួស្តី! ថ្ងៃនេះយើងរៀនភាសាអង់គ្លេស។"), false);
  assert.equal(needsKhmerScriptRepair("សួស្តី! ថ្ងៃនេះយើងរៀនភាសាអង់គ្លេស។", "Hello! Today we study English."), false);

  // Thai characters mixed into Khmer are caught immediately
  assert.equal(hasDisallowedKhmerScriptLeak("សួស្តី สวัสดี ថ្ងៃនេះ"), true);
  assert.equal(needsKhmerScriptRepair("សួស្តី สวัสดี ថ្ងៃនេះ", "Hello today"), true);

  // Lao characters mixed into Khmer are caught immediately
  assert.equal(hasDisallowedKhmerScriptLeak("សួស្តី ສະບາຍດີ"), true);
  assert.equal(needsKhmerScriptRepair("សួស្តី ສະບາຍດີ", "Hello"), true);

  // Untranslated English/Latin sentence returned for Khmer triggers repair
  assert.equal(needsKhmerScriptRepair("Welcome everyone to our class today", "Welcome everyone to our class today"), true);

  // Pure numbers/punctuation do not false-positive
  assert.equal(needsKhmerScriptRepair("2026", "2026"), false);
});

test("sanitizeRecentContext keeps at most 3 sanitized turns and formats context prompt", () => {
  const sanitized = sanitizeRecentContext([
    { sourceText: "Turn 1", translatedText: "ទី១" },
    { sourceText: "Turn 2 <script>", translatedText: "ទី២\nline" },
    { sourceText: "Turn 3", translatedText: "ទី៣" },
    { sourceText: "Turn 4", translatedText: "ទី៤" },
  ]);
  assert.equal(sanitized.length, 3);
  assert.equal(sanitized[0].sourceText, "Turn 2 script");
  assert.equal(sanitized[0].translatedText, "ទី២ line");
  assert.equal(sanitized[2].sourceText, "Turn 4");

  const prompt = formatRecentContextPrompt(sanitized);
  assert.match(prompt, /<context>.*Turn 4.*<\/context>/);
});
