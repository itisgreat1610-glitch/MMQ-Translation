import { useEffect, useRef, useState } from "react";
import {
  Languages,
  Volume2,
  Copy,
  Check,
  Save,
  Loader2,
  AlertCircle,
  SlidersHorizontal,
  ChevronDown,
} from "lucide-react";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import {
  LANGUAGES,
  getDirectionKey,
  type LangCode,
  type TranslationDirection,
} from "../utils/languagePairs";
import { SAMPLE_PHRASES } from "../utils/samplePhrases";
import {
  playBase64Audio,
  unlockSharedAudioPlayback,
  type ActiveAudioPlayback,
} from "../utils/audioPlayback";
import type { TranslationSession } from "../utils/transcriptExport";
import { useI18n } from "../i18n/context";
import type { MessageKey } from "../i18n";
import { LanguagePairBar } from "./LanguagePairBar";

interface DirectTextViewProps {
  direction: TranslationDirection;
  onSelectSource: (lang: LangCode) => void;
  onSelectTarget: (lang: LangCode) => void;
  onSwap: () => void;
  onSaveSession: (session: TranslationSession) => void;
}

type RegisterOption = "natural" | "business" | "medical" | "legal";

interface TranslationResult {
  translatedText: string;
  phoneticGuide: string;
  registerNotes: string;
}

const REGISTERS: { id: RegisterOption; labelKey: MessageKey }[] = [
  { id: "natural", labelKey: "text.register.natural" },
  { id: "business", labelKey: "text.register.business" },
  { id: "medical", labelKey: "text.register.medical" },
  { id: "legal", labelKey: "text.register.legal" },
];

export function DirectTextView({
  direction,
  onSelectSource,
  onSelectTarget,
  onSwap,
  onSaveSession,
}: DirectTextViewProps) {
  const { uiLang, t, tLang, tServerError } = useI18n();
  const [sourceText, setSourceText] = useState("");
  const [register, setRegister] = useState<RegisterOption>("business");
  const [glossary, setGlossary] = useState("");
  const [includePhonetic, setIncludePhonetic] = useState(true);
  const [isTranslating, setIsTranslating] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [result, setResult] = useState<TranslationResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [showOptions, setShowOptions] = useState(false);

  const activePlaybackRef = useRef<ActiveAudioPlayback | null>(null);
  const translateAbortRef = useRef<AbortController | null>(null);
  const ttsAbortRef = useRef<AbortController | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const abortTranslation = () => {
    if (translateAbortRef.current) {
      translateAbortRef.current.abort();
      translateAbortRef.current = null;
    }
  };

  const stopSpeakingAudio = () => {
    if (ttsAbortRef.current) {
      ttsAbortRef.current.abort();
      ttsAbortRef.current = null;
    }
    if (activePlaybackRef.current) {
      activePlaybackRef.current.cancel();
      activePlaybackRef.current = null;
    }
    setIsSpeaking(false);
  };

  useEffect(() => {
    return () => {
      abortTranslation();
      stopSpeakingAudio();
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const dirKey = getDirectionKey(direction.source, direction.target);
  const samples = SAMPLE_PHRASES[dirKey] ?? [];
  const sourceMeta = LANGUAGES[direction.source];
  const targetMeta = LANGUAGES[direction.target];
  const sourceName = tLang(direction.source);
  const targetName = tLang(direction.target);

  const handleTranslate = async (overrideText?: string) => {
    const textToTranslate = (overrideText ?? sourceText).trim();
    if (!textToTranslate) {
      setErrorMsg(t("text.err.empty"));
      return;
    }

    abortTranslation();
    stopSpeakingAudio();
    const controller = new AbortController();
    translateAbortRef.current = controller;

    setErrorMsg(null);
    setSavedNotice(false);
    setIsTranslating(true);

    try {
      const response = await fetch("/api/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          text: textToTranslate,
          sourceLang: direction.source,
          targetLang: direction.target,
          register,
          glossary,
          includePhonetic,
        }),
      });

      const data = (await response.json().catch(() => ({}))) as {
        translatedText?: string;
        phoneticGuide?: string;
        registerNotes?: string;
        error?: string;
        code?: string;
      };

      if (controller.signal.aborted) return;

      if (!response.ok) {
        throw new Error(
          tServerError(data.code, data.error, "text.err.translateFailed")
        );
      }

      setResult({
        translatedText: data.translatedText ?? "",
        phoneticGuide: data.phoneticGuide ?? "",
        registerNotes: data.registerNotes ?? "",
      });
    } catch (err) {
      if (
        controller.signal.aborted ||
        (err instanceof DOMException && err.name === "AbortError")
      ) {
        return;
      }
      setErrorMsg(
        err instanceof Error && err.message
          ? err.message
          : t("text.err.translateFailed")
      );
    } finally {
      if (translateAbortRef.current === controller) {
        translateAbortRef.current = null;
        setIsTranslating(false);
      }
    }
  };

  const handleSpeak = async () => {
    if (!result?.translatedText || isSpeaking) return;
    unlockSharedAudioPlayback();
    stopSpeakingAudio();

    const controller = new AbortController();
    ttsAbortRef.current = controller;

    setErrorMsg(null);
    setIsSpeaking(true);
    try {
      const response = await fetch("/api/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          text: result.translatedText,
          targetLang: direction.target,
          voiceName: "Kore",
        }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        audioBase64?: string;
        error?: string;
        code?: string;
      };
      if (controller.signal.aborted) return;

      if (!response.ok || !data.audioBase64) {
        throw new Error(tServerError(data.code, data.error, "text.err.ttsFailed"));
      }

      const playback = playBase64Audio({
        audioBase64: data.audioBase64,
        playbackRate: direction.target === "km" ? 1.15 : 1.0,
      });
      activePlaybackRef.current = playback;
      await playback.finished;
      if (activePlaybackRef.current === playback) {
        activePlaybackRef.current = null;
      }
      if (!controller.signal.aborted) {
        setIsSpeaking(false);
      }
    } catch (err) {
      if (
        controller.signal.aborted ||
        (err instanceof DOMException && err.name === "AbortError")
      ) {
        return;
      }
      stopSpeakingAudio();
      setErrorMsg(
        err instanceof Error && err.message ? err.message : t("text.err.ttsFailed")
      );
    } finally {
      if (ttsAbortRef.current === controller) {
        ttsAbortRef.current = null;
      }
    }
  };

  const handleCopy = async () => {
    if (!result?.translatedText) return;
    try {
      await navigator.clipboard.writeText(result.translatedText);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 1800);
    } catch {
      // Clipboard blocked
    }
  };

  const handleSave = () => {
    if (!result?.translatedText || !sourceText.trim()) return;
    const now = new Date();
    onSaveSession({
      id: `text-${Date.now()}`,
      title: t("text.savedTitle", { source: sourceName, target: targetName }),
      mode: "text",
      pairId: direction.pairId,
      sourceLang: direction.source,
      targetLang: direction.target,
      createdAt: now.toISOString(),
      durationSeconds: 0,
      segments: [
        {
          id: `seg-${Date.now()}`,
          offsetSeconds: 0,
          sourceLang: direction.source,
          targetLang: direction.target,
          sourceText: sourceText.trim(),
          translatedText: result.translatedText,
          phoneticGuide: includePhonetic
            ? result.phoneticGuide || undefined
            : undefined,
        },
      ],
    });
    setSavedNotice(true);
  };

  const handleSwapWithCarry = () => {
    abortTranslation();
    setIsTranslating(false);
    stopSpeakingAudio();
    if (result?.translatedText) {
      setSourceText(result.translatedText);
      setResult(null);
    }
    setSavedNotice(false);
    onSwap();
  };

  return (
    <div className="space-y-6">
      <LanguagePairBar
        direction={direction}
        disabled={isTranslating}
        onSelectSource={(lang) => {
          abortTranslation();
          setIsTranslating(false);
          stopSpeakingAudio();
          setResult(null);
          setErrorMsg(null);
          setSavedNotice(false);
          onSelectSource(lang);
        }}
        onSelectTarget={(lang) => {
          abortTranslation();
          setIsTranslating(false);
          stopSpeakingAudio();
          setResult(null);
          setErrorMsg(null);
          setSavedNotice(false);
          onSelectTarget(lang);
        }}
        onSwap={handleSwapWithCarry}
      />

      {/* Tone & Optional Settings */}
      <div className="surface-card rounded-3xl px-5 py-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="text-sm font-semibold text-[#524E46]">
              {t("text.toneLabel")}
            </span>
            <div
              role="group"
              aria-label={t("text.registerAria")}
              className="flex max-w-full flex-wrap items-center gap-1.5 rounded-2xl bg-[#F6F3EC] p-1"
            >
              {REGISTERS.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  aria-pressed={register === r.id}
                  onClick={() => setRegister(r.id)}
                  className={`min-h-[40px] max-w-full rounded-xl px-3.5 py-1.5 text-sm font-semibold transition-colors ${
                    register === r.id
                      ? "bg-white text-[#181613] shadow-xs"
                      : "text-[#524E46] hover:text-[#181613]"
                  }`}
                >
                  {t(r.labelKey)}
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            aria-expanded={showOptions}
            onClick={() => setShowOptions((s) => !s)}
            className="inline-flex min-h-[44px] max-w-full items-center justify-center gap-2 rounded-full border border-[#181613]/10 bg-[#FAF8F4] px-4 py-1.5 text-sm font-semibold text-[#3A3731] shrink-0 transition-colors hover:bg-[#EFECE4]"
          >
            <SlidersHorizontal className="h-4 w-4 shrink-0 text-[#0D5C4B]" aria-hidden="true" />
            <span>{t("text.optionsToggle")}</span>
            <ChevronDown
              className={`h-4 w-4 shrink-0 transition-transform ${showOptions ? "rotate-180" : ""}`}
              aria-hidden="true"
            />
          </button>
        </div>

        <AnimatePresence initial={false}>
          {showOptions && (
            <m.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.2 }}
              className="overflow-hidden"
            >
              <div className="mt-4 flex flex-col gap-4 border-t border-[#181613]/[0.07] pt-4 md:flex-row md:items-center md:justify-between">
                <label className="inline-flex cursor-pointer items-center gap-2.5 text-base font-medium text-[#181613]">
                  <input
                    type="checkbox"
                    checked={includePhonetic}
                    onChange={(e) => setIncludePhonetic(e.target.checked)}
                    className="h-5 w-5 rounded border-[#181613]/25 accent-[#0D5C4B]"
                  />
                  <span>{t("text.showPhonetic")}</span>
                </label>
                <div className="w-full md:w-80">
                  <label htmlFor="text-glossary-input" className="sr-only">
                    {t("text.glossarySr")}
                  </label>
                  <input
                    id="text-glossary-input"
                    type="text"
                    aria-label={t("text.glossaryAria")}
                    value={glossary}
                    onChange={(e) => setGlossary(e.target.value)}
                    placeholder={t("text.glossaryPlaceholder")}
                    className="min-h-[46px] w-full rounded-2xl border border-[#181613]/15 bg-[#FAF8F4] px-4 py-2 text-base text-[#181613] placeholder:text-[#6E685E] focus:border-[#0D5C4B] focus:bg-white focus:outline-none"
                  />
                </div>
              </div>
            </m.div>
          )}
        </AnimatePresence>
      </div>

      {/* Dual Large-Print Editor */}
      <div className="grid grid-cols-1 items-stretch gap-6 lg:grid-cols-2">
        {/* Source Pane */}
        <div className="surface-card min-w-0 flex flex-col rounded-3xl overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#181613]/[0.07] px-6 py-4">
            <label
              htmlFor="source-text-input"
              className="text-base font-bold text-[#181613]"
            >
              {sourceName}{" "}
              {sourceMeta.nativeName !== sourceName && (
                <span className="font-normal text-[#524E46]">
                  ({sourceMeta.nativeName})
                </span>
              )}
            </label>
            <span className="font-mono text-xs tabular-nums shrink-0 text-[#635D54]">
              {sourceText.length} / 8,000
            </span>
          </div>

          <textarea
            id="source-text-input"
            rows={7}
            maxLength={8000}
            value={sourceText}
            onChange={(e) => {
              setSourceText(e.target.value);
              setResult(null);
              setSavedNotice(false);
            }}
            placeholder={t("text.placeholder", { lang: sourceName })}
            className="w-full flex-1 resize-none border-0 bg-transparent px-6 py-5 text-lg sm:text-xl leading-relaxed text-[#181613] placeholder:text-[#6E685E] focus:outline-none"
          />

          <div className="border-t border-[#181613]/[0.07] bg-[#FAF8F4] px-6 py-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium text-[#635D54]">
                  {t("text.trySample")}
                </span>
                {samples.map((sample) => (
                  <button
                    key={sample.label}
                    type="button"
                    onClick={() => {
                      setSourceText(sample.text);
                      setResult(null);
                      setSavedNotice(false);
                      setErrorMsg(null);
                    }}
                    className="min-h-[38px] max-w-full rounded-full bg-white px-3 py-1 text-sm font-semibold text-[#0D5C4B] border border-[#0D5C4B]/15 transition-colors hover:bg-[#E8F3EF]"
                  >
                    {sample.labels[uiLang] ?? sample.label}
                  </button>
                ))}
              </div>

              <m.button
                type="button"
                whileTap={{ scale: 0.98 }}
                disabled={isTranslating}
                onClick={() => void handleTranslate()}
                className="inline-flex min-h-[52px] items-center justify-center gap-2.5 rounded-2xl bg-[#0D5C4B] px-7 py-3 text-base font-semibold text-white shadow-sm shrink-0 transition-colors hover:bg-[#094538] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D5C4B] disabled:opacity-60"
              >
                {isTranslating ? (
                  <>
                    <Loader2 className="h-5 w-5 animate-spin shrink-0" aria-hidden="true" />
                    <span>{t("text.translating")}</span>
                  </>
                ) : (
                  <>
                    <Languages className="h-5 w-5 shrink-0" aria-hidden="true" />
                    <span>{t("text.translateBtn")}</span>
                  </>
                )}
              </m.button>
            </div>
          </div>
        </div>

        {/* Target Pane */}
        <div className="surface-card min-w-0 flex flex-col rounded-3xl overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#181613]/[0.07] px-6 py-4">
            <span className="text-base font-bold text-[#0D5C4B]">
              {targetName}{" "}
              {targetMeta.nativeName !== targetName && (
                <span className="font-normal text-[#3A6B5F]">
                  ({targetMeta.nativeName})
                </span>
              )}
            </span>
            {savedNotice && (
              <span className="rounded-full bg-[#E8F3EF] px-3 py-0.5 text-xs font-semibold text-[#0D5C4B]">
                {t("text.savedBadge")}
              </span>
            )}
          </div>

          <div
            aria-live="polite"
            data-testid="translation-output"
            className="flex flex-1 flex-col justify-between px-6 py-5"
          >
            {isTranslating ? (
              <div className="space-y-4 py-2">
                <div className="h-5 w-5/6 animate-pulse rounded-lg bg-[#EFECE4]" />
                <div className="h-5 w-4/6 animate-pulse rounded-lg bg-[#EFECE4]" />
                <div className="h-5 w-3/6 animate-pulse rounded-lg bg-[#EFECE4]" />
              </div>
            ) : result?.translatedText ? (
              <div className="space-y-5">
                <p className="break-words text-xl sm:text-2xl font-semibold leading-relaxed text-[#181613]">
                  {result.translatedText}
                </p>
                {includePhonetic && result.phoneticGuide && (
                  <div className="rounded-2xl bg-[#FAF8F4] p-4 border border-[#181613]/[0.06]">
                    <p className="text-xs font-semibold uppercase tracking-wider text-[#635D54]">
                      {t("text.howToPronounce")}
                    </p>
                    <p className="mt-1 break-words text-base leading-relaxed text-[#3A3731]">
                      {result.phoneticGuide}
                    </p>
                  </div>
                )}
                {result.registerNotes && (
                  <div className="border-t border-[#181613]/[0.07] pt-3.5">
                    <p className="text-xs font-semibold uppercase tracking-wider text-[#635D54]">
                      {t("text.noteLabel")}
                    </p>
                    <p className="mt-1 break-words text-sm leading-relaxed text-[#524E46]">
                      {result.registerNotes}
                    </p>
                  </div>
                )}
              </div>
            ) : (
              <p className="py-6 text-lg text-[#6E685E]">
                {t("text.outputPlaceholder", { lang: targetName })}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-[#181613]/[0.07] bg-[#FAF8F4] px-6 py-4">
            <button
              type="button"
              disabled={!result?.translatedText || isSpeaking}
              onClick={() => void handleSpeak()}
              className="inline-flex min-h-[48px] items-center gap-2 rounded-2xl bg-[#0D5C4B] px-5 py-2.5 text-sm font-semibold text-white shrink-0 transition-colors hover:bg-[#094538] disabled:opacity-40"
            >
              {isSpeaking ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin shrink-0" aria-hidden="true" />
                  <span>{t("text.speaking")}</span>
                </>
              ) : (
                <>
                  <Volume2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{t("text.readAloud")}</span>
                </>
              )}
            </button>

            <button
              type="button"
              disabled={!result?.translatedText}
              onClick={() => void handleCopy()}
              className="inline-flex min-h-[48px] items-center gap-2 rounded-2xl border border-[#181613]/12 bg-white px-4 py-2.5 text-sm font-semibold text-[#181613] shrink-0 transition-colors hover:bg-[#F6F3EC] disabled:opacity-40"
            >
              {copied ? (
                <>
                  <Check className="h-4 w-4 shrink-0 text-[#0D5C4B]" aria-hidden="true" />
                  <span>{t("text.copied")}</span>
                </>
              ) : (
                <>
                  <Copy className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{t("text.copy")}</span>
                </>
              )}
            </button>

            <button
              type="button"
              disabled={!result?.translatedText || !sourceText.trim()}
              onClick={handleSave}
              className="inline-flex min-h-[48px] items-center gap-2 rounded-2xl border border-[#181613]/12 bg-white px-4 py-2.5 text-sm font-semibold text-[#181613] shrink-0 transition-colors hover:bg-[#F6F3EC] disabled:opacity-40"
            >
              <Save className="h-4 w-4 shrink-0 text-[#0D5C4B]" aria-hidden="true" />
              <span>{t("text.save")}</span>
            </button>
          </div>
        </div>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-2xl border border-red-200 bg-red-50 px-5 py-4 text-base text-red-900"
        >
          <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-[#C92A2A]" aria-hidden="true" />
          <span>{errorMsg}</span>
        </div>
      )}
    </div>
  );
}
