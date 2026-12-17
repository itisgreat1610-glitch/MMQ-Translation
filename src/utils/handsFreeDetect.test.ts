import test from "node:test";
import assert from "node:assert/strict";
import {
  hasScriptContradiction,
  normalizeDetectedAudioResult,
  parseCandidateLanguages,
} from "./handsFreeDetect";

test("parseCandidateLanguages accepts two distinct supported languages and rejects invalid input", () => {
  assert.equal(parseCandidateLanguages(undefined), null);
  assert.equal(parseCandidateLanguages(null), null);
  assert.deepEqual(parseCandidateLanguages(["km", "zh"]), ["km", "zh"]);
  assert.deepEqual(parseCandidateLanguages(["vi", "en"]), ["vi", "en"]);
  assert.equal(parseCandidateLanguages(["km", "km"]), "invalid");
  assert.equal(parseCandidateLanguages(["km"]), "invalid");
  assert.equal(parseCandidateLanguages(["km", "vi", "en"]), "invalid");
  assert.equal(parseCandidateLanguages(["km", "fr"]), "invalid");
  assert.equal(parseCandidateLanguages("km,zh"), "invalid");
});

test("normalizeDetectedAudioResult handles confident detection in both directions", () => {
  const res1 = normalizeDetectedAudioResult({
    candidateLanguages: ["km", "zh"],
    rawHasSpeech: true,
    rawDetectedLang: "km",
    rawConfidence: "high",
    rawSourceTranscript: "សួស្តី",
    rawTranslatedText: "你好",
    rawPhoneticGuide: "Nǐ hǎo",
  });
  assert.equal(res1.hasSpeech, true);
  assert.equal(res1.unsure, false);
  assert.equal(res1.detectedLang, "km");
  assert.equal(res1.targetLang, "zh");
  assert.equal(res1.translatedText, "你好");

  const res2 = normalizeDetectedAudioResult({
    candidateLanguages: ["km", "zh"],
    rawHasSpeech: true,
    rawDetectedLang: "zh",
    rawConfidence: "medium",
    rawSourceTranscript: "谢谢",
    rawTranslatedText: "អរគុណ",
    rawPhoneticGuide: "Orkun",
  });
  assert.equal(res2.hasSpeech, true);
  assert.equal(res2.unsure, false);
  assert.equal(res2.detectedLang, "zh");
  assert.equal(res2.targetLang, "km");
});

test("normalizeDetectedAudioResult returns unsure=true on low confidence, unknown language, or script mismatch", () => {
  const lowConf = normalizeDetectedAudioResult({
    candidateLanguages: ["km", "en"],
    rawHasSpeech: true,
    rawDetectedLang: "km",
    rawConfidence: "low",
    rawSourceTranscript: "បាទ",
    rawTranslatedText: "Yes",
  });
  assert.equal(lowConf.hasSpeech, true);
  assert.equal(lowConf.unsure, true);
  assert.equal(lowConf.detectedLang, null);

  const unknownLang = normalizeDetectedAudioResult({
    candidateLanguages: ["km", "zh"],
    rawHasSpeech: true,
    rawDetectedLang: "unknown",
    rawConfidence: "medium",
    rawSourceTranscript: "hmm",
    rawTranslatedText: "",
  });
  assert.equal(unknownLang.hasSpeech, true);
  assert.equal(unknownLang.unsure, true);

  // Script contradiction: claimed zh, but transcript is pure Khmer
  const mismatch = normalizeDetectedAudioResult({
    candidateLanguages: ["km", "zh"],
    rawHasSpeech: true,
    rawDetectedLang: "zh",
    rawConfidence: "high",
    rawSourceTranscript: "សួស្តី",
    rawTranslatedText: "你好",
  });
  assert.equal(mismatch.hasSpeech, true);
  assert.equal(mismatch.unsure, true);
  assert.equal(hasScriptContradiction("km", "en", "Hello there"), true);
  assert.equal(hasScriptContradiction("km", "en", "សួស្តី"), false);
});

test("normalizeDetectedAudioResult returns hasSpeech=false cleanly for silence", () => {
  const silence = normalizeDetectedAudioResult({
    candidateLanguages: ["vi", "zh"],
    rawHasSpeech: false,
    rawDetectedLang: "unknown",
    rawConfidence: "low",
    rawSourceTranscript: "",
    rawTranslatedText: "",
  });
  assert.equal(silence.hasSpeech, false);
  assert.equal(silence.unsure, false);
  assert.equal(silence.detectedLang, null);
  assert.equal(silence.targetLang, null);
});
