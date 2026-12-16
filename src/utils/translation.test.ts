import test from "node:test";
import assert from "node:assert/strict";
import {
  ALL_LANGUAGES,
  LANGUAGE_PAIRS,
  changeSourceLanguage,
  changeTargetLanguage,
  getDirectionKey,
  isValidDirection,
  selectDirection,
  swapDirection,
  selectPair,
  findPairForDirection,
  getDefaultPairForHostLang,
} from "./languagePairs";
import { SAMPLE_PHRASES } from "./samplePhrases";
import {
  DEFAULT_SCENARIO,
  evaluateCloudflare,
  calculateHostingOptions,
  calculateTranslationApis,
} from "./costCalculator";
import {
  formatClock,
  formatSrtTime,
  exportSessionToTxt,
  exportSessionToSrt,
  calculateMonthlyUsageHours,
  SEED_SESSIONS,
} from "./transcriptExport";
import {
  float32ToPcm16,
  pcm16ToFloat32,
  pcm16ToBase64,
  base64ToPcm16,
  resampleTo16k,
  calculateRms,
  encodeFloat32ToWavBase64,
  applyNoiseGate,
  createNoiseGateState,
} from "./audioPcm";
import {
  normalizeRoomCode,
  generateRoomCode,
  getAllowedTargetLanguages,
  mergeRoomMessages,
} from "./roomProtocol";

test("supports all 6 bidirectional language pairs (12 directions) including vi-en and vi-zh", () => {
  assert.equal(LANGUAGE_PAIRS.length, 6);
  const expectedPairs = ["km-vi", "km-en", "km-zh", "zh-en", "vi-en", "vi-zh"];
  assert.deepEqual(
    LANGUAGE_PAIRS.map((p) => p.id),
    expectedPairs
  );

  let validCount = 0;
  for (const src of ALL_LANGUAGES) {
    for (const tgt of ALL_LANGUAGES) {
      if (src === tgt) {
        assert.equal(isValidDirection(src, tgt), false);
      } else {
        assert.equal(isValidDirection(src, tgt), true, `Expected ${src}->${tgt} valid`);
        validCount += 1;
        const phrases = SAMPLE_PHRASES[getDirectionKey(src, tgt)];
        assert.ok(
          Array.isArray(phrases) && phrases.length >= 2,
          `Expected sample phrases for ${src}->${tgt}`
        );
      }
    }
  }
  assert.equal(validCount, 12);

  // Direction picker helpers allow any two different languages and swap cleanly on collision
  assert.deepEqual(selectDirection("vi", "en"), {
    pairId: "vi-en",
    source: "vi",
    target: "en",
  });
  assert.deepEqual(selectDirection("zh", "vi"), {
    pairId: "vi-zh",
    source: "zh",
    target: "vi",
  });
  const start = selectPair("km-vi");
  assert.deepEqual(changeSourceLanguage(start, "vi"), {
    pairId: "km-vi",
    source: "vi",
    target: "km",
  });
  assert.deepEqual(changeTargetLanguage(start, "en"), {
    pairId: "km-en",
    source: "km",
    target: "en",
  });
  assert.deepEqual(changeSourceLanguage(selectDirection("km", "en"), "vi"), {
    pairId: "vi-en",
    source: "vi",
    target: "en",
  });
});

test("swapDirection reverses source and target while preserving pairId", () => {
  const dir = selectPair("km-zh");
  assert.deepEqual(dir, { pairId: "km-zh", source: "km", target: "zh" });
  const swapped = swapDirection(dir);
  assert.deepEqual(swapped, { pairId: "km-zh", source: "zh", target: "km" });
  assert.equal(findPairForDirection("zh", "km")?.id, "km-zh");
});

test("Cloudflare assessment requires Durable Objects for 60-min sessions and Cloud Run is $0 at 10 hrs/mo", () => {
  const cf = evaluateCloudflare(DEFAULT_SCENARIO);
  assert.equal(cf.suitable, true);
  assert.equal(cf.tierRequired, "Workers Paid ($5/mo) + Durable Objects");
  assert.equal(cf.monthlyCostUsd, 5);

  const hosts = calculateHostingOptions(DEFAULT_SCENARIO);
  const cloudRun = hosts.find((h) => h.id === "cloud-run");
  const vercel = hosts.find((h) => h.id === "vercel");
  assert.ok(cloudRun);
  assert.equal(cloudRun.verdict, "Recommended");
  assert.equal(cloudRun.monthlyCostUsd, 0);
  assert.equal(cloudRun.maxWsDurationMinutes, 60);
  assert.equal(vercel?.supportsDirectWs, false);
});

test("API cost calculator recommends Gemini Live Translate and marks DeepL unsupported for Khmer", () => {
  const apis = calculateTranslationApis(DEFAULT_SCENARIO);
  const gemini = apis.find((a) => a.id === "gemini-live");
  const deepl = apis.find((a) => a.id === "deepl");
  assert.ok(gemini);
  assert.equal(gemini.recommended, true);
  assert.ok(gemini.totalMonthlyCostUsd > 0 && gemini.totalMonthlyCostUsd < 10);
  assert.equal(deepl?.khmerSupport, "Unsupported");
});

test("transcript formatters produce valid HH:MM:SS clocks, SRT timestamps, and monthly hour sums", () => {
  assert.equal(formatClock(0), "00:00:00");
  assert.equal(formatClock(3661), "01:01:01");
  assert.equal(formatSrtTime(65.25), "00:01:05,250");

  const txt = exportSessionToTxt(SEED_SESSIONS[0]);
  assert.ok(txt.includes("Bavet–Moc Bai"));
  assert.ok(txt.includes("(KM)"));
  assert.ok(txt.includes("(VI)"));

  const srt = exportSessionToSrt(SEED_SESSIONS[0]);
  assert.ok(srt.includes("00:00:12,000 -->"));

  // Sample sessions excluded by default
  assert.equal(calculateMonthlyUsageHours(SEED_SESSIONS, false), 0);
  assert.ok(calculateMonthlyUsageHours(SEED_SESSIONS, true) > 1.2);
});

test("PCM 16-bit audio round-trip, 48kHz->16kHz resampling, and WAV header encoding work accurately", () => {
  const samples = new Float32Array([0, 0.5, -0.5, 1, -1, 0.25]);
  const pcm = float32ToPcm16(samples);
  const encoded = pcm16ToBase64(pcm);
  const decoded = base64ToPcm16(encoded);
  const restored = pcm16ToFloat32(decoded);

  assert.equal(restored.length, samples.length);
  for (let i = 0; i < samples.length; i++) {
    assert.ok(Math.abs(restored[i] - samples[i]) < 0.001);
  }

  // 48kHz -> 16kHz reduces length by 3x
  const audio48k = new Float32Array(4800).fill(0.25);
  const audio16k = resampleTo16k(audio48k, 48000);
  assert.equal(audio16k.length, 1600);
  assert.ok(Math.abs(calculateRms(audio16k) - 0.25) < 0.001);

  // WAV header begins with RIFF...WAVE
  const wavB64 = encodeFloat32ToWavBase64(audio16k, 16000);
  const wavBytes = Buffer.from(wavB64, "base64");
  assert.equal(wavBytes.subarray(0, 4).toString("ascii"), "RIFF");
  assert.equal(wavBytes.subarray(8, 12).toString("ascii"), "WAVE");
  assert.equal(wavBytes.length, 44 + 1600 * 2);
});

test("adaptive noise gate attenuates ambient room hum while preserving clear speech", () => {
  const quietNoise = new Float32Array(1600).fill(0.006);
  const loudSpeech = new Float32Array(1600).fill(0.18);

  const strongState = createNoiseGateState();
  // Run a couple quiet frames so smooth release settles
  applyNoiseGate(quietNoise, "strong", strongState);
  applyNoiseGate(quietNoise, "strong", strongState);
  const quietOut = applyNoiseGate(quietNoise, "strong", strongState);
  assert.equal(quietOut.gateOpen, false);
  assert.ok(quietOut.outputRms < quietOut.rawRms * 0.4);

  const speechOut = applyNoiseGate(loudSpeech, "strong", strongState);
  assert.equal(speechOut.gateOpen, true);
  assert.ok(speechOut.outputRms > speechOut.rawRms * 0.5);

  const offOut = applyNoiseGate(quietNoise, "off", createNoiseGateState());
  assert.equal(offOut.outputRms, offOut.rawRms);
});

test("room protocol helpers normalize codes, resolve allowed targets, and merge messages idempotently", () => {
  assert.equal(normalizeRoomCode(" mk-48a2! "), "MK-48A2");
  const code = generateRoomCode();
  assert.match(code, /^MK-[A-Z0-9]{4}$/);

  const kmTargets = getAllowedTargetLanguages("km");
  assert.deepEqual(kmTargets.sort(), ["en", "vi", "zh"]);

  const msg = {
    id: "m1",
    offsetSeconds: 5,
    speakerId: "u1",
    speakerName: "Host",
    sourceLang: "km" as const,
    sourceText: "សួស្តី",
    translations: {
      zh: { targetLang: "zh" as const, translatedText: "你好" },
    },
  };
  const once = mergeRoomMessages([], msg);
  const twice = mergeRoomMessages(once, msg);
  assert.equal(twice.length, 1);
});

test("getDefaultPairForHostLang aligns Broadcast host languages cleanly", () => {
  assert.equal(getDefaultPairForHostLang("km"), "km-vi");
  assert.equal(getDefaultPairForHostLang("vi"), "km-vi");
  assert.equal(getDefaultPairForHostLang("en"), "km-en");
  assert.equal(getDefaultPairForHostLang("zh"), "km-zh");
});

test("evaluateCloudflare scales Durable Object usage with concurrentSessions and SRT timestamps never overlap", () => {
  const scaledCf = evaluateCloudflare({
    hoursPerMonth: 100,
    maxSessionMinutes: 60,
    concurrentSessions: 10,
    textCharsPerMonth: 150000,
  });
  assert.ok(scaledCf.monthlyCostUsd > 5);

  const srt = exportSessionToSrt({
    id: "same-ts",
    title: "Same timestamp test",
    mode: "live",
    pairId: "km-vi",
    sourceLang: "km",
    targetLang: "vi",
    createdAt: "2026-12-15T00:00:00Z",
    durationSeconds: 10,
    segments: [
      {
        id: "s1",
        offsetSeconds: 0,
        sourceLang: "km",
        targetLang: "vi",
        sourceText: "First",
        translatedText: "One",
      },
      {
        id: "s2",
        offsetSeconds: 0,
        sourceLang: "km",
        targetLang: "vi",
        sourceText: "Second",
        translatedText: "Two",
      },
    ],
  });
  assert.ok(srt.includes("00:00:00,000 --> 00:00:05,000"));
  assert.ok(srt.includes("00:00:05,000 --> 00:00:10,000"));
});
