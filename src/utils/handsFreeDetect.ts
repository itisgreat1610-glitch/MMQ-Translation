import type { LangCode } from "./languagePairs";

export type DetectionConfidence = "high" | "medium" | "low";

const VALID_LANG_SET: ReadonlySet<string> = new Set<LangCode>([
  "km",
  "vi",
  "zh",
  "en",
]);

function isLangCode(value: unknown): value is LangCode {
  return typeof value === "string" && VALID_LANG_SET.has(value);
}

/**
 * Validates optional `candidateLanguages` from POST /api/translate-audio.
 * - `undefined` / `null` -> returns `null` (single-direction mode).
 * - Exactly two distinct supported LangCodes -> returns `[langA, langB]`.
 * - Anything else -> returns `"invalid"`.
 */
export function parseCandidateLanguages(
  raw: unknown
): [LangCode, LangCode] | null | "invalid" {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (!Array.isArray(raw) || raw.length !== 2) {
    return "invalid";
  }
  const [a, b] = raw;
  if (!isLangCode(a) || !isLangCode(b) || a === b) {
    return "invalid";
  }
  return [a, b];
}

export function normalizeConfidence(raw: unknown): DetectionConfidence {
  if (typeof raw !== "string") return "low";
  const lower = raw.trim().toLowerCase();
  if (lower === "high") return "high";
  if (lower === "medium") return "medium";
  return "low";
}

function countMatches(text: string, re: RegExp): number {
  const matches = text.match(re);
  return matches ? matches.length : 0;
}

/**
 * Sanity-checks whether the transcribed script contradicts `detectedLang`
 * when the two candidate languages use distinct scripts (e.g., Khmer vs. CJK vs. Latin).
 * Returns true if the transcript looks inconsistent and should be marked `unsure`.
 */
export function hasScriptContradiction(
  detectedLang: LangCode,
  otherLang: LangCode,
  sourceTranscript: string
): boolean {
  const trimmed = sourceTranscript.trim();
  if (!trimmed) return true;

  const khmerCount = countMatches(trimmed, /[\u1780-\u17FF]/g);
  const cjkCount = countMatches(trimmed, /[\u4E00-\u9FFF]/g);
  const latinCount = countMatches(trimmed, /[A-Za-z\u00C0-\u024F\u1E00-\u1EFF]/g);

  // If detected as Khmer, there must be Khmer script (not purely Latin/CJK)
  if (detectedLang === "km" && khmerCount === 0 && (cjkCount > 0 || latinCount > 0)) {
    return true;
  }
  // If detected as Chinese, there must be CJK characters (not purely Khmer/Latin)
  if (detectedLang === "zh" && cjkCount === 0 && (khmerCount > 0 || latinCount > 0)) {
    return true;
  }
  // If detected as Latin-script (en or vi), but transcript is predominantly Khmer or CJK
  if (
    (detectedLang === "en" || detectedLang === "vi") &&
    latinCount === 0 &&
    ((otherLang === "km" && khmerCount > 0) || (otherLang === "zh" && cjkCount > 0))
  ) {
    return true;
  }

  return false;
}

export interface NormalizedAutoDetectResult {
  hasSpeech: boolean;
  unsure: boolean;
  detectedLang: LangCode | null;
  targetLang: LangCode | null;
  confidence: DetectionConfidence;
  sourceTranscript: string;
  translatedText: string;
  phoneticGuide: string;
}

/**
 * Normalizes raw Gemini JSON output for two-language auto-detection into a safe,
 * unambiguous contract:
 * - No speech -> `{ hasSpeech: false, unsure: false, detectedLang: null, targetLang: null, ... }`
 * - Uncertain / low confidence / unknown language / script contradiction / empty translation ->
 *   `{ hasSpeech: true, unsure: true, detectedLang: null, targetLang: null, ... }`
 * - Confident detection ->
 *   `{ hasSpeech: true, unsure: false, detectedLang, targetLang, ... }`
 */
export function normalizeDetectedAudioResult(params: {
  candidateLanguages: [LangCode, LangCode];
  rawHasSpeech?: boolean;
  rawDetectedLang?: unknown;
  rawConfidence?: unknown;
  rawSourceTranscript?: string;
  rawTranslatedText?: string;
  rawPhoneticGuide?: string;
}): NormalizedAutoDetectResult {
  const {
    candidateLanguages,
    rawHasSpeech,
    rawDetectedLang,
    rawConfidence,
    rawSourceTranscript,
    rawTranslatedText,
    rawPhoneticGuide,
  } = params;

  const sourceTranscript = (rawSourceTranscript ?? "").trim();
  const translatedText = (rawTranslatedText ?? "").trim();
  const phoneticGuide = (rawPhoneticGuide ?? "").trim();

  if (!rawHasSpeech) {
    return {
      hasSpeech: false,
      unsure: false,
      detectedLang: null,
      targetLang: null,
      confidence: "low",
      sourceTranscript: "",
      translatedText: "",
      phoneticGuide: "",
    };
  }

  const confidence = normalizeConfidence(rawConfidence);
  const detectedRaw =
    typeof rawDetectedLang === "string"
      ? rawDetectedLang.trim().toLowerCase()
      : "";
  const isCandidate =
    detectedRaw === candidateLanguages[0] ||
    detectedRaw === candidateLanguages[1];

  if (!isCandidate || confidence === "low" || !translatedText) {
    return {
      hasSpeech: true,
      unsure: true,
      detectedLang: null,
      targetLang: null,
      confidence: "low",
      sourceTranscript,
      translatedText: "",
      phoneticGuide: "",
    };
  }

  const detectedLang = detectedRaw as LangCode;
  const targetLang: LangCode =
    detectedLang === candidateLanguages[0]
      ? candidateLanguages[1]
      : candidateLanguages[0];

  if (hasScriptContradiction(detectedLang, targetLang, sourceTranscript)) {
    return {
      hasSpeech: true,
      unsure: true,
      detectedLang: null,
      targetLang: null,
      confidence: "low",
      sourceTranscript,
      translatedText: "",
      phoneticGuide: "",
    };
  }

  return {
    hasSpeech: true,
    unsure: false,
    detectedLang,
    targetLang,
    confidence,
    sourceTranscript,
    translatedText,
    phoneticGuide,
  };
}
