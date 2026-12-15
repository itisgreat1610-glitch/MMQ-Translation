import type { LangCode } from "./languagePairs";

/** One piece of a sentence. Joining every `text` reproduces the input exactly. */
export interface WordPiece {
  text: string;
  /** True for real words; false for whitespace and punctuation. */
  wordLike: boolean;
}

const BCP47: Record<LangCode, string> = {
  km: "km",
  vi: "vi",
  zh: "zh",
  en: "en",
};

// Khmer: consonants start a cluster; dependent vowels, signs and the coeng
// (U+17D2, which glues the next consonant underneath) always stay attached.
const isKhmerBase = (cp: number) => cp >= 0x1780 && cp <= 0x17b3;
const isKhmerAttached = (cp: number) =>
  (cp >= 0x17b4 && cp <= 0x17d3) || cp === 0x17dd;

/** Splits Khmer into grapheme-like clusters without ever cutting a cluster. */
export function khmerClusters(text: string): string[] {
  const clusters: string[] = [];
  let afterCoeng = false;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    const attach =
      clusters.length > 0 &&
      (isKhmerAttached(cp) || (afterCoeng && isKhmerBase(cp)));
    if (attach) {
      clusters[clusters.length - 1] += ch;
    } else {
      clusters.push(ch);
    }
    afterCoeng = cp === 0x17d2;
  }
  return clusters;
}

/**
 * Fallback when `Intl.Segmenter` is missing: groups ~3 clusters for Khmer,
 * ~2 characters for Chinese, and splits on spaces for everything else.
 */
export function fallbackSplit(text: string, lang: LangCode): WordPiece[] {
  if (lang === "km" || lang === "zh") {
    const units = lang === "km" ? khmerClusters(text) : Array.from(text);
    const size = lang === "km" ? 3 : 2;
    const pieces: WordPiece[] = [];
    for (let i = 0; i < units.length; i += size) {
      const chunk = units.slice(i, i + size).join("");
      pieces.push({ text: chunk, wordLike: /\S/.test(chunk) });
    }
    return pieces;
  }
  return (text.match(/\s+|\S+/g) ?? []).map((t) => ({
    text: t,
    wordLike: /\S/.test(t),
  }));
}

const segmenterCache = new Map<LangCode, Intl.Segmenter>();

function getSegmenter(lang: LangCode): Intl.Segmenter | null {
  if (typeof Intl === "undefined" || typeof Intl.Segmenter !== "function") {
    return null;
  }
  const cached = segmenterCache.get(lang);
  if (cached) return cached;
  try {
    const segmenter = new Intl.Segmenter(BCP47[lang], { granularity: "word" });
    segmenterCache.set(lang, segmenter);
    return segmenter;
  } catch {
    return null;
  }
}

/** Splits a sentence into word pieces; the pieces always re-join to `text`. */
export function splitWords(text: string, lang: LangCode): WordPiece[] {
  if (!text) return [];
  const segmenter = getSegmenter(lang);
  if (segmenter) {
    try {
      const pieces: WordPiece[] = [];
      for (const seg of segmenter.segment(text)) {
        pieces.push({ text: seg.segment, wordLike: Boolean(seg.isWordLike) });
      }
      if (pieces.length > 0) return pieces;
    } catch {
      // fall through to the manual splitter
    }
  }
  return fallbackSplit(text, lang);
}
