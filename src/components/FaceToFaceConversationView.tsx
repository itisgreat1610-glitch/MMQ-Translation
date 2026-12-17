import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  ChevronDown,
  Loader2,
  Mic,
  Radio,
  RotateCw,
  Save,
  Send,
  Square,
  Trash2,
  Volume2,
  X,
} from "lucide-react";
import * as m from "motion/react-m";
import {
  ALL_LANGUAGES,
  type LangCode,
  type TranslationDirection,
} from "../utils/languagePairs";
import { LANGUAGE_THEME } from "../utils/languageTheme";
import {
  LIVE_MAX_BUFFER_SECONDS,
  MIN_SEND_SAMPLES,
  MIN_STOP_DRAIN_SAMPLES,
} from "../utils/turnBuffer";
import type { TranslationSession } from "../utils/transcriptExport";
import type { CaptureHealthIssueCode } from "../utils/captureHealth";
import { useVoiceTurnSession } from "../hooks/useVoiceTurnSession";
import {
  INITIAL_CONVERSATION_STATE,
  buildConversationSession,
  buildRecentConversationContext,
  canSendSide,
  canStartSide,
  getTurnLanguages,
  isCancelAvailable,
  isSideMicDisabled,
  resolveHandsFreeSideTap,
  resolveSideForDetectedLang,
  resolveSideLanguageSelection,
  transitionConversation,
  type ConversationSide,
  type ConversationState,
  type ConversationTurn,
} from "../utils/conversationState";
import { useScreenWakeLock } from "../utils/wakeLock";
import { useI18n } from "../i18n/context";
import {
  translateCaptureHealthCode,
  translateLanguageName,
  translateMessage,
  translateMicStartError,
  translateServerError,
  type MessageKey,
} from "../i18n";

interface FaceToFaceConversationViewProps {
  direction: TranslationDirection;
  onSelectSource: (lang: LangCode) => void;
  onSelectTarget: (lang: LangCode) => void;
  onSaveSession: (session: TranslationSession) => void;
}

type SideNotice =
  | null
  | { kind: "no_speech" }
  | { kind: "voice_failed" }
  | { kind: "mic_error"; err: unknown }
  | { kind: "capture_health"; code: CaptureHealthIssueCode }
  | {
      kind: "server_error";
      httpStatus: number | null;
      code?: string;
      error?: string;
    };

function resolveSideNoticeText(lang: LangCode, notice: SideNotice): string | null {
  if (!notice) return null;
  switch (notice.kind) {
    case "no_speech":
      return translateMessage(lang, "conv.noSpeech");
    case "voice_failed":
      return translateMessage(lang, "conv.voiceFailed");
    case "mic_error":
      return translateMicStartError(lang, notice.err);
    case "capture_health":
      return translateCaptureHealthCode(lang, notice.code);
    case "server_error":
      if (notice.httpStatus === null) {
        return (
          notice.error?.trim() ||
          translateMessage(lang, "live.notice.translateFailed")
        );
      }
      return translateServerError(
        lang,
        notice.code,
        notice.error,
        "live.notice.translateFailed"
      );
  }
}

interface ConversationHalfProps {
  side: ConversationSide;
  sideLang: LangCode;
  rotated: boolean;
  convState: ConversationState;
  turns: readonly ConversationTurn[];
  notice: SideNotice;
  replayingId: string | null;
  onSelectLang: (lang: LangCode) => void;
  onMicTap: (side: ConversationSide) => void;
  onRetryMic: (side: ConversationSide) => void;
  onCancel: () => void;
  onReplay: (turn: ConversationTurn) => void;
}

function ConversationHalf({
  side,
  sideLang,
  rotated,
  convState,
  turns,
  notice,
  replayingId,
  onSelectLang,
  onMicTap,
  onRetryMic,
  onCancel,
  onReplay,
}: ConversationHalfProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const theme = LANGUAGE_THEME[sideLang];
  const tSide = (key: MessageKey, vars?: Record<string, string | number>) =>
    translateMessage(sideLang, key, vars);
  const sideLangName = translateLanguageName(sideLang, sideLang);

  const isHandsFreeListening =
    convState.handsFree && convState.phase === "recording";
  const isUnsure = convState.phase === "unsure";
  const isActiveSide = convState.activeSide === side;
  const isRecordingThis =
    !convState.handsFree && convState.phase === "recording" && isActiveSide;
  const isTranslating =
    convState.phase === "translating" &&
    (isActiveSide || convState.activeSide === null);
  const isSpeaking =
    convState.phase === "speaking" &&
    (isActiveSide || convState.activeSide === null);
  const isOtherActive =
    !convState.handsFree &&
    convState.phase !== "idle" &&
    convState.phase !== "unsure" &&
    !isActiveSide;
  const micDisabled = isSideMicDisabled(convState, side);
  const showCancel =
    isCancelAvailable(convState) &&
    (isUnsure || (!convState.handsFree && isActiveSide));
  const noticeText = resolveSideNoticeText(sideLang, notice);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [turns.length]);

  const statusPill = (() => {
    if (isHandsFreeListening) {
      return {
        text: tSide("conv.handsFreeListening"),
        tone: "active" as const,
      };
    }
    if (isRecordingThis) {
      return {
        text: tSide("conv.listening"),
        tone: "active" as const,
      };
    }
    if (isTranslating) {
      return {
        text: tSide("conv.translating"),
        tone: "working" as const,
      };
    }
    if (isSpeaking) {
      return {
        text: tSide("conv.speaking"),
        tone: "working" as const,
      };
    }
    if (isOtherActive) {
      return {
        text:
          convState.phase === "translating"
            ? tSide("conv.translating")
            : convState.phase === "speaking"
              ? tSide("conv.speaking")
              : tSide("conv.otherSpeaking"),
        tone: "muted" as const,
      };
    }
    return null;
  })();

  const micLabel = isUnsure
    ? tSide("conv.iSpoke")
    : isRecordingThis
      ? tSide("conv.tapToSend")
      : isTranslating
        ? tSide("conv.translating")
        : isSpeaking
          ? tSide("conv.speaking")
          : tSide("conv.tapToSpeak");

  return (
    <section
      lang={sideLang}
      data-testid={`conv-half-${side}`}
      data-rotated={rotated ? "true" : "false"}
      aria-label={`${sideLangName} — ${tSide("conv.sectionAria")}`}
      className="surface-card flex flex-col justify-between gap-3.5 rounded-[26px] border-2 p-4 sm:p-5 transition-transform duration-200"
      style={{
        transform: rotated ? "rotate(180deg)" : undefined,
        borderColor:
          isRecordingThis || isHandsFreeListening || isUnsure
            ? theme.ink
            : `color-mix(in oklch, ${theme.field} 28%, transparent)`,
        backgroundColor: "#FFFFFF",
      }}
    >
      {/* Header row: language picker + live turn status (in THIS person's language) */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="relative min-w-0 max-w-full">
          <select
            data-testid={`conv-lang-${side}`}
            aria-label={tSide("conv.langSelectAria")}
            disabled={convState.phase !== "idle"}
            value={sideLang}
            onChange={(e) => onSelectLang(e.target.value as LangCode)}
            className="min-h-[44px] max-w-full appearance-none rounded-xl border border-[#181613]/14 bg-[#FAF8F4] py-2 pl-3.5 pr-9 text-sm font-bold text-[#181613] focus:border-[#0D5C4B] focus:outline-none disabled:opacity-55"
            style={{ color: theme.ink }}
          >
            {ALL_LANGUAGES.map((code) => (
              <option key={code} value={code}>
                {translateLanguageName(sideLang, code)}
              </option>
            ))}
          </select>
          <ChevronDown
            className="pointer-events-none absolute top-1/2 right-3 h-4 w-4 -translate-y-1/2 text-[#524E46]"
            aria-hidden="true"
          />
        </div>

        {statusPill && (
          <span
            role="status"
            data-testid={`conv-status-${side}`}
            className={`inline-flex max-w-full items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold leading-[1.35] ${
              statusPill.tone === "active"
                ? "text-white"
                : statusPill.tone === "working"
                  ? "bg-amber-100 text-amber-950"
                  : "bg-[#F6F3EC] text-[#524E46]"
            }`}
            style={
              statusPill.tone === "active"
                ? { backgroundColor: theme.ink }
                : undefined
            }
          >
            {statusPill.tone === "working" && (
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden="true" />
            )}
            <span className="break-words">{statusPill.text}</span>
          </span>
        )}
      </div>

      {/* Caption area: Listener sees LARGE translation + Replay; Speaker sees smaller heard text */}
      <div
        ref={scrollRef}
        data-testid={`conv-captions-${side}`}
        className="min-h-[132px] max-h-[210px] sm:min-h-[156px] sm:max-h-[240px] overflow-y-auto rounded-2xl bg-[#FAF8F4] px-4 py-3.5 space-y-3 border border-[#181613]/[0.06]"
      >
        {turns.length === 0 ? (
          <div className="flex min-h-[100px] items-center justify-center text-center px-2">
            <p className="text-base leading-[1.45] text-[#524E46] break-words">
              {tSide("conv.readyPrompt", { lang: sideLangName })}
            </p>
          </div>
        ) : (
          turns.map((turn, idx) => {
            const isListener = turn.speakerSide !== side;
            const isLatest = idx === turns.length - 1;
            const isReplayingThis = replayingId === turn.id;

            if (isListener) {
              return (
                <div
                  key={turn.id}
                  data-testid={`conv-listener-turn-${side}`}
                  className={`rounded-xl px-3.5 py-2.5 ${
                    isLatest
                      ? "bg-white shadow-xs border border-[#181613]/[0.08]"
                      : "bg-white/60 border border-[#181613]/[0.04]"
                  }`}
                >
                  <p
                    lang={turn.targetLang}
                    data-testid={`conv-translated-text-${side}`}
                    className={`break-words font-semibold text-[#181613] leading-[1.45] ${
                      isLatest
                        ? "text-2xl sm:text-[28px]"
                        : "text-lg sm:text-xl text-[#181613]/80"
                    }`}
                  >
                    {turn.translatedText}
                  </p>
                  {turn.phoneticGuide && (
                    <p className="mt-1 text-xs leading-relaxed text-[#524E46] break-words">
                      {turn.phoneticGuide}
                    </p>
                  )}
                  <div className="mt-2 flex items-center justify-end">
                    <button
                      type="button"
                      data-testid={`conv-replay-${side}-${idx}`}
                      disabled={
                        convState.phase !== "idle" ||
                        (replayingId !== null && !isReplayingThis)
                      }
                      onClick={() => onReplay(turn)}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#181613]/12 bg-[#FAF8F4] px-3 py-1.5 text-xs font-semibold text-[#181613] transition-colors hover:bg-[#EFECE4] disabled:opacity-45"
                    >
                      {isReplayingThis ? (
                        <>
                          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#0D5C4B]" aria-hidden="true" />
                          <span>{tSide("conv.playing")}</span>
                        </>
                      ) : (
                        <>
                          <Volume2 className="h-4 w-4 shrink-0 text-[#0D5C4B]" aria-hidden="true" />
                          <span>{tSide("conv.hearAgain")}</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              );
            }

            // Speaker's own half: show what was heard, smaller, so they can check it
            return (
              <div
                key={turn.id}
                data-testid={`conv-speaker-turn-${side}`}
                className="rounded-xl bg-[#F2EFE8]/80 px-3 py-2 text-[#45413A]"
              >
                <span className="block text-xs font-semibold text-[#635D54]">
                  {tSide("conv.youSaid")}
                </span>
                <p
                  lang={turn.sourceLang}
                  data-testid={`conv-heard-text-${side}`}
                  className="mt-0.5 text-sm sm:text-base leading-[1.45] break-words"
                >
                  {turn.sourceText}
                </p>
              </div>
            );
          })
        )}
      </div>

      {/* Unsure language prompt: asks the speaker to tap their side (in THIS person's language) */}
      {isUnsure && (
        <div
          role="alert"
          data-testid={`conv-unsure-${side}`}
          className="flex items-start gap-2 rounded-xl border-2 border-amber-400 bg-amber-50 px-3.5 py-2.5 text-xs sm:text-sm font-semibold leading-[1.45] text-amber-950"
        >
          <AlertCircle
            className="mt-0.5 h-4 w-4 shrink-0 text-[#B45309]"
            aria-hidden="true"
          />
          <span className="break-words">{tSide("conv.unsurePrompt")}</span>
        </div>
      )}

      {/* Inline localized notice/error on this half */}
      {noticeText && !isUnsure && (
        <div
          role="alert"
          data-testid={`conv-notice-${side}`}
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs sm:text-sm font-medium leading-[1.45] text-amber-950"
        >
          <div className="flex min-w-0 flex-1 items-start gap-2">
            <AlertCircle
              className="mt-0.5 h-4 w-4 shrink-0 text-[#B45309]"
              aria-hidden="true"
            />
            <span className="break-words">{noticeText}</span>
          </div>
          {notice?.kind === "capture_health" && (
            <button
              type="button"
              data-testid={`conv-retry-mic-${side}`}
              onClick={() => onRetryMic(side)}
              className="inline-flex min-h-[36px] shrink-0 items-center justify-center rounded-lg border border-amber-400 bg-white px-3 py-1.5 text-xs font-semibold text-amber-950 shadow-2xs transition-colors hover:bg-amber-100"
            >
              {tSide("live.btn.retryMic")}
            </button>
          )}
        </div>
      )}

      {/* Primary Mic / Fallback Button + Cancel (in THIS person's language) */}
      <div className="flex flex-wrap items-center justify-center gap-2.5">
        <m.button
          type="button"
          whileTap={micDisabled ? undefined : { scale: 0.97 }}
          disabled={micDisabled}
          data-testid={`conv-mic-${side}`}
          onClick={() => onMicTap(side)}
          className={`inline-flex min-h-[58px] flex-1 max-w-full items-center justify-center gap-2.5 rounded-full px-5 py-3 text-base sm:text-lg font-semibold text-white shadow-soft transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-40 ${
            isRecordingThis
              ? "bg-[#C92A2A] hover:bg-[#A61E1E] focus-visible:outline-[#C92A2A]"
              : ""
          }`}
          style={
            isRecordingThis
              ? undefined
              : {
                  backgroundColor: theme.ink,
                }
          }
        >
          {isRecordingThis ? (
            <Send className="h-5 w-5 shrink-0" aria-hidden="true" />
          ) : isTranslating || isSpeaking ? (
            <Loader2 className="h-5 w-5 shrink-0 animate-spin" aria-hidden="true" />
          ) : (
            <Mic className="h-5 w-5 shrink-0" aria-hidden="true" />
          )}
          <span className="leading-[1.35] break-words">{micLabel}</span>
        </m.button>

        {showCancel && (
          <button
            type="button"
            data-testid={`conv-cancel-${side}`}
            onClick={onCancel}
            className="inline-flex min-h-[58px] shrink-0 items-center justify-center gap-1.5 rounded-full border border-[#181613]/15 bg-white px-4 py-3 text-sm sm:text-base font-semibold text-[#181613] transition-colors hover:bg-[#F6F3EC] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D5C4B]"
          >
            <X className="h-5 w-5 shrink-0 text-[#C92A2A]" aria-hidden="true" />
            <span>{tSide("conv.cancel")}</span>
          </button>
        )}
      </div>
    </section>
  );
}

export function FaceToFaceConversationView({
  direction,
  onSelectSource,
  onSelectTarget,
  onSaveSession,
}: FaceToFaceConversationViewProps) {
  const { localeTag, t, tLang } = useI18n();
  useScreenWakeLock(true);

  const [sameSide, setSameSide] = useState(false);
  const [convState, setConvState] = useState<ConversationState>(
    INITIAL_CONVERSATION_STATE
  );
  const [turns, setTurns] = useState<ConversationTurn[]>([]);
  const [noticeA, setNoticeA] = useState<SideNotice>(null);
  const [noticeB, setNoticeB] = useState<SideNotice>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  const isMountedRef = useRef(true);
  const convStateRef = useRef<ConversationState>(INITIAL_CONVERSATION_STATE);
  const turnsRef = useRef<ConversationTurn[]>([]);
  const langARef = useRef<LangCode>(direction.source);
  const langBRef = useRef<LangCode>(direction.target);
  const turnTokenRef = useRef(0);
  const sessionStartMsRef = useRef<number | null>(null);
  const pendingUnsureAudioRef = useRef<Float32Array | null>(null);
  const finishManualTurnRef = useRef<
    (side: ConversationSide, manual: boolean, token: number) => void
  >(() => {});
  const finishHandsFreeTurnRef = useRef<
    (manual: boolean, token: number) => void
  >(() => {});

  const voiceSession = useVoiceTurnSession({
    maxBufferSeconds: LIVE_MAX_BUFFER_SECONDS,
  });

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      turnTokenRef.current += 1;
      pendingUnsureAudioRef.current = null;
    };
  }, []);

  useEffect(() => {
    langARef.current = direction.source;
    langBRef.current = direction.target;
  }, [direction.source, direction.target]);

  useEffect(() => {
    turnsRef.current = turns;
  }, [turns]);

  const updateConvState = useCallback((next: ConversationState) => {
    convStateRef.current = next;
    if (isMountedRef.current) {
      setConvState(next);
    }
  }, []);

  const setSideNotice = useCallback(
    (side: ConversationSide, notice: SideNotice) => {
      if (!isMountedRef.current) return;
      if (side === "a") {
        setNoticeA(notice);
      } else {
        setNoticeB(notice);
      }
    },
    []
  );

  const handleCancel = useCallback(() => {
    turnTokenRef.current += 1;
    pendingUnsureAudioRef.current = null;
    voiceSession.abortAll();
    updateConvState(
      transitionConversation(convStateRef.current, { type: "CANCEL" })
    );
  }, [updateConvState, voiceSession.abortAll]);

  const appendAndSpeakTurn = useCallback(
    async (
      params: {
        speakerSide: ConversationSide;
        sourceLang: LangCode;
        targetLang: LangCode;
        sourceText: string;
        translatedText: string;
        phoneticGuide?: string;
      },
      token: number
    ) => {
      const nowMs = Date.now();
      if (sessionStartMsRef.current === null) {
        sessionStartMsRef.current = nowMs;
      }
      const offsetSeconds = Math.max(
        0,
        Math.floor((nowMs - sessionStartMsRef.current) / 1000)
      );

      const newTurn: ConversationTurn = {
        id: `conv-${nowMs}-${Math.random().toString(36).slice(2, 6)}`,
        speakerSide: params.speakerSide,
        sourceLang: params.sourceLang,
        targetLang: params.targetLang,
        sourceText: params.sourceText.trim() || "…",
        translatedText: params.translatedText.trim(),
        phoneticGuide: params.phoneticGuide?.trim() || undefined,
        offsetSeconds,
      };

      const nextTurns = [...turnsRef.current, newTurn];
      turnsRef.current = nextTurns;
      setTurns(nextTurns);
      setNoticeA(null);
      setNoticeB(null);
      setSavedNotice(false);

      const listenerSide: ConversationSide =
        params.speakerSide === "a" ? "b" : "a";

      // Speak the translation aloud (microphone is either stopped or ignored via shouldIgnoreFrame)
      updateConvState(
        transitionConversation(convStateRef.current, {
          type: "START_SPEAKING",
          side: params.speakerSide,
        })
      );

      const ttsResult = await voiceSession.synthesizeVoice({
        text: newTurn.translatedText,
        targetLang: newTurn.targetLang,
        voiceName: "Kore",
      });

      if (!isMountedRef.current || token !== turnTokenRef.current) {
        return;
      }

      if (ttsResult.status === "ok") {
        await voiceSession.playAudioClip({
          audioBase64: ttsResult.audioBase64,
          mimeType: ttsResult.mimeType,
          playbackRate: newTurn.targetLang === "km" ? 1.15 : 1.0,
          tailMs: 220,
          segmentId: newTurn.id,
          onError: () => {
            if (isMountedRef.current && token === turnTokenRef.current) {
              setSideNotice(listenerSide, { kind: "voice_failed" });
            }
          },
        });
      } else if (ttsResult.status === "error") {
        setSideNotice(listenerSide, { kind: "voice_failed" });
      }

      if (isMountedRef.current && token === turnTokenRef.current) {
        voiceSession.clearCurrentTurn();
        updateConvState(
          transitionConversation(convStateRef.current, { type: "FINISH_TURN" })
        );
      }
    },
    [
      setSideNotice,
      updateConvState,
      voiceSession.clearCurrentTurn,
      voiceSession.playAudioClip,
      voiceSession.synthesizeVoice,
    ]
  );

  const translateExplicitSideAudio = useCallback(
    async (audio: Float32Array, side: ConversationSide, token: number) => {
      updateConvState(
        transitionConversation(convStateRef.current, {
          type: "START_TRANSLATING",
          side,
        })
      );

      const { sourceLang, targetLang } = getTurnLanguages(
        langARef.current,
        langBRef.current,
        side
      );

      const result = await voiceSession.translateAudioTurn({
        audio,
        sourceLang,
        targetLang,
        recentContext: buildRecentConversationContext(turnsRef.current, 3),
        voiceName: "Kore",
      });

      if (!isMountedRef.current || token !== turnTokenRef.current) {
        return;
      }

      if (result.status === "aborted") {
        updateConvState(
          transitionConversation(convStateRef.current, { type: "FINISH_TURN" })
        );
        return;
      }

      if (result.status === "error") {
        setSideNotice(side, {
          kind: "server_error",
          httpStatus: result.httpStatus,
          code: result.code,
          error: result.error,
        });
        voiceSession.clearCurrentTurn();
        updateConvState(
          transitionConversation(convStateRef.current, { type: "FINISH_TURN" })
        );
        return;
      }

      if (!result.hasSpeech || !result.translatedText.trim()) {
        setSideNotice(side, { kind: "no_speech" });
        voiceSession.clearCurrentTurn();
        updateConvState(
          transitionConversation(convStateRef.current, { type: "FINISH_TURN" })
        );
        return;
      }

      await appendAndSpeakTurn(
        {
          speakerSide: side,
          sourceLang,
          targetLang,
          sourceText: result.sourceTranscript,
          translatedText: result.translatedText,
          phoneticGuide: result.phoneticGuide,
        },
        token
      );
    },
    [
      appendAndSpeakTurn,
      setSideNotice,
      updateConvState,
      voiceSession.clearCurrentTurn,
      voiceSession.translateAudioTurn,
    ]
  );

  const finishManualRecordingAndTranslate = useCallback(
    async (side: ConversationSide, manual: boolean, token: number) => {
      if (
        token !== turnTokenRef.current ||
        convStateRef.current.phase !== "recording" ||
        convStateRef.current.handsFree ||
        convStateRef.current.activeSide !== side
      ) {
        return;
      }

      const merged = voiceSession.takeBufferedAudio({
        manual,
        minSamples: manual ? MIN_STOP_DRAIN_SAMPLES : MIN_SEND_SAMPLES,
        resetBelowMin: true,
      });

      // Immediately close microphone before translating & speaking so the mic is ignored during playback
      voiceSession.stopCapture();

      if (!merged) {
        setSideNotice(side, { kind: "no_speech" });
        updateConvState(
          transitionConversation(convStateRef.current, { type: "FINISH_TURN" })
        );
        return;
      }

      await translateExplicitSideAudio(merged, side, token);
    },
    [
      setSideNotice,
      translateExplicitSideAudio,
      updateConvState,
      voiceSession.stopCapture,
      voiceSession.takeBufferedAudio,
    ]
  );

  const finishHandsFreeTurn = useCallback(
    async (manual: boolean, token: number) => {
      if (
        token !== turnTokenRef.current ||
        convStateRef.current.phase !== "recording" ||
        !convStateRef.current.handsFree
      ) {
        return;
      }

      const merged = voiceSession.takeBufferedAudio({
        manual,
        minSamples: manual ? MIN_STOP_DRAIN_SAMPLES : MIN_SEND_SAMPLES,
        resetBelowMin: true,
      });

      if (!merged) {
        if (manual) {
          setNoticeA({ kind: "no_speech" });
          setNoticeB({ kind: "no_speech" });
        }
        return;
      }

      // Transition to translating -> shouldIgnoreFrame immediately ignores mic frames
      updateConvState(
        transitionConversation(convStateRef.current, {
          type: "START_TRANSLATING",
          side: null,
        })
      );

      const candidateLanguages: [LangCode, LangCode] = [
        langARef.current,
        langBRef.current,
      ];

      const result = await voiceSession.translateAudioAutoDetectTurn({
        audio: merged,
        candidateLanguages,
        recentContext: buildRecentConversationContext(turnsRef.current, 3),
        voiceName: "Kore",
      });

      if (!isMountedRef.current || token !== turnTokenRef.current) {
        return;
      }

      if (result.status === "aborted") {
        return;
      }

      if (result.status === "error") {
        const errNotice: SideNotice = {
          kind: "server_error",
          httpStatus: result.httpStatus,
          code: result.code,
          error: result.error,
        };
        setNoticeA(errNotice);
        setNoticeB(errNotice);
        voiceSession.clearCurrentTurn();
        updateConvState(
          transitionConversation(convStateRef.current, { type: "FINISH_TURN" })
        );
        return;
      }

      if (!result.hasSpeech) {
        if (manual) {
          setNoticeA({ kind: "no_speech" });
          setNoticeB({ kind: "no_speech" });
        }
        voiceSession.clearCurrentTurn();
        updateConvState(
          transitionConversation(convStateRef.current, { type: "FINISH_TURN" })
        );
        return;
      }

      const detectedSide = resolveSideForDetectedLang(
        langARef.current,
        langBRef.current,
        result.detectedLang
      );

      if (
        result.unsure ||
        !detectedSide ||
        !result.detectedLang ||
        !result.targetLang ||
        !result.translatedText.trim()
      ) {
        // Keep the captured clip so when the user taps their side, we translate immediately without repeating
        pendingUnsureAudioRef.current = merged;
        setNoticeA(null);
        setNoticeB(null);
        updateConvState(
          transitionConversation(convStateRef.current, { type: "MARK_UNSURE" })
        );
        return;
      }

      await appendAndSpeakTurn(
        {
          speakerSide: detectedSide,
          sourceLang: result.detectedLang,
          targetLang: result.targetLang,
          sourceText: result.sourceTranscript,
          translatedText: result.translatedText,
          phoneticGuide: result.phoneticGuide,
        },
        token
      );
    },
    [
      appendAndSpeakTurn,
      updateConvState,
      voiceSession.clearCurrentTurn,
      voiceSession.takeBufferedAudio,
      voiceSession.translateAudioAutoDetectTurn,
    ]
  );

  finishManualTurnRef.current = (side, manual, token) => {
    void finishManualRecordingAndTranslate(side, manual, token);
  };

  finishHandsFreeTurnRef.current = (manual, token) => {
    void finishHandsFreeTurn(manual, token);
  };

  const startManualSideRecording = useCallback(
    (side: ConversationSide) => {
      const token = ++turnTokenRef.current;
      pendingUnsureAudioRef.current = null;
      setNoticeA(null);
      setNoticeB(null);
      voiceSession.stopVoiceOutput();
      updateConvState(
        transitionConversation(INITIAL_CONVERSATION_STATE, {
          type: "START_RECORDING",
          side,
        })
      );

      void voiceSession
        .startCapture({
          noiseReduction: "balanced",
          shouldIgnoreFrame: () =>
            token !== turnTokenRef.current ||
            convStateRef.current.phase !== "recording",
          onHealthIssue: (issue) => {
            if (token !== turnTokenRef.current) return;
            setSideNotice(side, { kind: "capture_health", code: issue.code });
            if (issue.fatal) {
              voiceSession.stopCapture();
              updateConvState(INITIAL_CONVERSATION_STATE);
            }
          },
          onHealthRecovered: () => {
            if (token !== turnTokenRef.current) return;
            setSideNotice(side, null);
          },
          onAutoFlush: () => {
            if (token !== turnTokenRef.current) return;
            finishManualTurnRef.current(side, false, token);
          },
        })
        .then((res) => {
          if (!res.ok) {
            if (
              !res.cancelled &&
              isMountedRef.current &&
              token === turnTokenRef.current
            ) {
              setSideNotice(side, { kind: "mic_error", err: res.error });
              updateConvState(INITIAL_CONVERSATION_STATE);
            }
          }
        });
    },
    [
      setSideNotice,
      updateConvState,
      voiceSession.startCapture,
      voiceSession.stopCapture,
      voiceSession.stopVoiceOutput,
    ]
  );

  const startHandsFreeCapture = useCallback(() => {
    // Stop any existing manual turn cleanly before opening one shared mic inside this tap
    turnTokenRef.current += 1;
    pendingUnsureAudioRef.current = null;
    voiceSession.abortAll();

    const token = ++turnTokenRef.current;
    setNoticeA(null);
    setNoticeB(null);
    updateConvState(
      transitionConversation(INITIAL_CONVERSATION_STATE, {
        type: "START_HANDS_FREE",
      })
    );

    void voiceSession
      .startCapture({
        noiseReduction: "balanced",
        // Ignore microphone while translating, speaking, or waiting for unsure side tap
        shouldIgnoreFrame: () =>
          token !== turnTokenRef.current ||
          convStateRef.current.phase !== "recording",
        onHealthIssue: (issue) => {
          if (token !== turnTokenRef.current) return;
          const healthNotice: SideNotice = {
            kind: "capture_health",
            code: issue.code,
          };
          setNoticeA(healthNotice);
          setNoticeB(healthNotice);
          if (issue.fatal) {
            voiceSession.stopCapture();
            updateConvState(INITIAL_CONVERSATION_STATE);
          }
        },
        onHealthRecovered: () => {
          if (token !== turnTokenRef.current) return;
          setNoticeA(null);
          setNoticeB(null);
        },
        onAutoFlush: () => {
          if (token !== turnTokenRef.current) return;
          finishHandsFreeTurnRef.current(false, token);
        },
      })
      .then((res) => {
        if (!res.ok) {
          if (
            !res.cancelled &&
            isMountedRef.current &&
            token === turnTokenRef.current
          ) {
            const micNotice: SideNotice = {
              kind: "mic_error",
              err: res.error,
            };
            setNoticeA(micNotice);
            setNoticeB(micNotice);
            updateConvState(INITIAL_CONVERSATION_STATE);
          }
        }
      });
  }, [
    updateConvState,
    voiceSession.abortAll,
    voiceSession.startCapture,
    voiceSession.stopCapture,
  ]);

  const handleToggleHandsFree = useCallback(() => {
    if (convStateRef.current.handsFree) {
      handleCancel();
      return;
    }
    startHandsFreeCapture();
  }, [handleCancel, startHandsFreeCapture]);

  const handleRetryMic = useCallback(
    (side: ConversationSide) => {
      if (convStateRef.current.handsFree) {
        startHandsFreeCapture();
        return;
      }
      voiceSession.stopCapture();
      startManualSideRecording(side);
    },
    [startHandsFreeCapture, startManualSideRecording, voiceSession.stopCapture]
  );

  const handleMicTap = useCallback(
    (side: ConversationSide) => {
      const current = convStateRef.current;

      // 1. Model was unsure which language was spoken: user tapped their side!
      if (current.phase === "unsure") {
        const pendingAudio = pendingUnsureAudioRef.current;
        pendingUnsureAudioRef.current = null;
        if (pendingAudio) {
          void translateExplicitSideAudio(
            pendingAudio,
            side,
            turnTokenRef.current
          );
        } else {
          // Safety fallback if no clip was retained
          voiceSession.abortAll();
          startManualSideRecording(side);
        }
        return;
      }

      // 2. Manual fallback while Hands-free is actively listening
      if (current.handsFree && current.phase === "recording") {
        const action = resolveHandsFreeSideTap({
          hasSpeechInCurrentTurn: voiceSession.hasSpeechInCurrentTurn,
          takeBufferedAudio: () =>
            voiceSession.takeBufferedAudio({
              manual: true,
              minSamples: MIN_STOP_DRAIN_SAMPLES,
              resetBelowMin: true,
            }),
        });
        if (action.kind === "translate_buffered") {
          // Translate what was just buffered explicitly as this person's language
          void translateExplicitSideAudio(
            action.audio,
            side,
            turnTokenRef.current
          );
        } else {
          // No speech buffered yet -> discard pre-gate silence and switch cleanly to single-side push-to-talk
          voiceSession.stopCapture();
          startManualSideRecording(side);
        }
        return;
      }

      // 3. Push-to-talk recording on this side -> send immediately
      if (canSendSide(current, side)) {
        void finishManualRecordingAndTranslate(side, true, turnTokenRef.current);
        return;
      }

      // 4. Idle -> start push-to-talk recording inside this tap gesture (Safari-safe)
      if (!canStartSide(current, side)) {
        return;
      }
      startManualSideRecording(side);
    },
    [
      finishManualRecordingAndTranslate,
      startManualSideRecording,
      translateExplicitSideAudio,
      voiceSession.abortAll,
      voiceSession.hasSpeechInCurrentTurn,
      voiceSession.stopCapture,
      voiceSession.takeBufferedAudio,
    ]
  );

  const handleSelectSideLanguage = useCallback(
    (side: ConversationSide, nextLang: LangCode) => {
      if (convStateRef.current.phase !== "idle") return;
      const resolved = resolveSideLanguageSelection(
        langARef.current,
        langBRef.current,
        side,
        nextLang
      );
      if (resolved.langA !== langARef.current) {
        onSelectSource(resolved.langA);
      }
      if (resolved.langB !== langBRef.current) {
        onSelectTarget(resolved.langB);
      }
    },
    [onSelectSource, onSelectTarget]
  );

  const handleReplayTurn = useCallback(
    (turn: ConversationTurn) => {
      if (convStateRef.current.phase !== "idle") return;
      const listenerSide: ConversationSide =
        turn.speakerSide === "a" ? "b" : "a";
      setSideNotice(listenerSide, null);
      void voiceSession.replaySegment({
        id: turn.id,
        text: turn.translatedText,
        targetLang: turn.targetLang,
        voiceName: "Kore",
        playbackRate: turn.targetLang === "km" ? 1.15 : 1.0,
        onPlaybackError: () => {
          setSideNotice(listenerSide, { kind: "voice_failed" });
        },
        onRequestError: () => {
          setSideNotice(listenerSide, { kind: "voice_failed" });
        },
      });
    },
    [setSideNotice, voiceSession.replaySegment]
  );

  const handleSaveConversation = () => {
    if (turns.length === 0) return;
    const now = new Date();
    const durationSeconds =
      sessionStartMsRef.current !== null
        ? Math.max(
            0,
            Math.floor((now.getTime() - sessionStartMsRef.current) / 1000)
          )
        : turns.length * 10;
    const title = `${t("conv.sessionTitle", {
      langA: tLang(direction.source),
      langB: tLang(direction.target),
    })} (${now.toLocaleTimeString(localeTag, { hour: "2-digit", minute: "2-digit" })})`;

    const session = buildConversationSession(
      turns,
      direction,
      title,
      durationSeconds,
      now
    );
    onSaveSession(session);
    setSavedNotice(true);
  };

  const handleClearConversation = () => {
    handleCancel();
    turnsRef.current = [];
    sessionStartMsRef.current = null;
    setTurns([]);
    setNoticeA(null);
    setNoticeB(null);
    setSavedNotice(false);
  };

  return (
    <div
      data-testid="conversation-view"
      className="flex flex-col gap-3 sm:gap-4"
    >
      {/* Person B — Top Half (rotated 180° by default unless "Same side" is on) */}
      <ConversationHalf
        side="b"
        sideLang={direction.target}
        rotated={!sameSide}
        convState={convState}
        turns={turns}
        notice={noticeB}
        replayingId={voiceSession.replayingId}
        onSelectLang={(lang) => handleSelectSideLanguage("b", lang)}
        onMicTap={handleMicTap}
        onRetryMic={handleRetryMic}
        onCancel={handleCancel}
        onReplay={handleReplayTurn}
      />

      {/* Center Bridge Bar: Hands-free toggle, Same side toggle, Save Note, Clear */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#181613]/[0.08] bg-[#FAF8F4] px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            aria-pressed={convState.handsFree}
            aria-label={t("conv.handsFreeAria")}
            data-testid="hands-free-toggle"
            onClick={handleToggleHandsFree}
            className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs sm:text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D5C4B] ${
              convState.handsFree
                ? "border-[#C92A2A] bg-[#C92A2A] text-white hover:bg-[#A61E1E]"
                : "border-[#0D5C4B] bg-[#0D5C4B] text-white hover:bg-[#094538]"
            }`}
          >
            {convState.handsFree ? (
              <>
                <Square className="h-4 w-4 shrink-0 fill-current" aria-hidden="true" />
                <span>{t("conv.handsFreeStop")}</span>
              </>
            ) : (
              <>
                <Radio className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{t("conv.handsFree")}</span>
              </>
            )}
          </button>

          {convState.handsFree && convState.phase === "recording" && (
            <button
              type="button"
              data-testid="hands-free-send-btn"
              disabled={!voiceSession.hasBufferedSpeech}
              onClick={() =>
                void finishHandsFreeTurn(true, turnTokenRef.current)
              }
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#0D5C4B]/30 bg-white px-3 py-2 text-xs sm:text-sm font-semibold text-[#0D5C4B] transition-colors hover:bg-[#0D5C4B]/8 disabled:opacity-40"
            >
              <Send className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{t("conv.handsFreeSendNow")}</span>
            </button>
          )}

          <button
            type="button"
            role="switch"
            aria-checked={sameSide}
            aria-label={t("conv.sameSideAria")}
            data-testid="same-side-toggle"
            onClick={() => setSameSide((prev) => !prev)}
            className={`inline-flex min-h-[44px] items-center gap-2 rounded-xl border px-3.5 py-2 text-xs sm:text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D5C4B] ${
              sameSide
                ? "border-[#0D5C4B] bg-[#0D5C4B] text-white"
                : "border-[#181613]/14 bg-white text-[#181613] hover:bg-[#F6F3EC]"
            }`}
          >
            <RotateCw
              className={`h-4 w-4 shrink-0 transition-transform ${
                sameSide ? "" : "rotate-180"
              }`}
              aria-hidden="true"
            />
            <span>{t("conv.sameSide")}</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {savedNotice && (
            <span
              role="status"
              data-testid="conv-saved-notice"
              className="text-xs font-semibold text-[#0D5C4B]"
            >
              {t("conv.saved")}
            </span>
          )}
          <button
            type="button"
            data-testid="conv-save-btn"
            disabled={turns.length === 0}
            onClick={handleSaveConversation}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#181613]/12 bg-white px-3.5 py-2 text-xs sm:text-sm font-semibold text-[#181613] transition-colors hover:bg-[#F6F3EC] disabled:opacity-40"
          >
            <Save className="h-4 w-4 shrink-0 text-[#0D5C4B]" aria-hidden="true" />
            <span>{t("conv.saveNote")}</span>
          </button>
          <button
            type="button"
            data-testid="conv-clear-btn"
            disabled={turns.length === 0 && convState.phase === "idle"}
            onClick={handleClearConversation}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#181613]/12 bg-white px-3.5 py-2 text-xs sm:text-sm font-semibold text-[#524E46] transition-colors hover:bg-[#F6F3EC] disabled:opacity-40"
          >
            <Trash2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{t("conv.clear")}</span>
          </button>
        </div>
      </div>

      {/* Person A — Bottom Half (always upright) */}
      <ConversationHalf
        side="a"
        sideLang={direction.source}
        rotated={false}
        convState={convState}
        turns={turns}
        notice={noticeA}
        replayingId={voiceSession.replayingId}
        onSelectLang={(lang) => handleSelectSideLanguage("a", lang)}
        onMicTap={handleMicTap}
        onRetryMic={handleRetryMic}
        onCancel={handleCancel}
        onReplay={handleReplayTurn}
      />
    </div>
  );
}
