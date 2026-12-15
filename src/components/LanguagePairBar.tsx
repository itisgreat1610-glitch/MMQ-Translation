import { ArrowLeftRight } from "lucide-react";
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
    <div className="flex flex-col gap-3 border-b border-slate-200 bg-white px-5 py-4 lg:flex-row lg:items-center lg:justify-between">
      <div
        role="group"
        aria-label="Translation language pairs"
        className="flex flex-wrap items-center gap-1.5 rounded-lg bg-slate-100 p-1"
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
              className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E] disabled:opacity-50 ${
                isActive
                  ? "bg-white text-slate-900 shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              {pair.label}
            </button>
          );
        })}
      </div>

      <div className="flex items-center justify-between gap-3 sm:justify-end">
        <div className="flex items-center gap-2 text-sm">
          <span className="font-semibold text-slate-900">
            {sourceMeta.name}
          </span>
          <span className="text-xs text-slate-500">
            ({sourceMeta.nativeName})
          </span>
          <span className="text-slate-400" aria-hidden="true">
            →
          </span>
          <span className="font-semibold text-[#0F766E]">
            {targetMeta.name}
          </span>
          <span className="text-xs text-slate-500">
            ({targetMeta.nativeName})
          </span>
        </div>

        <button
          type="button"
          disabled={disabled}
          onClick={onSwap}
          aria-label={`Swap direction from ${sourceMeta.name} to ${targetMeta.name}`}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 whitespace-nowrap shrink-0 transition-colors hover:bg-slate-50 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E] disabled:opacity-50"
        >
          <ArrowLeftRight className="h-3.5 w-3.5" aria-hidden="true" />
          Swap
        </button>
      </div>
    </div>
  );
}
