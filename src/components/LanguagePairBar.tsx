import { memo, useState } from "react";
import { ArrowLeftRight } from "lucide-react";
import { AnimatePresence, useReducedMotion } from "motion/react";
import * as m from "motion/react-m";
import {
  LANGUAGE_PAIRS,
  LANGUAGES,
  type PairId,
  type TranslationDirection,
} from "../utils/languagePairs";
import { LANGUAGE_THEME } from "../utils/languageTheme";
import {
  LanguageFlagSymbol,
  ListeningEarSymbol,
  SpeakingMouthSymbol,
} from "./UniversalSymbols";

interface LanguagePairBarProps {
  direction: TranslationDirection;
  onSelectPair: (pairId: PairId) => void;
  onSwap: () => void;
  disabled?: boolean;
}

const EASE_OUT_QUINT = [0.22, 1, 0.36, 1] as const;

export const LanguagePairBar = memo(function LanguagePairBar({
  direction,
  onSelectPair,
  onSwap,
  disabled = false,
}: LanguagePairBarProps) {
  const [swapCount, setSwapCount] = useState(0);
  const prefersReducedMotion = useReducedMotion();

  const sourceMeta = LANGUAGES[direction.source];
  const targetMeta = LANGUAGES[direction.target];
  const sourceTheme = LANGUAGE_THEME[direction.source];
  const targetTheme = LANGUAGE_THEME[direction.target];

  const handleSwap = () => {
    setSwapCount((c) => c + 1);
    onSwap();
  };

  const slideTransition = prefersReducedMotion
    ? { duration: 0 }
    : { duration: 0.45, ease: EASE_OUT_QUINT };

  return (
    <section
      aria-label="Choose languages"
      className="surface-card rounded-[28px] p-4 sm:p-5"
    >
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between lg:gap-6">
        {/* 4 Language Pair Pills with dual field-colour dots */}
        <div
          role="group"
          aria-label="Translation language pairs"
          className="grid grid-cols-1 min-[360px]:grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center"
        >
          {LANGUAGE_PAIRS.map((pair) => {
            const isActive = direction.pairId === pair.id;

            return (
              <m.button
                key={pair.id}
                type="button"
                disabled={disabled}
                aria-pressed={isActive}
                whileTap={prefersReducedMotion || disabled ? undefined : { scale: 0.97 }}
                onClick={() => onSelectPair(pair.id)}
                className={`inline-flex min-h-[46px] items-center justify-center gap-2 rounded-full px-3 sm:px-4 py-2 text-[12px] sm:text-sm font-semibold whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D5C4B] disabled:opacity-50 ${
                  isActive
                    ? "bg-[#0D5C4B] text-white shadow-xs"
                    : "bg-[#F6F3EC] text-[#181613]/85 hover:bg-[#EDE8DD] hover:text-[#181613]"
                }`}
              >
                <span
                  aria-hidden="true"
                  className="inline-flex shrink-0 items-center -space-x-1"
                >
                  <LanguageFlagSymbol
                    lang={pair.langA}
                    className={`h-4 w-4 sm:h-[18px] sm:w-[18px] ${
                      isActive ? "ring-white/70" : "ring-black/15"
                    }`}
                  />
                  <LanguageFlagSymbol
                    lang={pair.langB}
                    className={`h-4 w-4 sm:h-[18px] sm:w-[18px] ${
                      isActive ? "ring-white/70" : "ring-black/15"
                    }`}
                  />
                </span>
                <span>{pair.label}</span>
              </m.button>
            );
          })}
        </div>

        {/* Borderless Speaking / Switch / Hearing direction balance */}
        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 sm:gap-4 lg:min-w-[360px]">
          {/* Speaking side */}
          <div className="min-w-0">
            <span
              className="inline-flex items-center gap-1.5 font-mono text-[11px] font-medium uppercase tracking-[0.15em]"
              style={{ color: sourceTheme.ink }}
            >
              <SpeakingMouthSymbol className="h-4 w-4" />
              <span>Speaking</span>
            </span>
            <div className="relative overflow-hidden py-1 -my-1">
              <AnimatePresence mode="popLayout" initial={false}>
                <m.div
                  key={direction.source}
                  data-testid="speaking-language"
                  initial={
                    prefersReducedMotion
                      ? false
                      : { opacity: 0, x: 24, y: "55%" }
                  }
                  animate={{ opacity: 1, x: 0, y: 0 }}
                  exit={
                    prefersReducedMotion
                      ? { opacity: 0, transition: { duration: 0 } }
                      : { opacity: 0, x: 24, y: "-45%" }
                  }
                  transition={slideTransition}
                  className="min-w-0"
                >
                  <span className="inline-flex items-center gap-2 text-[17px] min-[360px]:text-[20px] sm:text-[22px] font-semibold leading-[1.45] text-[#181613] whitespace-nowrap">
                    <LanguageFlagSymbol
                      lang={direction.source}
                      className="h-5 w-5 sm:h-6 sm:w-6"
                    />
                    <span>{sourceMeta.nativeName}</span>
                  </span>
                  <span className="block font-mono text-[10px] min-[360px]:text-[11px] uppercase tracking-[0.08em] min-[360px]:tracking-[0.15em] text-[#181613]/65">
                    {sourceMeta.name}
                  </span>
                </m.div>
              </AnimatePresence>
            </div>
          </div>

          {/* Switch pill button */}
          <m.button
            type="button"
            whileTap={prefersReducedMotion || disabled ? undefined : { scale: 0.97 }}
            disabled={disabled}
            onClick={handleSwap}
            aria-label={`Switch languages between ${sourceMeta.name} and ${targetMeta.name}`}
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-full border border-[#181613]/12 bg-white px-2.5 min-[360px]:px-3.5 sm:px-4 py-2 text-sm font-semibold text-[#181613] whitespace-nowrap shrink-0 transition-colors hover:bg-[#F6F3EC] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D5C4B] disabled:opacity-50"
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
            <span className="hidden min-[360px]:inline">Switch</span>
          </m.button>

          {/* Hearing side */}
          <div className="min-w-0 text-right">
            <span
              className="inline-flex items-center justify-end gap-1.5 font-mono text-[11px] font-medium uppercase tracking-[0.15em]"
              style={{ color: targetTheme.ink }}
            >
              <span>Hearing</span>
              <ListeningEarSymbol className="h-4 w-4" />
            </span>
            <div className="relative overflow-hidden py-1 -my-1">
              <AnimatePresence mode="popLayout" initial={false}>
                <m.div
                  key={direction.target}
                  data-testid="hearing-language"
                  initial={
                    prefersReducedMotion
                      ? false
                      : { opacity: 0, x: -24, y: "55%" }
                  }
                  animate={{ opacity: 1, x: 0, y: 0 }}
                  exit={
                    prefersReducedMotion
                      ? { opacity: 0, transition: { duration: 0 } }
                      : { opacity: 0, x: -24, y: "-45%" }
                  }
                  transition={slideTransition}
                  className="min-w-0"
                >
                  <span
                    className="inline-flex items-center justify-end gap-2 text-[17px] min-[360px]:text-[20px] sm:text-[22px] font-semibold leading-[1.45] whitespace-nowrap"
                    style={{ color: targetTheme.ink }}
                  >
                    <span>{targetMeta.nativeName}</span>
                    <LanguageFlagSymbol
                      lang={direction.target}
                      className="h-5 w-5 sm:h-6 sm:w-6"
                    />
                  </span>
                  <span className="block font-mono text-[10px] min-[360px]:text-[11px] uppercase tracking-[0.08em] min-[360px]:tracking-[0.15em] text-[#181613]/65">
                    {targetMeta.name}
                  </span>
                </m.div>
              </AnimatePresence>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
});
