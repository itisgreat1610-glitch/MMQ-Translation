import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  ChevronDown,
  Loader2,
  Mic,
  RotateCw,
  Save,
  Send,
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
  onCancel,
  onReplay,
}: ConversationHalfProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const theme = LANGUAGE_THEME[sideLang];
  const tSide = (key: MessageKey, vars?: Record<string, string | number>) =>
    translateMessage(sideLang, key, vars);
  const sideLangName = translateLanguageName(sideLang, sideLang);

  const isActiveSide = convState.activeSide === side;
  const isRecordingThis = convState.phase === "recording" && isActiveSide;
  const isTranslatingThis = convState.phase === "translating" && isActiveSide;
  const isSpeakingThis = convState.phase === "speaking" && isActiveSide;
  const isOtherActive = convState.phase !== "idle" && !isActiveSide;
  const micDisabled = isSideMicDisabled(convState, side);
  const showCancel = isCancelAvailable(convState) && isActiveSide;
  const noticeText = resolveSideNoticeText(sideLang, notice);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [turns.length]);

  const statusPill = (() => {
    if (isRecordingThis) {
      return {
        text: tSide("conv.listening"),
        tone: "active" as const,
      };
    }
    if (isTranslatingThis) {
      return {
        text: tSide("conv.translating"),
        tone: "working" as const,
      };
    }
    if (isSpeakingThis) {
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

  const micLabel = isRecordingThis
    ? tSide("conv.tapToSend")
    : isTranslatingThis
      ? tSide("conv.translating")
      : isSpeakingThis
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
        borderColor: isRecordingThis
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
                      isLatest ? "text-2xl sm:text-[28px]" : "text-lg sm:text-xl text-[#181613]/80"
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

      {/* Inline localized notice/error on this half */}
      {noticeText && (
        <div
          role="alert"
          data-testid={`conv-notice-${side}`}
          className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs sm:text-sm font-medium leading-[1.45] text-amber-950"
        >
          <AlertCircle
            className="mt-0.5 h-4 w-4 shrink-0 text-[#B45309]"
            aria-hidden="true"
          />
          <span className="break-words">{noticeText}</span>
        </div>
      )}

      {/* Primary Mic Button + Cancel (in THIS person's language) */}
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
          ) : isTranslatingThis || isSpeakingThis ? (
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
  const finishTurnRef = useRef<
    (side: ConversationSide, manual: boolean, token: number) => void
  >(() => {});

  const voiceSession = useVoiceTurnSession({
    maxBufferSeconds: LIVE_MAX_BUFFER_SECONDS,
  });

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      turnTokenRef.current += 1;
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

  const setSideNotice = useCallback((side: ConversationSide, notice: SideNotice) => {
    if (!isMountedRef.current) return;
    if (side === "a") {
      setNoticeA(notice);
    } else {
      setNoticeB(notice);
    }
  }, []);

  const handleCancel = useCallback(() => {
    turnTokenRef.current += 1;
    voiceSession.abortAll();
    updateConvState(transitionConversation(convStateRef.current, { type: "CANCEL" }));
  }, [updateConvState, voiceSession.abortAll]);

  const finishRecordingAndTranslate = useCallback(
    async (side: ConversationSide, manual: boolean, token: number) => {
      if (
        token !== turnTokenRef.current ||
        convStateRef.current.phase !== "recording" ||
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

      updateConvState(
        transitionConversation(convStateRef.current, { type: "START_TRANSLATING" })
      );

      const { sourceLang, targetLang } = getTurnLanguages(
        langARef.current,
        langBRef.current,
        side
      );
      const listenerSide: ConversationSide = side === "a" ? "b" : "a";

      const result = await voiceSession.translateAudioTurn({
        audio: merged,
        sourceLang,
        targetLang,
        recentContext: buildRecentConversationContext(turnsRef.current, 3),
        voiceName: "Kore",
      });

      if (!isMountedRef.current || token !== turnTokenRef.current) {
        return;
      }

      if (result.status === "aborted") {
        updateConvState(INITIAL_CONVERSATION_STATE);
        return;
      }

      if (result.status === "error") {
        setSideNotice(side, {
          kind: "server_error",
          httpStatus: result.httpStatus,
          code: result.code,
          error: result.error,
        });
        updateConvState(INITIAL_CONVERSATION_STATE);
        return;
      }

      if (!result.hasSpeech || !result.translatedText.trim()) {
        setSideNotice(side, { kind: "no_speech" });
        updateConvState(INITIAL_CONVERSATION_STATE);
        return;
      }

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
        speakerSide: side,
        sourceLang,
        targetLang,
        sourceText: result.sourceTranscript.trim() || "…",
        translatedText: result.translatedText.trim(),
        phoneticGuide: result.phoneticGuide?.trim() || undefined,
        offsetSeconds,
      };

      const nextTurns = [...turnsRef.current, newTurn];
      turnsRef.current = nextTurns;
      setTurns(nextTurns);
      setNoticeA(null);
      setNoticeB(null);
      setSavedNotice(false);

      // Speak the translation aloud (microphone is already stopped)
      updateConvState(
        transitionConversation(convStateRef.current, { type: "START_SPEAKING" })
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
        updateConvState(
          transitionConversation(convStateRef.current, { type: "FINISH_TURN" })
        );
      }
    },
    [
      setSideNotice,
      updateConvState,
      voiceSession.playAudioClip,
      voiceSession.stopCapture,
      voiceSession.synthesizeVoice,
      voiceSession.takeBufferedAudio,
      voiceSession.translateAudioTurn,
    ]
  );

  finishTurnRef.current = (side, manual, token) => {
    void finishRecordingAndTranslate(side, manual, token);
  };

  const handleMicTap = useCallback(
    (side: ConversationSide) => {
      const current = convStateRef.current;

      // Tap while recording on this side -> send immediately
      if (canSendSide(current, side)) {
        void finishRecordingAndTranslate(side, true, turnTokenRef.current);
        return;
      }

      if (!canStartSide(current, side)) {
        return;
      }

      // Start microphone capture synchronously inside the user's tap gesture (Safari)
      const token = ++turnTokenRef.current;
      setNoticeA(null);
      setNoticeB(null);
      voiceSession.stopPlayback();
      updateConvState(
        transitionConversation(current, { type: "START_RECORDING", side })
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
            finishTurnRef.current(side, false, token);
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
      finishRecordingAndTranslate,
      setSideNotice,
      updateConvState,
      voiceSession.startCapture,
      voiceSession.stopCapture,
      voiceSession.stopPlayback,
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
      const listenerSide: ConversationSide = turn.speakerSide === "a" ? "b" : "a";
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
        ? Math.max(0, Math.floor((now.getTime() - sessionStartMsRef.current) / 1000))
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
        onCancel={handleCancel}
        onReplay={handleReplayTurn}
      />

      {/* Center Bridge Bar: Same side toggle, Save Note, Clear */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#181613]/[0.08] bg-[#FAF8F4] px-3 py-2">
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
        onCancel={handleCancel}
        onReplay={handleReplayTurn}
      />
    </div>
  );
}
