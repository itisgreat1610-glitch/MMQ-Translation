export interface RecentContextTurn {
  sourceText: string;
  translatedText: string;
}

const THAI_SCRIPT_RE = /[\u0E00-\u0E7F]/;
const LAO_SCRIPT_RE = /[\u0E80-\u0EFF]/;
const KHMER_SCRIPT_RE = /[\u1780-\u17FF]/;
const LETTER_RE = /\p{L}/u;

export function parseSampleRateFromMime(
  mimeType: string | undefined,
  fallback = 24_000
): number {
  if (!mimeType) return fallback;
  const match = mimeType.match(/rate\s*=\s*(\d{4,6})/i);
  if (!match) return fallback;
  const parsed = Number.parseInt(match[1], 10);
  if (Number.isFinite(parsed) && parsed >= 8_000 && parsed <= 96_000) {
    return parsed;
  }
  return fallback;
}

export function isValidWavBuffer(buf: Buffer): boolean {
  return (
    buf.length >= 44 &&
    buf.toString("ascii", 0, 4) === "RIFF" &&
    buf.toString("ascii", 8, 12) === "WAVE"
  );
}

export function wrapPcm16ToWavBuffer(
  pcmData: Buffer,
  sampleRate = 24_000,
  numChannels = 1
): Buffer {
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataSize = pcmData.length;
  const header = Buffer.alloc(44);

  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + dataSize, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM linear
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(dataSize, 40);

  return Buffer.concat([header, pcmData]);
}

const CONTAINERIZED_NON_WAV_RE = /^audio\/(mpeg|mp3|ogg|mp4|webm|aac|flac)\b/i;

/**
 * Ensures TTS audio returned by Gemini is browser-playable WAV.
 * - Already-valid RIFF/WAVE or containerized formats (mp3/ogg/webm/mp4) pass through untouched.
 * - Raw headerless PCM (e.g. `audio/L16;codec=pcm;rate=24000` or `audio/pcm`) gets a 44-byte RIFF/WAV header.
 */
export function ensureWavAudio(
  base64Data: string,
  rawMimeType?: string
): { audioBase64: string; mimeType: string; wrappedFromPcm: boolean } {
  const cleanMime = (rawMimeType ?? "").trim();
  const buf = Buffer.from(base64Data, "base64");

  if (buf.length === 0) {
    return {
      audioBase64: base64Data,
      mimeType: cleanMime || "audio/wav",
      wrappedFromPcm: false,
    };
  }

  if (isValidWavBuffer(buf)) {
    return {
      audioBase64: base64Data,
      mimeType: "audio/wav",
      wrappedFromPcm: false,
    };
  }

  if (cleanMime && CONTAINERIZED_NON_WAV_RE.test(cleanMime)) {
    return {
      audioBase64: base64Data,
      mimeType: cleanMime,
      wrappedFromPcm: false,
    };
  }

  const sampleRate = parseSampleRateFromMime(cleanMime, 24_000);
  const wavBuf = wrapPcm16ToWavBuffer(buf, sampleRate, 1);
  return {
    audioBase64: wavBuf.toString("base64"),
    mimeType: "audio/wav",
    wrappedFromPcm: true,
  };
}

export function hasDisallowedKhmerScriptLeak(text: string): boolean {
  return THAI_SCRIPT_RE.test(text) || LAO_SCRIPT_RE.test(text);
}

export function hasKhmerScript(text: string): boolean {
  return KHMER_SCRIPT_RE.test(text);
}

/**
 * Detects whether a Cambodian Khmer translation requires automatic script repair:
 * - Any Thai (U+0E00–U+0E7F) or Lao (U+0E80–U+0EFF) character leaked into Khmer output.
 * - A substantial text response containing letters but zero Khmer Unicode characters.
 */
export function needsKhmerScriptRepair(
  translatedText: string,
  sourceText = ""
): boolean {
  const trimmed = translatedText.trim();
  if (!trimmed) return false;
  if (hasDisallowedKhmerScriptLeak(trimmed)) {
    return true;
  }
  const letters = trimmed.match(/\p{L}/gu) ?? [];
  if (letters.length >= 6 && !hasKhmerScript(trimmed)) {
    // Allow pure brand/number echo only if source had no alphabetic sentence content
    const srcLetters = sourceText.match(/\p{L}/gu) ?? [];
    if (srcLetters.length >= 4 || LETTER_RE.test(trimmed)) {
      return true;
    }
  }
  return false;
}

function cleanContextSnippet(raw: unknown, maxLen = 220): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, "")
    .replace(/[<>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

export function sanitizeRecentContext(
  raw: unknown,
  maxTurns = 3
): RecentContextTurn[] {
  if (!Array.isArray(raw)) return [];
  const cleaned: RecentContextTurn[] = [];
  for (const item of raw.slice(-maxTurns)) {
    if (!item || typeof item !== "object") continue;
    const rec = item as { sourceText?: unknown; translatedText?: unknown };
    const sourceText = cleanContextSnippet(rec.sourceText);
    const translatedText = cleanContextSnippet(rec.translatedText);
    if (sourceText || translatedText) {
      cleaned.push({ sourceText, translatedText });
    }
  }
  return cleaned;
}

export function formatRecentContextPrompt(
  turns: readonly RecentContextTurn[]
): string {
  if (turns.length === 0) return "";
  const lines = turns.map((t, idx) => {
    const src = t.sourceText ? `Source: "${t.sourceText}"` : "";
    const tgt = t.translatedText ? `Translation: "${t.translatedText}"` : "";
    return `${idx + 1}. ${[src, tgt].filter(Boolean).join(" -> ")}`;
  });
  return (
    `Recent conversation context (for continuity of names, pronouns, and topic ONLY — do NOT re-translate these previous lines): ` +
    `<context>${lines.join(" | ")}</context>.`
  );
}
