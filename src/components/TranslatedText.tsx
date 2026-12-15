import { memo, useEffect, useMemo, useRef } from "react";
import { useReducedMotion } from "motion/react";
import type { LangCode } from "../utils/languagePairs";
import { splitWords } from "../utils/segmentWords";
import { computeWordFills } from "../utils/karaoke";
import { subscribePlayback } from "../utils/playbackProgress";

/** Above this many words the block fades in as a whole instead of word by word. */
export const MAX_STAGGERED_WORDS = 24;
const STAGGER_MS = 40;

/**
 * Renders translated text as one inline <span> per word so it can reveal word
 * by word (and, in Phase 7, fill in sync with the audio). The text content is
 * unchanged: copy/paste and screen readers still see one continuous sentence.
 * Spans stay `inline` so Khmer/Chinese shaping and line breaking are untouched.
 */
export const TranslatedText = memo(function TranslatedText({
  text,
  lang,
  reveal = false,
  segmentId,
  className = "",
}: {
  text: string;
  lang: LangCode;
  reveal?: boolean;
  /** When set, words fill in sync with that segment's audio (karaoke). */
  segmentId?: string;
  className?: string;
}) {
  const reduce = useReducedMotion();
  const ref = useRef<HTMLParagraphElement>(null);
  const pieces = useMemo(() => splitWords(text, lang), [text, lang]);
  const wordCount = useMemo(
    () => pieces.filter((p) => p.wordLike).length,
    [pieces]
  );
  const stagger = reveal && !reduce && wordCount > 0 && wordCount <= MAX_STAGGERED_WORDS;

  // Karaoke: one subscription, DOM writes through refs, no React renders.
  useEffect(() => {
    const el = ref.current;
    if (!segmentId || !el) return;
    const spans = Array.from(el.querySelectorAll<HTMLElement>("[data-w]"));
    if (spans.length === 0) return;
    const weights = spans.map((span) => span.textContent?.length ?? 1);
    const fills = new Array<number>(spans.length).fill(0);
    const written = new Array<number>(spans.length).fill(-1);

    const reset = () => {
      el.removeAttribute("data-karaoke");
      for (const span of spans) span.style.removeProperty("--fill");
      written.fill(-1);
    };

    const unsubscribe = subscribePlayback(segmentId, (progress, active) => {
      if (!active) {
        reset();
        return;
      }
      if (reduce) {
        // Reduced motion: highlight the whole block while it plays.
        el.dataset.karaoke = "block";
        return;
      }
      el.dataset.karaoke = "fill";
      computeWordFills(weights, progress, fills);
      for (let i = 0; i < spans.length; i++) {
        const q = Math.round(fills[i] * 20) / 20;
        if (q !== written[i]) {
          written[i] = q;
          spans[i].style.setProperty("--fill", String(q));
        }
      }
    });
    return () => {
      unsubscribe();
      reset();
    };
  }, [segmentId, pieces, reduce]);

  let wordIndex = 0;
  return (
    <p ref={ref} className={className} data-translated-text="true" lang={lang}>
      {pieces.map((piece, i) => {
        if (!piece.wordLike) return piece.text;
        const n = wordIndex++;
        return (
          <span
            key={i}
            data-w={n}
            className={stagger ? "word-reveal" : undefined}
            style={stagger ? { animationDelay: `${n * STAGGER_MS}ms` } : undefined}
          >
            {piece.text}
          </span>
        );
      })}
    </p>
  );
});
