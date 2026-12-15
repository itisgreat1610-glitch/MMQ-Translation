import { useState } from "react";
import {
  Languages,
  Volume2,
  Copy,
  Check,
  Save,
  Loader2,
  AlertCircle,
} from "lucide-react";
import {
  LANGUAGES,
  SAMPLE_PHRASES,
  getDirectionKey,
  type PairId,
  type TranslationDirection,
} from "../utils/languagePairs";
import type { TranslationSession } from "../utils/transcriptExport";
import { LanguagePairBar } from "./LanguagePairBar";

interface DirectTextViewProps {
  direction: TranslationDirection;
  onSelectPair: (pairId: PairId) => void;
  onSwap: () => void;
  onSaveSession: (session: TranslationSession) => void;
}

type RegisterOption = "natural" | "business" | "medical" | "legal";

interface TranslationResult {
  translatedText: string;
  phoneticGuide: string;
  registerNotes: string;
}

const REGISTERS: { id: RegisterOption; label: string }[] = [
  { id: "natural", label: "Natural" },
  { id: "business", label: "Business" },
  { id: "medical", label: "Medical" },
  { id: "legal", label: "Legal" },
];

export function DirectTextView({
  direction,
  onSelectPair,
  onSwap,
  onSaveSession,
}: DirectTextViewProps) {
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

  const dirKey = getDirectionKey(direction.source, direction.target);
  const samples = SAMPLE_PHRASES[dirKey] ?? [];
  const sourceMeta = LANGUAGES[direction.source];
  const targetMeta = LANGUAGES[direction.target];

  const handleTranslate = async (overrideText?: string) => {
    const textToTranslate = (overrideText ?? sourceText).trim();
    if (!textToTranslate) {
      setErrorMsg("Enter text in the source panel before translating.");
      return;
    }

    setErrorMsg(null);
    setSavedNotice(false);
    setIsTranslating(true);

    try {
      const response = await fetch("/api/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: textToTranslate,
          sourceLang: direction.source,
          targetLang: direction.target,
          register,
          glossary,
          includePhonetic,
        }),
      });

      const data = (await response.json()) as {
        translatedText?: string;
        phoneticGuide?: string;
        registerNotes?: string;
        error?: string;
      };

      if (!response.ok) {
        throw new Error(data.error ?? `Translation failed (${response.status})`);
      }

      setResult({
        translatedText: data.translatedText ?? "",
        phoneticGuide: data.phoneticGuide ?? "",
        registerNotes: data.registerNotes ?? "",
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Translation request failed."
      );
    } finally {
      setIsTranslating(false);
    }
  };

  const handleSpeak = async () => {
    if (!result?.translatedText || isSpeaking) return;
    setErrorMsg(null);
    setIsSpeaking(true);
    try {
      const response = await fetch("/api/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: result.translatedText,
          targetLang: direction.target,
          voiceName: "Kore",
        }),
      });
      const data = (await response.json()) as {
        audioBase64?: string;
        error?: string;
      };
      if (!response.ok || !data.audioBase64) {
        throw new Error(data.error ?? "Speech synthesis failed.");
      }
      const audio = new Audio(`data:audio/wav;base64,${data.audioBase64}`);
      audio.onended = () => setIsSpeaking(false);
      audio.onerror = () => setIsSpeaking(false);
      await audio.play();
    } catch (err) {
      setIsSpeaking(false);
      setErrorMsg(
        err instanceof Error ? err.message : "Could not synthesize speech."
      );
    }
  };

  const handleCopy = async () => {
    if (!result?.translatedText) return;
    try {
      await navigator.clipboard.writeText(result.translatedText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard blocked
    }
  };

  const handleSave = () => {
    if (!result?.translatedText || !sourceText.trim()) return;
    const now = new Date();
    onSaveSession({
      id: `text-${Date.now()}`,
      title: `Direct ${sourceMeta.name} → ${targetMeta.name} Note`,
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
          phoneticGuide: result.phoneticGuide || undefined,
        },
      ],
    });
    setSavedNotice(true);
  };

  const handleSwapWithCarry = () => {
    if (result?.translatedText) {
      setSourceText(result.translatedText);
      setResult(null);
    }
    setSavedNotice(false);
    onSwap();
  };

  return (
    <div className="flex flex-col">
      <LanguagePairBar
        direction={direction}
        onSelectPair={(id) => {
          setResult(null);
          setErrorMsg(null);
          setSavedNotice(false);
          onSelectPair(id);
        }}
        onSwap={handleSwapWithCarry}
      />

      <div className="mx-auto w-full max-w-6xl space-y-5 p-5 lg:p-6">
        {/* Controls strip */}
        <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white px-5 py-3.5 md:flex-row md:items-center md:justify-between">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs font-medium text-slate-500">Register</span>
            <div
              role="group"
              aria-label="Translation register"
              className="flex items-center gap-1 rounded-lg bg-slate-100 p-0.5"
            >
              {REGISTERS.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  aria-pressed={register === r.id}
                  onClick={() => setRegister(r.id)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                    register === r.id
                      ? "bg-white text-slate-900 shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {r.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={includePhonetic}
                onChange={(e) => setIncludePhonetic(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 accent-[#0F766E]"
              />
              Phonetic / Pinyin guide
            </label>
            <input
              type="text"
              aria-label="Glossary terms"
              value={glossary}
              onChange={(e) => setGlossary(e.target.value)}
              placeholder="Glossary terms (optional)"
              className="w-48 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#0F766E] focus:outline-none"
            />
          </div>
        </div>

        {/* Dual Pane Editor */}
        <div className="grid grid-cols-1 items-stretch gap-5 lg:grid-cols-2">
          {/* Source Pane */}
          <div className="flex flex-col rounded-xl border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3">
              <label
                htmlFor="source-text-input"
                className="text-xs font-semibold text-slate-900"
              >
                {sourceMeta.name} ({sourceMeta.nativeName})
              </label>
              <span className="font-mono text-xs tabular-nums text-slate-400">
                {sourceText.length} / 8,000
              </span>
            </div>

            <textarea
              id="source-text-input"
              rows={8}
              maxLength={8000}
              value={sourceText}
              onChange={(e) => setSourceText(e.target.value)}
              placeholder={`Enter ${sourceMeta.name} text to translate directly into ${targetMeta.name}...`}
              className="w-full flex-1 resize-none border-0 bg-transparent px-5 py-4 text-base leading-relaxed text-slate-900 placeholder:text-slate-400 focus:outline-none"
            />

            {/* Sample phrases + Translate action */}
            <div className="border-t border-slate-100 px-5 py-3.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-slate-500">Quick sample:</span>
                  {samples.map((sample) => (
                    <button
                      key={sample.label}
                      type="button"
                      onClick={() => {
                        setSourceText(sample.text);
                        setErrorMsg(null);
                      }}
                      className="text-xs font-medium text-[#0F766E] underline-offset-2 hover:underline"
                    >
                      {sample.label}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  disabled={isTranslating}
                  onClick={() => void handleTranslate()}
                  className="inline-flex items-center gap-2 rounded-lg bg-[#0F766E] px-4 py-2 text-sm font-medium text-white whitespace-nowrap shrink-0 transition-colors hover:bg-[#0D625B] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E] disabled:opacity-60"
                >
                  {isTranslating ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      Translating...
                    </>
                  ) : (
                    <>
                      <Languages className="h-4 w-4" aria-hidden="true" />
                      Translate
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>

          {/* Target Pane */}
          <div className="flex flex-col rounded-xl border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3">
              <span className="text-xs font-semibold text-[#0F766E]">
                {targetMeta.name} ({targetMeta.nativeName})
              </span>
              {savedNotice && (
                <span className="text-xs font-medium text-[#16A34A]">
                  Saved to Sessions
                </span>
              )}
            </div>

            <div
              aria-live="polite"
              data-testid="translation-output"
              className="flex flex-1 flex-col justify-between px-5 py-4"
            >
              {isTranslating ? (
                <div className="space-y-3 py-2">
                  <div className="h-4 w-5/6 animate-pulse rounded bg-slate-100" />
                  <div className="h-4 w-4/6 animate-pulse rounded bg-slate-100" />
                  <div className="h-4 w-3/6 animate-pulse rounded bg-slate-100" />
                </div>
              ) : result?.translatedText ? (
                <div className="space-y-4">
                  <p className="text-base font-medium leading-relaxed text-slate-900">
                    {result.translatedText}
                  </p>
                  {result.phoneticGuide && (
                    <div className="border-t border-slate-100 pt-3">
                      <p className="text-xs font-medium text-slate-500">
                        Pronunciation / Romanization
                      </p>
                      <p className="mt-1 text-sm text-slate-700">
                        {result.phoneticGuide}
                      </p>
                    </div>
                  )}
                  {result.registerNotes && (
                    <div className="border-t border-slate-100 pt-3">
                      <p className="text-xs font-medium text-slate-500">
                        Usage note
                      </p>
                      <p className="mt-1 text-xs leading-relaxed text-slate-600">
                        {result.registerNotes}
                      </p>
                    </div>
                  )}
                </div>
              ) : (
                <p className="py-4 text-sm text-slate-400">
                  Direct {targetMeta.name} translation will appear here.
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 px-5 py-3.5">
              <button
                type="button"
                disabled={!result?.translatedText || isSpeaking}
                onClick={() => void handleSpeak()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 whitespace-nowrap shrink-0 transition-colors hover:bg-slate-50 disabled:opacity-40"
              >
                {isSpeaking ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    Speaking...
                  </>
                ) : (
                  <>
                    <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Listen
                  </>
                )}
              </button>

              <button
                type="button"
                disabled={!result?.translatedText}
                onClick={() => void handleCopy()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 whitespace-nowrap shrink-0 transition-colors hover:bg-slate-50 disabled:opacity-40"
              >
                {copied ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-[#16A34A]" aria-hidden="true" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    Copy
                  </>
                )}
              </button>

              <button
                type="button"
                disabled={!result?.translatedText}
                onClick={handleSave}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 whitespace-nowrap shrink-0 transition-colors hover:bg-slate-50 disabled:opacity-40"
              >
                <Save className="h-3.5 w-3.5" aria-hidden="true" />
                Save to Sessions
              </button>
            </div>
          </div>
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#DC2626]" aria-hidden="true" />
            <span>{errorMsg}</span>
          </div>
        )}
      </div>
    </div>
  );
}
