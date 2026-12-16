import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { LangCode } from "../utils/languagePairs";
import type { CaptureHealthIssueCode } from "../utils/captureHealth";
import {
  UI_LANG_STORAGE_KEY,
  getUiLocaleTag,
  resolveInitialUiState,
  translateCaptureHealthCode,
  translateLanguageName,
  translateMessage,
  translateMicStartError,
  translateServerError,
  type MessageKey,
  type UiLang,
} from "./index";

interface I18nContextValue {
  uiLang: UiLang;
  localeTag: string;
  needsFirstVisitPicker: boolean;
  setUiLang: (next: UiLang) => void;
  t: (key: MessageKey, vars?: Record<string, string | number>) => string;
  tLang: (lang: LangCode) => string;
  tServerError: (
    code?: string | null,
    fallbackMessage?: string | null,
    defaultKey?: MessageKey
  ) => string;
  tCaptureHealth: (code: CaptureHealthIssueCode) => string;
  tMicError: (err: unknown) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

function readInitialBrowserState() {
  const search = typeof window !== "undefined" ? window.location.search : "";
  let stored: string | null = null;
  try {
    stored =
      typeof localStorage !== "undefined"
        ? localStorage.getItem(UI_LANG_STORAGE_KEY)
        : null;
  } catch {
    stored = null;
  }
  const browserLanguages =
    typeof navigator !== "undefined"
      ? navigator.languages && navigator.languages.length > 0
        ? navigator.languages
        : navigator.language
          ? [navigator.language]
          : []
      : [];

  return resolveInitialUiState({ search, stored, browserLanguages });
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const initial = useMemo(() => readInitialBrowserState(), []);
  const [uiLang, setUiLangState] = useState<UiLang>(initial.uiLang);
  const [needsFirstVisitPicker, setNeedsFirstVisitPicker] = useState<boolean>(
    initial.needsFirstVisitPicker
  );

  useEffect(() => {
    if (initial.shouldPersist) {
      try {
        localStorage.setItem(UI_LANG_STORAGE_KEY, initial.uiLang);
      } catch {
        // Ignore storage errors in private browsing
      }
    }
  }, [initial.shouldPersist, initial.uiLang]);

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.lang = uiLang;
    }
  }, [uiLang]);

  const setUiLang = useCallback((next: UiLang) => {
    setUiLangState(next);
    setNeedsFirstVisitPicker(false);
    try {
      localStorage.setItem(UI_LANG_STORAGE_KEY, next);
    } catch {
      // Ignore storage errors
    }
  }, []);

  const t = useCallback(
    (key: MessageKey, vars?: Record<string, string | number>) =>
      translateMessage(uiLang, key, vars),
    [uiLang]
  );

  const tLang = useCallback(
    (lang: LangCode) => translateLanguageName(uiLang, lang),
    [uiLang]
  );

  const tServerError = useCallback(
    (
      code?: string | null,
      fallbackMessage?: string | null,
      defaultKey?: MessageKey
    ) => translateServerError(uiLang, code, fallbackMessage, defaultKey),
    [uiLang]
  );

  const tCaptureHealth = useCallback(
    (code: CaptureHealthIssueCode) => translateCaptureHealthCode(uiLang, code),
    [uiLang]
  );

  const tMicError = useCallback(
    (err: unknown) => translateMicStartError(uiLang, err),
    [uiLang]
  );

  const value = useMemo<I18nContextValue>(
    () => ({
      uiLang,
      localeTag: getUiLocaleTag(uiLang),
      needsFirstVisitPicker,
      setUiLang,
      t,
      tLang,
      tServerError,
      tCaptureHealth,
      tMicError,
    }),
    [
      uiLang,
      needsFirstVisitPicker,
      setUiLang,
      t,
      tLang,
      tServerError,
      tCaptureHealth,
      tMicError,
    ]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error("useI18n must be used inside I18nProvider");
  }
  return ctx;
}
