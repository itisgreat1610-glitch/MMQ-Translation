import { memo, useEffect, useRef } from "react";
import { useReducedMotion } from "motion/react";
import { type LangCode } from "../utils/languagePairs";
import { LANGUAGE_THEME } from "../utils/languageTheme";
import { useI18n } from "../i18n/context";

const GLYPH_COUNT = 28;
const TICK_MS = 60;

/** Real characters of each script, so the "decoding" line looks like the languages involved. */
const GLYPH_POOLS: Record<LangCode, string> = {
  km: "កខគឃងចឆជឈញដឋឌឍណតថទធនបផពភមយរលវសហឡអ",
  vi: "aăâeêioôơuưyáàảãạấầẩắằẵếềểốồổớờởứừửđ",
  zh: "的一是不了人我在有他这中大来上国个到说们为子和你地出道也时年得就那要下以生会自着去之过家学对可",
  en: "abcdefghijklmnopqrstuvwxyz",
};

/**
 * "Translating" indicator: a line of glyphs from the source and target scripts
 * that keeps re-shuffling. Frames are written through a ref (`textContent`),
 * never React state. Under reduced motion it is plain static text.
 */
export const GlyphDecode = memo(function GlyphDecode({
  source,
  target,
}: {
  source: LangCode;
  target: LangCode;
}) {
  const reduce = useReducedMotion();
  const { t, tLang } = useI18n();
  const lineRef = useRef<HTMLSpanElement>(null);
  const sourceName = tLang(source);
  const targetName = tLang(target);
  const label = t("live.captions.translatingSr", {
    source: sourceName,
    target: targetName,
  });

  useEffect(() => {
    const el = lineRef.current;
    if (!el || reduce) return;
    // Spread so astral code points would stay intact; Khmer clusters are drawn
    // glyph by glyph on purpose (each glyph is a base consonant, no marks).
    const pool = Array.from(GLYPH_POOLS[source] + GLYPH_POOLS[target]);
    const draw = () => {
      let line = "";
      for (let i = 0; i < GLYPH_COUNT; i++) {
        line += pool[Math.floor(Math.random() * pool.length)];
      }
      el.textContent = line;
    };
    draw();
    const timer = window.setInterval(draw, TICK_MS);
    return () => window.clearInterval(timer);
  }, [source, target, reduce]);

  return (
    <div
      className="flex flex-col gap-2 px-6 py-7 sm:px-10"
      data-testid="glyph-decode"
    >
      <span className="sr-only" role="status">
        {label}
      </span>
      {reduce ? (
        <span aria-hidden="true" className="text-lg font-medium text-[#181613]/65">
          {t("live.captions.translating")}
        </span>
      ) : (
        <span
          ref={lineRef}
          aria-hidden="true"
          className="block overflow-hidden whitespace-nowrap text-2xl font-medium leading-[1.8]"
          style={{
            color: LANGUAGE_THEME[target].ink,
            opacity: 0.6,
            maskImage: "linear-gradient(90deg, #000 78%, transparent)",
            WebkitMaskImage: "linear-gradient(90deg, #000 78%, transparent)",
          }}
        />
      )}
      <span
        aria-hidden="true"
        className="text-xs font-semibold text-[#181613]/60"
      >
        {t("live.captions.translatingPair", {
          source: sourceName,
          target: targetName,
        })}
      </span>
    </div>
  );
});
