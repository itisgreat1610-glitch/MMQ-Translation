import type { LangCode, TranslationDirection } from "./languagePairs";
import type { TranscriptSegment, TranslationSession } from "./transcriptExport";

export type ConversationPhase = "idle" | "recording" | "translating" | "speaking";
export type ConversationSide = "a" | "b";

export interface ConversationState {
  phase: ConversationPhase;
  activeSide: ConversationSide | null;
}

export type ConversationEvent =
  | { type: "START_RECORDING"; side: ConversationSide }
  | { type: "START_TRANSLATING" }
  | { type: "START_SPEAKING" }
  | { type: "FINISH_TURN" }
  | { type: "CANCEL" };

export interface ConversationTurn {
  id: string;
  speakerSide: ConversationSide;
  sourceLang: LangCode;
  targetLang: LangCode;
  sourceText: string;
  translatedText: string;
  phoneticGuide?: string;
  offsetSeconds: number;
}

export const INITIAL_CONVERSATION_STATE: ConversationState = {
  phase: "idle",
  activeSide: null,
};

export function transitionConversation(
  state: ConversationState,
  event: ConversationEvent
): ConversationState {
  switch (event.type) {
    case "START_RECORDING":
      if (state.phase !== "idle") return state;
      return { phase: "recording", activeSide: event.side };
    case "START_TRANSLATING":
      if (state.phase !== "recording" || !state.activeSide) return state;
      return { phase: "translating", activeSide: state.activeSide };
    case "START_SPEAKING":
      if (state.phase !== "translating" || !state.activeSide) return state;
      return { phase: "speaking", activeSide: state.activeSide };
    case "FINISH_TURN":
    case "CANCEL":
      return INITIAL_CONVERSATION_STATE;
  }
}

export function canStartSide(
  state: ConversationState,
  _side: ConversationSide
): boolean {
  return state.phase === "idle";
}

export function canSendSide(
  state: ConversationState,
  side: ConversationSide
): boolean {
  return state.phase === "recording" && state.activeSide === side;
}

/**
 * One side at a time:
 * - While idle: both sides are enabled.
 * - While recording: only the active speaker's button stays enabled (to tap & send);
 *   the other person's button is disabled.
 * - While translating or speaking: both mic buttons are disabled (Cancel is available).
 */
export function isSideMicDisabled(
  state: ConversationState,
  side: ConversationSide
): boolean {
  if (state.phase === "idle") return false;
  if (state.phase === "recording") {
    return state.activeSide !== side;
  }
  return true;
}

export function isCancelAvailable(state: ConversationState): boolean {
  return state.phase !== "idle";
}

export function getTurnLanguages(
  langA: LangCode,
  langB: LangCode,
  speakerSide: ConversationSide
): { sourceLang: LangCode; targetLang: LangCode } {
  if (speakerSide === "a") {
    return { sourceLang: langA, targetLang: langB };
  }
  return { sourceLang: langB, targetLang: langA };
}

/**
 * Ensures the two halves always use two different languages.
 * Picking the other person's language swaps the two sides cleanly.
 */
export function resolveSideLanguageSelection(
  currentA: LangCode,
  currentB: LangCode,
  changedSide: ConversationSide,
  nextLang: LangCode
): { langA: LangCode; langB: LangCode } {
  if (changedSide === "a") {
    if (nextLang === currentB) {
      return { langA: nextLang, langB: currentA };
    }
    return { langA: nextLang, langB: currentB };
  }
  if (nextLang === currentA) {
    return { langA: currentB, langB: nextLang };
  }
  return { langA: currentA, langB: nextLang };
}

/**
 * Builds recentContext for /api/translate-audio from the latest turns
 * across BOTH directions of the face-to-face conversation.
 */
export function buildRecentConversationContext(
  turns: readonly ConversationTurn[],
  limit = 3
): { sourceText: string; translatedText: string }[] {
  if (limit <= 0 || turns.length === 0) return [];
  return turns.slice(-limit).map((turn) => ({
    sourceText: turn.sourceText,
    translatedText: turn.translatedText,
  }));
}

/**
 * Builds a Saved Notes session preserving each turn's own sourceLang and targetLang
 * so both directions (A -> B and B -> A) are recorded accurately.
 */
export function buildConversationSession(
  turns: readonly ConversationTurn[],
  direction: TranslationDirection,
  title: string,
  durationSeconds: number,
  now = new Date()
): TranslationSession {
  const segments: TranscriptSegment[] = turns.map((turn) => ({
    id: turn.id,
    offsetSeconds: turn.offsetSeconds,
    sourceText: turn.sourceText,
    translatedText: turn.translatedText,
    phoneticGuide: turn.phoneticGuide,
    sourceLang: turn.sourceLang,
    targetLang: turn.targetLang,
  }));

  return {
    id: `session-${now.getTime()}`,
    title,
    mode: "live",
    pairId: direction.pairId,
    sourceLang: direction.source,
    targetLang: direction.target,
    createdAt: now.toISOString(),
    durationSeconds: Math.max(durationSeconds, segments.length * 10),
    segments,
  };
}
