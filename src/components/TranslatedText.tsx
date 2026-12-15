import { useMemo } from "react";
import { useReducedMotion } from "motion/react";
import type { LangCode } from "../utils/languagePairs";
import { splitWords } from "../utils/segmentWords";

/** Above this many words the block fades in as a whole instead of word by word. */
export const MAX_STAGGERED_WORDS = 24;
const STAGGER_MS = 40;

/**
 * Renders translated text as one inline <span> per word so it can reveal word
 * by word (and, in Phase 7, fill in sync with the audio). The text content is
 * unchanged: copy/paste and screen readers still see one continuous sentence.
 * Spans stay `inline` so Khmer/Chinese shaping and line breaking are untouched.
 */
export function TranslatedText({
  text,
  lang,
  reveal = false,
  className = "",
}: {
  text: string;
  lang: LangCode;
  reveal?: boolean;
  className?: string;
}) {
  const reduce = useReducedMotion();
  const pieces = useMemo(() => splitWords(text, lang), [text, lang]);
  const wordCount = useMemo(
    () => pieces.filter((p) => p.wordLike).length,
    [pieces]
  );
  const stagger = reveal && !reduce && wordCount > 0 && wordCount <= MAX_STAGGERED_WORDS;

  let wordIndex = 0;
  return (
    <p className={className} data-translated-text="true" lang={lang}>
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
}
