import { Globe, Languages } from "lucide-react";
import { UI_LANGUAGES, type UiLang } from "../i18n";
import { LanguageFlagSymbol } from "./UniversalSymbols";

interface LanguageFirstVisitPickerProps {
  suggestedLang: UiLang;
  onSelect: (lang: UiLang) => void;
}

export function LanguageFirstVisitPicker({
  suggestedLang,
  onSelect,
}: LanguageFirstVisitPickerProps) {
  return (
    <div
      data-testid="first-visit-lang-picker"
      className="relative z-20 flex min-h-dvh items-center justify-center px-4 py-8"
    >
      <div className="surface-card w-full max-w-md rounded-[32px] border border-[#181613]/10 bg-white/95 p-6 shadow-md backdrop-blur-md sm:p-8">
        <div className="flex flex-col items-center text-center">
          <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[#0D5C4B] text-white shadow-xs">
            <Languages className="h-7 w-7" aria-hidden="true" />
          </span>
          <h1 className="mt-4 font-display text-2xl font-bold tracking-tight text-[#181613]">
            MMQTranslator
          </h1>
          <div className="mt-2 inline-flex items-center gap-1.5 text-sm font-medium text-[#524E46]">
            <Globe className="h-4 w-4 text-[#0D5C4B]" aria-hidden="true" />
            <span lang="km">ភាសា</span>
            <span aria-hidden="true">·</span>
            <span lang="vi">Ngôn ngữ</span>
            <span aria-hidden="true">·</span>
            <span lang="zh">语言</span>
            <span aria-hidden="true">·</span>
            <span lang="en">Language</span>
          </div>
        </div>

        <div
          role="group"
          aria-label="Choose app language"
          className="mt-6 grid grid-cols-1 gap-3"
        >
          {UI_LANGUAGES.map((item) => {
            const isSuggested = item.code === suggestedLang;
            return (
              <button
                key={item.code}
                type="button"
                lang={item.code}
                data-testid={`pick-ui-lang-${item.code}`}
                onClick={() => onSelect(item.code)}
                className={`flex min-h-[68px] w-full items-center justify-between gap-3 rounded-2xl border px-5 py-4 text-left transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D5C4B] ${
                  isSuggested
                    ? "border-[#0D5C4B] bg-[#E8F3EF]/85 text-[#181613] ring-1 ring-[#0D5C4B]"
                    : "border-[#181613]/14 bg-[#FAF8F4] text-[#181613] hover:border-[#0D5C4B]/50 hover:bg-white"
                }`}
              >
                <span className="flex items-center gap-3.5 min-w-0">
                  <LanguageFlagSymbol
                    lang={item.code}
                    className="h-7 w-7 shrink-0"
                  />
                  <span className="text-xl font-bold leading-[1.45]">
                    {item.nativeLabel}
                  </span>
                </span>
                <span
                  aria-hidden="true"
                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-bold ${
                    isSuggested
                      ? "bg-[#0D5C4B] text-white"
                      : "bg-white text-[#524E46] border border-[#181613]/10"
                  }`}
                >
                  →
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
