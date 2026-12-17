import type { LangCode, TranslationDirection } from "./languagePairs";
import type { TranscriptSegment, TranslationSession } from "./transcriptExport";

export type ConversationPhase =
  | "idle"
  | "recording"
  | "translating"
  | "speaking"
  | "unsure";
export type ConversationSide = "a" | "b";

export interface ConversationState {
  phase: ConversationPhase;
  activeSide: ConversationSide | null;
  handsFree: boolean;
}

export type ConversationEvent =
  | { type: "START_RECORDING"; side: ConversationSide }
  | { type: "START_HANDS_FREE" }
  | { type: "START_TRANSLATING"; side?: ConversationSide | null }
  | { type: "MARK_UNSURE" }
  | { type: "START_SPEAKING"; side?: ConversationSide | null }
  | { type: "FINISH_TURN" }
  | { type: "STOP_HANDS_FREE" }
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
  handsFree: false,
};

export function transitionConversation(
  state: ConversationState,
  event: ConversationEvent
): ConversationState {
  switch (event.type) {
    case "START_RECORDING":
      if (state.phase !== "idle") return state;
      return { phase: "recording", activeSide: event.side, handsFree: false };
    case "START_HANDS_FREE":
      if (state.phase !== "idle") return state;
      return { phase: "recording", activeSide: null, handsFree: true };
    case "START_TRANSLATING":
      if (state.phase !== "recording" && state.phase !== "unsure") return state;
      return {
        phase: "translating",
        activeSide:
          event.side !== undefined ? event.side : state.activeSide,
        handsFree: state.handsFree,
      };
    case "MARK_UNSURE":
      if (state.phase !== "translating") return state;
      return {
        phase: "unsure",
        activeSide: null,
        handsFree: state.handsFree,
      };
    case "START_SPEAKING": {
      if (state.phase !== "translating") return state;
      const side = event.side !== undefined ? event.side : state.activeSide;
      if (!side) return state;
      return {
        phase: "speaking",
        activeSide: side,
        handsFree: state.handsFree,
      };
    }
    case "FINISH_TURN":
      if (state.handsFree) {
        return { phase: "recording", activeSide: null, handsFree: true };
      }
      return INITIAL_CONVERSATION_STATE;
    case "STOP_HANDS_FREE":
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
  return (
    state.phase === "recording" &&
    !state.handsFree &&
    state.activeSide === side
  );
}

/**
 * One side at a time in push-to-talk, with both buttons always available as a
 * fallback while Hands-free is listening or when language detection is unsure:
 * - While idle: both sides are enabled.
 * - While unsure: both sides are enabled so the speaker taps their side.
 * - While hands-free listening: both sides remain enabled as manual fallback.
 * - While manual recording: only the active speaker's button stays enabled (to tap & send);
 *   the other person's button is disabled.
 * - While translating or speaking: both mic buttons are disabled (Cancel is available).
 */
export function isSideMicDisabled(
  state: ConversationState,
  side: ConversationSide
): boolean {
  if (state.phase === "idle" || state.phase === "unsure") return false;
  if (state.phase === "recording") {
    if (state.handsFree) return false;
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

export function resolveSideForDetectedLang(
  langA: LangCode,
  langB: LangCode,
  detectedLang: LangCode | null
): ConversationSide | null {
  if (!detectedLang) return null;
  if (detectedLang === langA) return "a";
  if (detectedLang === langB) return "b";
  return null;
}

export type HandsFreeSideTapAction =
  | { kind: "translate_buffered"; audio: Float32Array }
  | { kind: "switch_to_manual" };

/**
 * Decides what tapping a side's "Tap to Speak" button does while Hands-free is
 * actively listening:
 * - Only if the speech gate actually opened in the current turn (`hasSpeechInCurrentTurn`)
 *   and buffered audio can be drained, claim and translate that utterance explicitly
 *   as the tapped side's language.
 * - Otherwise (pre-gate rolling ambient silence or insufficient samples), discard
 *   silence and switch cleanly into single-side push-to-talk.
 */
export function resolveHandsFreeSideTap(params: {
  hasSpeechInCurrentTurn: () => boolean;
  takeBufferedAudio: () => Float32Array | null;
}): HandsFreeSideTapAction {
  if (params.hasSpeechInCurrentTurn()) {
    const buffered = params.takeBufferedAudio();
    if (buffered) {
      return { kind: "translate_buffered", audio: buffered };
    }
  }
  return { kind: "switch_to_manual" };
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
