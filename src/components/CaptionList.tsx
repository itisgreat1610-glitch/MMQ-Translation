import { memo, useRef } from "react";
import { ArrowDown, Play } from "lucide-react";
import { useReducedMotion } from "motion/react";
import * as m from "motion/react-m";
import {
  LANGUAGES,
  type TranslationDirection,
} from "../utils/languagePairs";
import { LANGUAGE_THEME } from "../utils/languageTheme";
import { EXAMPLE_PHRASES } from "../utils/examplePhrases";
import { formatClock, type TranscriptSegment } from "../utils/transcriptExport";
import { useAutoScroll } from "../utils/autoScroll";
import { GlyphDecode } from "./GlyphDecode";
import { TranslatedText } from "./TranslatedText";

const EASE_OUT_QUINT = [0.22, 1, 0.36, 1] as const;

/** Soft panel tinted by the hearing language; swaps with the pair. */
const PANEL_TINT = "color-mix(in oklch, var(--lang-b) 7%, #FAF8F4)";

interface CaptionListProps {
  segments: TranscriptSegment[];
  liveInputDraft: string;
  liveOutputDraft: string;
  isTranslating: boolean;
  isRunning: boolean;
  isMicPaused: boolean;
  direction: TranslationDirection;
  replayingId: string | null;
  onReplay: (segment: TranscriptSegment) => void;
  onOpenDirectText: () => void;
}

function MicroLabel({
  children,
  ink,
}: {
  children: React.ReactNode;
  ink: string;
}) {
  return (
    <span
      className="font-mono text-[11px] font-medium uppercase tracking-[0.15em]"
      style={{ color: ink }}
    >
      {children}
    </span>
  );
}

const SegmentBlock = memo(function SegmentBlock({
  segment,
  isNew,
  isPlaying,
  onReplay,
}: {
  segment: TranscriptSegment;
  isNew: boolean;
  isPlaying: boolean;
  onReplay: (segment: TranscriptSegment) => void;
}) {
  const reduce = useReducedMotion();
  const animate = isNew && !reduce;
  return (
    <m.article
      initial={animate ? { opacity: 0, y: 12 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.7, ease: EASE_OUT_QUINT }}
      className="px-6 py-7 sm:px-10"
      data-testid="caption-segment"
      data-segment-id={segment.id}
    >
      <div className="flex items-center gap-2">
        <MicroLabel ink={LANGUAGE_THEME[segment.sourceLang].ink}>
          {formatClock(segment.offsetSeconds)} · {LANGUAGES[segment.sourceLang].name}
        </MicroLabel>
      </div>
      <p
        className="mt-1.5 break-words text-lg leading-[1.55] text-[#181613]/65"
        lang={segment.sourceLang}
      >
        {segment.sourceText}
      </p>

      <div
        className="mt-4 rounded-[20px] p-5"
        style={{ backgroundColor: PANEL_TINT }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <MicroLabel ink={LANGUAGE_THEME[segment.targetLang].ink}>
            {LANGUAGES[segment.targetLang].name}
          </MicroLabel>
          <button
            type="button"
            disabled={isPlaying}
            onClick={() => onReplay(segment)}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-full border border-[#0D5C4B]/20 bg-white px-4 py-1.5 text-sm font-semibold text-[#0D5C4B] whitespace-nowrap shrink-0 transition-colors hover:bg-[#E8F3EF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D5C4B] disabled:opacity-60"
          >
            {isPlaying ? (
              <>
                <span
                  aria-hidden="true"
                  className="inline-block h-2 w-2 rounded-full bg-[#0D5C4B]"
                />
                <span>Playing</span>
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                <span>Hear Again</span>
              </>
            )}
          </button>
        </div>
        <TranslatedText
          text={segment.translatedText}
          lang={segment.targetLang}
          reveal={isNew}
          segmentId={segment.id}
          className="mt-2 break-words text-2xl font-semibold leading-[1.5] text-[#181613] sm:text-[28px]"
        />
        {segment.phoneticGuide && (
          <p className="mt-3 break-words font-mono text-sm text-[#181613]/70">
            {segment.phoneticGuide}
          </p>
        )}
      </div>
    </m.article>
  );
});

function DraftBlock({
  direction,
  input,
  output,
}: {
  direction: TranslationDirection;
  input: string;
  output: string;
}) {
  const sourceTheme = LANGUAGE_THEME[direction.source];
  const targetTheme = LANGUAGE_THEME[direction.target];
  return (
    <article className="px-6 py-7 sm:px-10" data-testid="caption-draft">
      <MicroLabel ink={sourceTheme.ink}>
        Listening… · {LANGUAGES[direction.source].name}
      </MicroLabel>
      <p
        className="mt-1.5 break-words text-lg leading-[1.55] text-[#181613]/65"
        lang={direction.source}
      >
        {input || "…"}
      </p>
      <div
        className="mt-4 rounded-[20px] p-5"
        style={{ backgroundColor: PANEL_TINT }}
      >
        <MicroLabel ink={targetTheme.ink}>
          {LANGUAGES[direction.target].name}
        </MicroLabel>
        <p
          className="mt-2 break-words text-2xl font-semibold leading-[1.5] text-[#181613] sm:text-[28px]"
          lang={direction.target}
        >
          {output || "…"}
        </p>
      </div>
    </article>
  );
}

function EmptyState({
  isRunning,
  isMicPaused,
  direction,
  onOpenDirectText,
}: {
  isRunning: boolean;
  isMicPaused: boolean;
  direction: TranslationDirection;
  onOpenDirectText: () => void;
}) {
  const sourceMeta = LANGUAGES[direction.source];
  const targetMeta = LANGUAGES[direction.target];

  if (isRunning) {
    return (
      <div className="mx-auto max-w-xl px-6 py-14 text-center sm:px-10">
        <p className="font-editorial text-2xl text-[#181613] sm:text-3xl">
          {isMicPaused
            ? "Microphone is paused — tap Resume Mic to continue"
            : `Listening in ${sourceMeta.name}...`}
        </p>
        <p className="mt-2.5 text-base leading-relaxed text-[#181613]/65">
          Speak clearly and pause for one second when you finish a sentence. Your{" "}
          {targetMeta.name} translation will appear here in large print.
        </p>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-2xl px-6 py-12 sm:px-10 sm:py-14">
      {/* Ghost conversation: a quiet, accessible example of what will appear here. */}
      <div aria-hidden="true" className="select-none opacity-65">
        <MicroLabel ink="#181613">Example</MicroLabel>
        <p
          className="mt-2 text-lg leading-[1.55] text-[#181613]"
          lang={direction.source}
        >
          {EXAMPLE_PHRASES[direction.source]}
        </p>
        <div
          className="mt-3 rounded-[20px] p-5"
          style={{ backgroundColor: PANEL_TINT }}
        >
          <p
            className="text-2xl font-semibold leading-[1.5] text-[#181613]"
            lang={direction.target}
          >
            {EXAMPLE_PHRASES[direction.target]}
          </p>
        </div>
      </div>

      <p className="mt-9 text-center text-base text-[#181613]/65">
        Pick languages · Tap Start Speaking · Read and hear aloud
      </p>
      <div className="mt-5 text-center">
        <button
          type="button"
          onClick={onOpenDirectText}
          className="inline-flex min-h-[46px] items-center justify-center rounded-full border border-[#181613]/12 bg-white px-5 py-2.5 text-sm font-semibold text-[#181613] transition-colors hover:bg-[#F6F3EC] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D5C4B]"
        >
          Or type text instead
        </button>
      </div>
    </div>
  );
}

export function CaptionList({
  segments,
  liveInputDraft,
  liveOutputDraft,
  isTranslating,
  isRunning,
  isMicPaused,
  direction,
  replayingId,
  onReplay,
  onOpenDirectText,
}: CaptionListProps) {
  // Segments present on first render do not replay their entrance animation.
  const initialIds = useRef<Set<string>>(new Set(segments.map((s) => s.id)));
  const hasDraft = Boolean(liveInputDraft || liveOutputDraft);
  const lastSegment = segments[segments.length - 1];
  const contentKey = `${segments.length}|${lastSegment?.id ?? ""}|${liveInputDraft.length}|${liveOutputDraft.length}|${isTranslating ? 1 : 0}`;
  const {
    containerRef,
    contentRef,
    isPinned,
    hasUnseenUpdate,
    handleScroll,
    scrollToBottom,
  } = useAutoScroll({
    contentKey,
    itemCount: segments.length + (hasDraft ? 1 : 0) + (isTranslating ? 1 : 0),
  });

  if (segments.length === 0 && !hasDraft && !isTranslating) {
    return (
      <div className="min-h-[300px]">
        <EmptyState
          isRunning={isRunning}
          isMicPaused={isMicPaused}
          direction={direction}
          onOpenDirectText={onOpenDirectText}
        />
      </div>
    );
  }

  return (
    <div className="relative">
      <div
        ref={containerRef}
        onScroll={handleScroll}
        className="max-h-[62dvh] min-h-[300px] overflow-y-auto overscroll-y-contain"
      >
        <div ref={contentRef} className="divide-y divide-[#181613]/[0.06]">
          {segments.map((segment) => (
            <SegmentBlock
              key={segment.id}
              segment={segment}
              isNew={!initialIds.current.has(segment.id)}
              isPlaying={replayingId === segment.id}
              onReplay={onReplay}
            />
          ))}

          {isTranslating && (
            <GlyphDecode source={direction.source} target={direction.target} />
          )}

          {hasDraft && (
            <DraftBlock
              direction={direction}
              input={liveInputDraft}
              output={liveOutputDraft}
            />
          )}
        </div>
      </div>

      {!isPinned && (
        <div className="pointer-events-none absolute inset-x-0 bottom-4 z-10 flex justify-center px-4">
          <button
            type="button"
            onClick={scrollToBottom}
            className="pointer-events-auto inline-flex min-h-[44px] items-center gap-2 rounded-full bg-[#0D5C4B] px-4 py-2 text-sm font-semibold text-white shadow-md transition-colors hover:bg-[#094538] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D5C4B]"
          >
            <ArrowDown className="h-4 w-4" aria-hidden="true" />
            <span>{hasUnseenUpdate ? "New Translation · Jump to Live" : "Jump to Live"}</span>
          </button>
        </div>
      )}
    </div>
  );
}
