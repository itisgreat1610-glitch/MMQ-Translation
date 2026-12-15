import type { LangCode, TranslationDirection } from "./languagePairs";

export interface LanguageThemeEntry {
  /** Saturated atmospheric colour — for light fields, dots, rings, and low-alpha tints ONLY. Never use as text colour. */
  field: string;
  /** High-contrast ink variant (≥ 4.5:1 on paper #F6F3EC and 26% field tints) — for labels and text on tints. */
  ink: string;
  /** Human-readable English language name. */
  name: string;
}

export interface DirectionColors {
  a: string;
  b: string;
  inkA: string;
  inkB: string;
}

/**
 * Neutral Mekong brand anchor — retained for primary action buttons, focus rings, and active nav.
 */
export const BRAND_ANCHOR_COLOR = "#0D5C4B";

/**
 * Per-language colour tokens for the "Language Field" design system.
 * Saturated `field` hues must never be used for text (e.g. km #E0A030 is 2.05:1 on #F6F3EC).
 * Always use `ink` for text labels and text over tinted surfaces.
 */
export const LANGUAGE_THEME: Record<LangCode, LanguageThemeEntry> = {
  km: {
    field: "#E0A030", // Saffron / Angkor stone
    ink: "#7A5200",
    name: "Khmer",
  },
  vi: {
    field: "#E0637A", // Lotus
    ink: "#A12B45",
    name: "Vietnamese",
  },
  zh: {
    field: "#3E6FB0", // Porcelain blue
    ink: "#2B4F86",
    name: "Chinese",
  },
  en: {
    field: "#7FA6C9", // Soft sky
    ink: "#2F5D7E",
    name: "English",
  },
};

/**
 * Resolves the active translation direction into speaking (`a`/`inkA`) and
 * hearing (`b`/`inkB`) colour tokens.
 */
export function directionColors(direction: TranslationDirection): DirectionColors {
  const source = LANGUAGE_THEME[direction.source];
  const target = LANGUAGE_THEME[direction.target];
  return {
    a: source.field,
    b: target.field,
    inkA: source.ink,
    inkB: target.ink,
  };
}
