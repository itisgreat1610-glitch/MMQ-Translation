import type { LangCode } from "./languagePairs";

/** One friendly example sentence per language, used for the empty-state ghost conversation. */
export const EXAMPLE_PHRASES: Record<LangCode, string> = {
  km: "សួស្តី តើអ្នកសុខសប្បាយជាទេ?",
  vi: "Xin chào, bạn khỏe không?",
  zh: "你好，你好吗？",
  en: "Hello, how are you?",
};
