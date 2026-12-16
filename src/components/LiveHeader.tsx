import { memo, useEffect, useRef } from "react";
import { Mic, MicOff } from "lucide-react";
import { AnimatePresence, useReducedMotion } from "motion/react";
import * as m from "motion/react-m";
import { type LangCode, type TranslationDirection } from "../utils/languagePairs";
import { LANGUAGE_THEME } from "../utils/languageTheme";
import { registerEnergyTarget } from "../utils/voiceEnergy";
import { translateLanguageName, translateMessage, type UiLang } from "../i18n";

const EASE_OUT_QUINT = [0.22, 1, 0.36, 1] as const;

/** Greeting shown as the huge ghost word, taken from the *hearing* (target) language. */
export const GHOST_GREETINGS: Record<LangCode, string> = {
  km: "សួស្តី",
  vi: "Xin chào",
  zh: "你好",
  en: "Hello",
};

export type HeadlineState =
  | "idle"
  | "connecting"
  | "reconnecting"
  | "paused"
  | "listening"
  | "translating"
  | "speaking";

/** Pure: picks the headline state from the flags the view already has. */
export function resolveHeadlineState(flags: {
  status: "idle" | "connecting" | "live" | "reconnecting" | "error";
  isMicPaused: boolean;
  isTranslating: boolean;
  isSpeakingBack: boolean;
}): HeadlineState {
  if (flags.status === "connecting") return "connecting";
  if (flags.status === "reconnecting") return "reconnecting";
  if (flags.status !== "live") return "idle";
  if (flags.isSpeakingBack) return "speaking";
  if (flags.isTranslating) return "translating";
  if (flags.isMicPaused) return "paused";
  return "listening";
}

export function headlineText(
  state: HeadlineState,
  direction: TranslationDirection,
  uiLang: UiLang = "en"
): string {
  const source = translateLanguageName(uiLang, direction.source);
  const target = translateLanguageName(uiLang, direction.target);
  switch (state) {
    case "connecting":
      return translateMessage(uiLang, "live.headline.connecting");
    case "reconnecting":
      return translateMessage(uiLang, "live.headline.reconnecting");
    case "paused":
      return translateMessage(uiLang, "live.headline.paused");
    case "listening":
      return translateMessage(uiLang, "live.headline.listening", { lang: source });
    case "translating":
      return translateMessage(uiLang, "live.headline.translating", { lang: target });
    case "speaking":
      return translateMessage(uiLang, "live.headline.speaking", { lang: target });
    default:
      return translateMessage(uiLang, "live.headline.idle");
  }
}

/**
 * Serif headline whose text rises through a mask when the state changes.
 * The visible, animated copy is aria-hidden; one polite live region announces
 * the change once (no duplicate announcement while the old line exits).
 */
export const StateHeadline = memo(function StateHeadline({
  text,
}: {
  text: string;
}) {
  const reduce = useReducedMotion();
  return (
    <h1 className="font-editorial text-3xl text-[#181613] sm:text-4xl">
      <span className="sr-only" aria-live="polite">
        {text}
      </span>
      <span
        aria-hidden="true"
        className="relative block overflow-hidden py-[0.14em] -my-[0.14em]"
      >
        <AnimatePresence mode="popLayout" initial={false}>
          <m.span
            key={text}
            className="block"
            initial={reduce ? false : { y: "110%" }}
            animate={{ y: 0 }}
            exit={reduce ? { opacity: 0, transition: { duration: 0 } } : { y: "-110%" }}
            transition={reduce ? { duration: 0 } : { duration: 0.5, ease: EASE_OUT_QUINT }}
          >
            {text}
          </m.span>
        </AnimatePresence>
      </span>
    </h1>
  );
});

/**
 * Huge faint decorative greeting watermark in the hearing language, clipped by
 * the card. Rendered as a presentation SVG graphic so the decorative 9%-opacity
 * wash never triggers body-text contrast alerts or hijacks LCP.
 * Opacity-only cross-fade on direction change; never animates continuously.
 */
export const GhostGreeting = memo(function GhostGreeting({
  target,
}: {
  target: LangCode;
}) {
  const reduce = useReducedMotion();
  const isKhmer = target === "km";
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 -z-10 overflow-hidden rounded-[inherit]"
    >
      <AnimatePresence initial={false}>
        <m.svg
          key={target}
          role="presentation"
          focusable="false"
          aria-hidden="true"
          viewBox="0 0 640 220"
          preserveAspectRatio="xMaxYMax meet"
          className="ghost-greeting"
          lang={target}
          style={{ color: LANGUAGE_THEME[target].field }}
          initial={{ opacity: 0 }}
          animate={{ opacity: 0.09 }}
          exit={{ opacity: 0 }}
          transition={{ duration: reduce ? 0 : 0.7, ease: EASE_OUT_QUINT }}
        >
          <text
            x="624"
            y={isKhmer ? "150" : "178"}
            textAnchor="end"
            fill="currentColor"
            fontFamily="var(--font-sans)"
            fontWeight="700"
            fontSize={isKhmer ? "104" : "136"}
            letterSpacing="-0.02em"
          >
            {GHOST_GREETINGS[target]}
          </text>
        </m.svg>
      </AnimatePresence>
    </div>
  );
});

/**
 * The live orb: a conic ring (source colour into target colour) that rotates
 * on the GPU compositor only while the session is live and the mic is open.
 * An outer ring wrapper registers on the energy bus so scale & opacity pulse
 * follow the voice without React renders or clashing with the rotation transform.
 */
export const LiveOrb = memo(function LiveOrb({ paused }: { paused: boolean }) {
  const ringWrapRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const el = ringWrapRef.current;
    if (!el) return;
    return registerEnergyTarget(el);
  }, []);

  return (
    <span
      aria-hidden="true"
      data-testid="live-orb"
      data-paused={paused ? "true" : "false"}
      className="live-orb"
    >
      <span ref={ringWrapRef} className="live-orb__ring-wrap">
        <span className="live-orb__ring" />
      </span>
      <span className="live-orb__core">
        {paused ? (
          <MicOff className="h-5 w-5 text-[#B45309]" />
        ) : (
          <Mic className="h-5 w-5 text-[#0D5C4B]" />
        )}
      </span>
    </span>
  );
});
