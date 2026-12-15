import { ArrowLeftRight } from "lucide-react";
import { motion } from "motion/react";
import {
  LANGUAGE_PAIRS,
  LANGUAGES,
  type PairId,
  type TranslationDirection,
} from "../utils/languagePairs";

interface LanguagePairBarProps {
  direction: TranslationDirection;
  onSelectPair: (pairId: PairId) => void;
  onSwap: () => void;
  disabled?: boolean;
}

export function LanguagePairBar({
  direction,
  onSelectPair,
  onSwap,
  disabled = false,
}: LanguagePairBarProps) {
  const sourceMeta = LANGUAGES[direction.source];
  const targetMeta = LANGUAGES[direction.target];

  return (
    <section
      aria-label="Choose languages"
      className="surface-card rounded-3xl p-4 sm:p-5"
    >
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        {/* Clear 4-pair tactile buttons */}
        <div
          role="group"
          aria-label="Translation language pairs"
          className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center"
        >
          {LANGUAGE_PAIRS.map((pair) => {
            const isActive = direction.pairId === pair.id;
            return (
              <button
                key={pair.id}
                type="button"
                disabled={disabled}
                aria-pressed={isActive}
                onClick={() => onSelectPair(pair.id)}
                className={`relative min-h-[46px] rounded-2xl px-4 py-2.5 text-sm font-semibold whitespace-nowrap transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D5C4B] disabled:opacity-50 ${
                  isActive
                    ? "bg-[#0D5C4B] text-white shadow-sm"
                    : "bg-[#F6F3EC] text-[#3A3731] hover:bg-[#EDE8DD]"
                }`}
              >
                {pair.label}
              </button>
            );
          })}
        </div>

        {/* Prominent From -> Swap -> To indicator */}
        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2.5 rounded-2xl bg-[#FAF8F4] px-4 py-2.5 border border-[#181613]/[0.06] sm:flex sm:items-center sm:gap-4">
          <div className="min-w-0">
            <span className="block text-[11px] font-semibold uppercase tracking-wider text-[#787268]">
              Speaking / Input
            </span>
            <span className="block truncate text-sm sm:text-base font-semibold text-[#181613]">
              {sourceMeta.name}{" "}
              <span className="font-normal text-[#524E46]">
                ({sourceMeta.nativeName})
              </span>
            </span>
          </div>

          <motion.button
            type="button"
            whileTap={{ scale: 0.94 }}
            disabled={disabled}
            onClick={onSwap}
            aria-label={`Swap languages between ${sourceMeta.name} and ${targetMeta.name}`}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-full border border-[#181613]/12 bg-white px-3.5 sm:px-4 py-2 text-sm font-semibold text-[#181613] shadow-xs whitespace-nowrap shrink-0 transition-colors hover:bg-[#F6F3EC] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D5C4B] disabled:opacity-50"
          >
            <ArrowLeftRight className="h-4 w-4 text-[#0D5C4B]" aria-hidden="true" />
            <span>Switch</span>
          </motion.button>

          <div className="min-w-0 text-right sm:text-left">
            <span className="block text-[11px] font-semibold uppercase tracking-wider text-[#0D5C4B]">
              Translating To
            </span>
            <span className="block truncate text-sm sm:text-base font-semibold text-[#0D5C4B]">
              {targetMeta.name}{" "}
              <span className="font-normal text-[#3A6B5F]">
                ({targetMeta.nativeName})
              </span>
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
