import { memo, useId, useState } from "react";
import { ArrowLeftRight, ChevronDown } from "lucide-react";
import { AnimatePresence, useReducedMotion } from "motion/react";
import * as m from "motion/react-m";
import {
  ALL_LANGUAGES,
  LANGUAGES,
  type LangCode,
  type TranslationDirection,
} from "../utils/languagePairs";
import { LANGUAGE_THEME } from "../utils/languageTheme";
import { useI18n } from "../i18n/context";
import {
  LanguageFlagSymbol,
  ListeningEarSymbol,
  SpeakingMouthSymbol,
} from "./UniversalSymbols";

interface LanguagePairBarProps {
  direction: TranslationDirection;
  onSelectSource: (lang: LangCode) => void;
  onSelectTarget: (lang: LangCode) => void;
  onSwap: () => void;
  disabled?: boolean;
}

const EASE_OUT_QUINT = [0.22, 1, 0.36, 1] as const;

function formatPickerOption(code: LangCode, localizedName: string): string {
  const meta = LANGUAGES[code];
  return meta.nativeName !== localizedName
    ? `${meta.nativeName} — ${localizedName}`
    : meta.nativeName;
}

export const LanguagePairBar = memo(function LanguagePairBar({
  direction,
  onSelectSource,
  onSelectTarget,
  onSwap,
  disabled = false,
}: LanguagePairBarProps) {
  const { t, tLang } = useI18n();
  const [swapCount, setSwapCount] = useState(0);
  const prefersReducedMotion = useReducedMotion();
  const baseId = useId();
  const sourceSelectId = `${baseId}-speak`;
  const targetSelectId = `${baseId}-hear`;

  const sourceMeta = LANGUAGES[direction.source];
  const targetMeta = LANGUAGES[direction.target];
  const sourceTheme = LANGUAGE_THEME[direction.source];
  const targetTheme = LANGUAGE_THEME[direction.target];

  const handleSwap = () => {
    setSwapCount((c) => c + 1);
    onSwap();
  };

  const handleSourceChange = (nextLang: LangCode) => {
    if (nextLang === direction.source) return;
    if (nextLang === direction.target) {
      setSwapCount((c) => c + 1);
    }
    onSelectSource(nextLang);
  };

  const handleTargetChange = (nextLang: LangCode) => {
    if (nextLang === direction.target) return;
    if (nextLang === direction.source) {
      setSwapCount((c) => c + 1);
    }
    onSelectTarget(nextLang);
  };

  const slideTransition = prefersReducedMotion
    ? { duration: 0 }
    : { duration: 0.45, ease: EASE_OUT_QUINT };

  return (
    <section
      aria-label={t("pairBar.sectionAria")}
      className="surface-card rounded-[28px] p-4 sm:p-5"
    >
      <div className="grid grid-cols-1 items-center gap-3 md:grid-cols-[1fr_auto_1fr] md:gap-5">
        {/* "I speak" picker */}
        <div className="min-w-0 space-y-2 rounded-2xl border border-[#181613]/[0.07] bg-[#FAF8F4] p-3 sm:p-3.5">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor={sourceSelectId}
              className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wide"
              style={{ color: sourceTheme.ink }}
            >
              <SpeakingMouthSymbol className="h-4 w-4 shrink-0" />
              <span>{t("pairBar.iSpeak")}</span>
            </label>
          </div>

          <div className="relative overflow-hidden py-0.5">
            <AnimatePresence mode="popLayout" initial={false}>
              <m.div
                key={direction.source}
                data-testid="speaking-language"
                initial={
                  prefersReducedMotion
                    ? false
                    : { opacity: 0, x: 20, y: "45%" }
                }
                animate={{ opacity: 1, x: 0, y: 0 }}
                exit={
                  prefersReducedMotion
                    ? { opacity: 0, transition: { duration: 0 } }
                    : { opacity: 0, x: 20, y: "-40%" }
                }
                transition={slideTransition}
                className="min-w-0"
              >
                <span
                  lang={direction.source}
                  className="inline-flex max-w-full items-center gap-2 text-[19px] sm:text-[22px] font-semibold leading-[1.45] text-[#181613]"
                >
                  <LanguageFlagSymbol
                    lang={direction.source}
                    className="h-5 w-5 sm:h-6 sm:w-6 shrink-0"
                  />
                  <span className="truncate">{sourceMeta.nativeName}</span>
                </span>
              </m.div>
            </AnimatePresence>
          </div>

          <div className="relative">
            <select
              id={sourceSelectId}
              data-testid="source-lang-select"
              aria-label={t("pairBar.iSpeak")}
              disabled={disabled}
              value={direction.source}
              onChange={(e) => handleSourceChange(e.target.value as LangCode)}
              className="min-h-[48px] w-full appearance-none rounded-xl border border-[#181613]/14 bg-white py-2 pl-3.5 pr-10 text-sm sm:text-base font-semibold leading-[1.45] text-[#181613] transition-colors focus:border-[#0D5C4B] focus:outline-none disabled:opacity-55"
            >
              {ALL_LANGUAGES.map((code) => (
                <option key={code} value={code}>
                  {formatPickerOption(code, tLang(code))}
                </option>
              ))}
            </select>
            <ChevronDown
              className="pointer-events-none absolute top-1/2 right-3.5 h-4 w-4 -translate-y-1/2 text-[#524E46]"
              aria-hidden="true"
            />
          </div>
        </div>

        {/* Switch pill button with rotation animation */}
        <div className="flex justify-center">
          <m.button
            type="button"
            whileTap={prefersReducedMotion || disabled ? undefined : { scale: 0.97 }}
            disabled={disabled}
            onClick={handleSwap}
            data-testid="switch-languages-btn"
            aria-label={t("pairBar.switchAria", {
              source: tLang(direction.source),
              target: tLang(direction.target),
            })}
            className="inline-flex min-h-[48px] min-w-[48px] items-center justify-center gap-2 rounded-full border border-[#181613]/12 bg-white px-4 py-2 text-sm font-semibold text-[#181613] shrink-0 shadow-xs transition-colors hover:bg-[#F6F3EC] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D5C4B] disabled:opacity-50"
          >
            <m.span
              aria-hidden="true"
              data-testid="switch-icon"
              animate={{ rotate: swapCount * 180 }}
              transition={slideTransition}
              className="inline-flex items-center justify-center"
            >
              <ArrowLeftRight className="h-4 w-4 text-[#0D5C4B]" />
            </m.span>
            <span>{t("pairBar.switch")}</span>
          </m.button>
        </div>

        {/* "They hear" picker */}
        <div className="min-w-0 space-y-2 rounded-2xl border border-[#181613]/[0.07] bg-[#FAF8F4] p-3 sm:p-3.5">
          <div className="flex items-center justify-between gap-2 md:justify-end">
            <label
              htmlFor={targetSelectId}
              className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wide"
              style={{ color: targetTheme.ink }}
            >
              <span>{t("pairBar.theyHear")}</span>
              <ListeningEarSymbol className="h-4 w-4 shrink-0" />
            </label>
          </div>

          <div className="relative overflow-hidden py-0.5 md:text-right">
            <AnimatePresence mode="popLayout" initial={false}>
              <m.div
                key={direction.target}
                data-testid="hearing-language"
                initial={
                  prefersReducedMotion
                    ? false
                    : { opacity: 0, x: -20, y: "45%" }
                }
                animate={{ opacity: 1, x: 0, y: 0 }}
                exit={
                  prefersReducedMotion
                    ? { opacity: 0, transition: { duration: 0 } }
                    : { opacity: 0, x: -20, y: "-40%" }
                }
                transition={slideTransition}
                className="min-w-0"
              >
                <span
                  lang={direction.target}
                  className="inline-flex max-w-full items-center gap-2 text-[19px] sm:text-[22px] font-semibold leading-[1.45] md:justify-end"
                  style={{ color: targetTheme.ink }}
                >
                  <LanguageFlagSymbol
                    lang={direction.target}
                    className="h-5 w-5 sm:h-6 sm:w-6 shrink-0 md:order-2"
                  />
                  <span className="truncate">{targetMeta.nativeName}</span>
                </span>
              </m.div>
            </AnimatePresence>
          </div>

          <div className="relative">
            <select
              id={targetSelectId}
              data-testid="target-lang-select"
              aria-label={t("pairBar.theyHear")}
              disabled={disabled}
              value={direction.target}
              onChange={(e) => handleTargetChange(e.target.value as LangCode)}
              className="min-h-[48px] w-full appearance-none rounded-xl border border-[#181613]/14 bg-white py-2 pl-3.5 pr-10 text-sm sm:text-base font-semibold leading-[1.45] text-[#181613] transition-colors focus:border-[#0D5C4B] focus:outline-none disabled:opacity-55"
            >
              {ALL_LANGUAGES.map((code) => (
                <option key={code} value={code}>
                  {formatPickerOption(code, tLang(code))}
                </option>
              ))}
            </select>
            <ChevronDown
              className="pointer-events-none absolute top-1/2 right-3.5 h-4 w-4 -translate-y-1/2 text-[#524E46]"
              aria-hidden="true"
            />
          </div>
        </div>
      </div>
    </section>
  );
});
