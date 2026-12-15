export type LangCode = "km" | "vi" | "en" | "zh";

export type PairId = "km-vi" | "km-en" | "km-zh" | "zh-en";

export interface LanguageMeta {
  code: LangCode;
  name: string;
  nativeName: string;
  bcp47: string;
  scriptNote: string;
}

export interface LanguagePair {
  id: PairId;
  langA: LangCode;
  langB: LangCode;
  label: string;
  nativeLabel: string;
  useCaseHint: string;
}

export interface TranslationDirection {
  pairId: PairId;
  source: LangCode;
  target: LangCode;
}

export const LANGUAGES: Record<LangCode, LanguageMeta> = {
  km: {
    code: "km",
    name: "Khmer",
    nativeName: "ភាសាខ្មែរ",
    bcp47: "km-KH",
    scriptNote: "Khmer script",
  },
  vi: {
    code: "vi",
    name: "Vietnamese",
    nativeName: "Tiếng Việt",
    bcp47: "vi-VN",
    scriptNote: "Quốc ngữ",
  },
  en: {
    code: "en",
    name: "English",
    nativeName: "English",
    bcp47: "en-US",
    scriptNote: "Latin",
  },
  zh: {
    code: "zh",
    name: "Chinese",
    nativeName: "中文",
    bcp47: "zh-CN",
    scriptNote: "Simplified Mandarin",
  },
};

export const LANGUAGE_PAIRS: LanguagePair[] = [
  {
    id: "km-vi",
    langA: "km",
    langB: "vi",
    label: "Khmer ↔ Vietnamese",
    nativeLabel: "ភាសាខ្មែរ ↔ Tiếng Việt",
    useCaseHint: "Cross-border trade, logistics, medical & border affairs",
  },
  {
    id: "km-en",
    langA: "km",
    langB: "en",
    label: "Khmer ↔ English",
    nativeLabel: "ភាសាខ្មែរ ↔ English",
    useCaseHint: "NGO briefings, enterprise meetings & hospitality",
  },
  {
    id: "km-zh",
    langA: "km",
    langB: "zh",
    label: "Khmer ↔ Chinese",
    nativeLabel: "ភាសាខ្មែរ ↔ 中文",
    useCaseHint: "Manufacturing, construction, real estate & investment",
  },
  {
    id: "zh-en",
    langA: "zh",
    langB: "en",
    label: "Chinese ↔ English",
    nativeLabel: "中文 ↔ English",
    useCaseHint: "Regional headquarters, procurement & executive calls",
  },
];

export function isValidDirection(source: LangCode, target: LangCode): boolean {
  if (source === target) return false;
  return LANGUAGE_PAIRS.some(
    (p) =>
      (p.langA === source && p.langB === target) ||
      (p.langB === source && p.langA === target)
  );
}

export function findPairForDirection(
  source: LangCode,
  target: LangCode
): LanguagePair | undefined {
  return LANGUAGE_PAIRS.find(
    (p) =>
      (p.langA === source && p.langB === target) ||
      (p.langB === source && p.langA === target)
  );
}

export function swapDirection(dir: TranslationDirection): TranslationDirection {
  return {
    pairId: dir.pairId,
    source: dir.target,
    target: dir.source,
  };
}

export function selectPair(pairId: PairId): TranslationDirection {
  const pair = LANGUAGE_PAIRS.find((p) => p.id === pairId) ?? LANGUAGE_PAIRS[0];
  return {
    pairId: pair.id,
    source: pair.langA,
    target: pair.langB,
  };
}

export function getDirectionKey(source: LangCode, target: LangCode): string {
  return `${source}->${target}`;
}

export function getDefaultPairForHostLang(hostLang: LangCode): PairId {
  if (hostLang === "vi") return "km-vi";
  if (hostLang === "en") return "km-en";
  if (hostLang === "zh") return "km-zh";
  return "km-vi";
}
