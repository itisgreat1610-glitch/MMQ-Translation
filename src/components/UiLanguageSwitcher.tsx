import { useEffect, useRef, useState } from "react";
import { Check, Globe } from "lucide-react";
import { UI_LANGUAGES } from "../i18n";
import { useI18n } from "../i18n/context";
import { LanguageFlagSymbol } from "./UniversalSymbols";

interface UiLanguageSwitcherProps {
  align?: "left" | "right";
}

export function UiLanguageSwitcher({
  align = "right",
}: UiLanguageSwitcherProps) {
  const { uiLang, setUiLang, t } = useI18n();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const currentMeta =
    UI_LANGUAGES.find((item) => item.code === uiLang) ?? UI_LANGUAGES[3];

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        type="button"
        data-testid="ui-lang-globe-btn"
        aria-label={t("app.uiLang.buttonAria")}
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen((prev) => !prev)}
        className="flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-full border border-[#181613]/12 bg-white/90 px-3 py-1.5 text-xs font-semibold text-[#181613] shadow-xs transition-colors hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D5C4B]"
      >
        <Globe className="h-4 w-4 shrink-0 text-[#0D5C4B]" aria-hidden="true" />
        <span lang={uiLang} className="leading-[1.4]">
          {currentMeta.shortCode}
        </span>
      </button>

      {open && (
        <div
          role="menu"
          data-testid="ui-lang-menu"
          aria-label={t("app.uiLang.menuTitle")}
          className={`absolute top-full z-50 mt-2 w-60 max-w-[calc(100vw-2rem)] rounded-2xl border border-[#181613]/12 bg-white p-2 shadow-lg ${
            align === "right" ? "right-0" : "left-0"
          }`}
        >
          <div className="px-3 py-2">
            <p className="text-xs font-bold uppercase tracking-wider text-[#0D5C4B]">
              {t("app.uiLang.menuTitle")}
            </p>
            <p className="mt-0.5 text-xs leading-relaxed text-[#635D54]">
              {t("app.uiLang.menuHint")}
            </p>
          </div>
          <div className="mt-1 space-y-1">
            {UI_LANGUAGES.map((item) => {
              const isSelected = item.code === uiLang;
              return (
                <button
                  key={item.code}
                  type="button"
                  role="menuitemradio"
                  aria-checked={isSelected}
                  lang={item.code}
                  data-testid={`ui-lang-option-${item.code}`}
                  onClick={() => {
                    setUiLang(item.code);
                    setOpen(false);
                  }}
                  className={`flex min-h-[46px] w-full items-center justify-between gap-2.5 rounded-xl px-3 py-2 text-left text-base font-semibold leading-[1.45] transition-colors ${
                    isSelected
                      ? "bg-[#E8F3EF] text-[#0D5C4B]"
                      : "text-[#181613] hover:bg-[#FAF8F4]"
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <LanguageFlagSymbol
                      lang={item.code}
                      className="h-5 w-5 shrink-0"
                    />
                    <span className="truncate">{item.nativeLabel}</span>
                  </span>
                  {isSelected && (
                    <Check
                      className="h-4 w-4 shrink-0 text-[#0D5C4B]"
                      aria-hidden="true"
                    />
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
