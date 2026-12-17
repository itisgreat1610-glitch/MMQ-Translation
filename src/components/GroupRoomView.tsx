import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  Radio,
  Users,
  Mic,
  Square,
  Volume2,
  VolumeX,
  Copy,
  Check,
  Send,
  LogOut,
  Save,
  AlertCircle,
  Loader2,
  Headphones,
  SlidersHorizontal,
  ChevronDown,
  RefreshCw,
  ArrowDown,
} from "lucide-react";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import {
  LANGUAGES,
  getDefaultPairForHostLang,
  type LangCode,
} from "../utils/languagePairs";
import { LANGUAGE_THEME } from "../utils/languageTheme";
import { useAutoScroll } from "../utils/autoScroll";
import { useI18n } from "../i18n/context";
import type { MessageKey } from "../i18n";
import {
  encodeFloat32ToWavBase64,
  type NoiseReductionLevel,
} from "../utils/audioPcm";
import {
  createTapAudioContext,
  listAudioInputDevices,
  startNoiseReducedCapture,
  type AudioInputOption,
  type NoiseReducedCapture,
} from "../utils/audioCapture";
import {
  MIN_SEND_SAMPLES,
  MIN_STOP_DRAIN_SAMPLES,
  ROOM_MAX_BUFFER_SECONDS,
  TurnAudioBuffer,
} from "../utils/turnBuffer";
import {
  playBase64Audio,
  unlockSharedAudioPlayback,
  type ActiveAudioPlayback,
} from "../utils/audioPlayback";
import {
  ALL_ROOM_LANGUAGES,
  getAllowedTargetLanguages,
  getDialogueLanguages,
  getRoomLanguages,
  mergeRoomMessages,
  normalizeRoomCode,
  resolveRoomFieldDirection,
  validateRoomJoinLanguage,
  type ParticipantRole,
  type RoomMessage,
  type RoomMetaSnapshot,
  type RoomMode,
  type RoomPublicInfo,
  type RoomSnapshot,
} from "../utils/roomProtocol";
import {
  formatClock,
  type TranslationSession,
} from "../utils/transcriptExport";

interface GroupRoomViewProps {
  initialRoomCode?: string;
  onSaveSession: (session: TranslationSession) => void;
  onRoomFieldChange?: (
    dir: { source: LangCode; target: LangCode } | null
  ) => void;
}

const NOISE_OPTIONS: { id: NoiseReductionLevel; labelKey: MessageKey }[] = [
  { id: "off", labelKey: "live.settings.noiseOff" },
  { id: "balanced", labelKey: "live.settings.noiseNormal" },
  { id: "strong", labelKey: "live.settings.noiseStrong" },
];

const ROOM_WAVEFORM_BAR_COUNT = 32;

interface QueuedRoomAudio {
  audioBase64: string;
  mimeType?: string;
}

interface RoomQuickTextComposerProps {
  disabled: boolean;
  myLanguageName: string;
  onSend: (text: string) => void;
}

const RoomQuickTextComposer = memo(function RoomQuickTextComposer({
  disabled,
  myLanguageName,
  onSend,
}: RoomQuickTextComposerProps) {
  const { t } = useI18n();
  const [text, setText] = useState("");

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = text.trim();
    if (!trimmed || disabled) return;
    onSend(trimmed);
    setText("");
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="mt-4 flex flex-col gap-2.5 border-t border-[#181613]/[0.07] pt-4 sm:flex-row sm:items-center"
    >
      <input
        type="text"
        disabled={disabled}
        aria-label={t("room.quickText.aria")}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={t("room.quickText.placeholder", { lang: myLanguageName })}
        className="min-h-[48px] flex-1 rounded-2xl border border-[#181613]/15 bg-[#FAF8F4] px-4 py-2.5 text-base text-[#181613] placeholder:text-[#6E685E] focus:border-[#0D5C4B] focus:bg-white focus:outline-none disabled:opacity-50"
      />
      <button
        type="submit"
        disabled={!text.trim() || disabled}
        className="min-h-[48px] rounded-2xl border border-[#181613]/12 bg-white px-6 py-2.5 text-base font-semibold text-[#181613] transition-colors hover:bg-[#F6F3EC] disabled:opacity-40"
      >
        {t("room.quickText.send")}
      </button>
    </form>
  );
});

interface RoomMessageItemProps {
  message: RoomMessage;
  selfId: string | null;
  myRole: ParticipantRole;
  myLanguage: LangCode;
  roomMode: RoomMode;
}

const RoomMessageItem = memo(function RoomMessageItem({
  message,
  selfId,
  myRole,
  myLanguage,
  roomMode,
}: RoomMessageItemProps) {
  const { t, tLang } = useI18n();
  const translationList = Object.values(message.translations);
  const myTranslation = message.translations[myLanguage];
  const fallbackTranslation = translationList[0];
  const activeTranslation = myTranslation ?? fallbackTranslation;
  const showAllTranslations =
    (message.speakerId === selfId ||
      (myRole === "speaker" && roomMode === "broadcast")) &&
    translationList.length > 0;
  const isSameLanguageListener =
    !showAllTranslations && message.sourceLang === myLanguage;
  const showTranslationCard =
    message.sourceLang !== myLanguage && Boolean(activeTranslation);
  const sourceTheme = LANGUAGE_THEME[message.sourceLang] ?? LANGUAGE_THEME.km;
  const sourceLangName = tLang(message.sourceLang);

  return (
    <m.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2 }}
      className="space-y-3 p-6"
    >
      <div className="flex flex-wrap items-center gap-2 text-sm text-[#635D54]">
        <span className="font-mono tabular-nums">
          {formatClock(message.offsetSeconds)}
        </span>
        <span aria-hidden="true">·</span>
        <span className="font-semibold text-[#181613]">
          {message.speakerName}
        </span>
        <span aria-hidden="true">·</span>
        <span
          className="inline-flex items-center gap-1.5 font-semibold"
          style={{ color: sourceTheme.ink }}
        >
          <span
            aria-hidden="true"
            className="h-2 w-2 shrink-0 rounded-full"
            style={{ backgroundColor: sourceTheme.field }}
          />
          <span>{sourceLangName}</span>
        </span>
      </div>
      {isSameLanguageListener ? (
        <div
          data-testid="room-same-language-caption"
          className="rounded-2xl border border-[#181613]/[0.08] p-4"
          style={{
            backgroundColor:
              "color-mix(in oklch, var(--lang-a) 7%, #FAF8F4)",
          }}
        >
          <div
            className="mb-1 inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider"
            style={{ color: sourceTheme.ink }}
          >
            <span
              aria-hidden="true"
              className="h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: sourceTheme.field }}
            />
            <span>{t("room.feed.originalBadge", { lang: sourceLangName })}</span>
          </div>
          <p
            lang={message.sourceLang}
            className="break-words text-2xl sm:text-[26px] font-semibold leading-[1.45] text-[#181613]"
          >
            {message.sourceText}
          </p>
        </div>
      ) : (
        <p
          lang={message.sourceLang}
          className="break-words text-lg leading-[1.5] text-[#3A3731]"
        >
          {message.sourceText}
        </p>
      )}
      {showAllTranslations ? (
        <div className="space-y-2.5 rounded-2xl border border-[#181613]/[0.08] bg-[#FAF8F4] p-4">
          {translationList.map((tr) => {
            const trTheme = LANGUAGE_THEME[tr.targetLang] ?? LANGUAGE_THEME.km;
            const trLangName = tLang(tr.targetLang);
            return (
              <div
                key={tr.targetLang}
                className="space-y-0.5 break-words"
              >
                <div
                  className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider"
                  style={{ color: trTheme.ink }}
                >
                  <span
                    aria-hidden="true"
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: trTheme.field }}
                  />
                  <span>{trLangName}</span>
                </div>
                <p
                  lang={tr.targetLang}
                  className="break-words text-xl font-semibold leading-[1.5] text-[#181613]"
                >
                  {tr.translatedText}
                </p>
                {tr.phoneticGuide && (
                  <p className="break-words text-sm text-[#524E46]">
                    {tr.phoneticGuide}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      ) : showTranslationCard && activeTranslation ? (
        <div
          className="rounded-2xl border border-[#181613]/[0.08] p-4"
          style={{
            backgroundColor:
              "color-mix(in oklch, var(--lang-b) 7%, #FAF8F4)",
          }}
        >
          <div
            className="mb-1 inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider"
            style={{
              color:
                (
                  LANGUAGE_THEME[activeTranslation.targetLang] ??
                  LANGUAGE_THEME.km
                ).ink,
            }}
          >
            <span
              aria-hidden="true"
              className="h-2 w-2 shrink-0 rounded-full"
              style={{
                backgroundColor:
                  (
                    LANGUAGE_THEME[activeTranslation.targetLang] ??
                    LANGUAGE_THEME.km
                  ).field,
              }}
            />
            <span>
              {tLang(activeTranslation.targetLang)}
            </span>
          </div>
          <p
            lang={activeTranslation.targetLang}
            className="break-words text-xl sm:text-2xl font-semibold leading-[1.5] text-[#181613]"
          >
            {activeTranslation.translatedText}
          </p>
          {activeTranslation.phoneticGuide && (
            <p className="mt-1.5 break-words text-sm text-[#524E46]">
              {activeTranslation.phoneticGuide}
            </p>
          )}
        </div>
      ) : null}
    </m.div>
  );
});

export function GroupRoomView({
  initialRoomCode = "",
  onSaveSession,
  onRoomFieldChange,
}: GroupRoomViewProps) {
  const { t, tLang, tServerError, tCaptureHealth, tMicError } = useI18n();

  const formatRoomLangOption = (code: LangCode) => {
    const localized = tLang(code);
    const native = LANGUAGES[code].nativeName;
    return native !== localized ? `${localized} (${native})` : localized;
  };

  // Lobby state
  const [createMode, setCreateMode] = useState<RoomMode>("broadcast");
  const [createDialogueLangs, setCreateDialogueLangs] = useState<LangCode[]>(
    () => [...ALL_ROOM_LANGUAGES]
  );
  const [createHostLang, setCreateHostLang] = useState<LangCode>("km");
  const [createGlossary, setCreateGlossary] = useState("");
  const [hostName, setHostName] = useState("");

  const [joinCode, setJoinCode] = useState(normalizeRoomCode(initialRoomCode));
  const [joinName, setJoinName] = useState("");
  const [joinLang, setJoinLang] = useState<LangCode>("zh");
  const [isBusy, setIsBusy] = useState(false);

  // Connected room state
  const [room, setRoom] = useState<RoomSnapshot | null>(null);
  const [selfId, setSelfId] = useState<string | null>(null);
  const [myRole, setMyRole] = useState<ParticipantRole>("speaker");
  const [myLanguage, setMyLanguage] = useState<LangCode>("km");
  const [wsConnected, setWsConnected] = useState(false);
  const [translatingNotice, setTranslatingNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [captureHealthError, setCaptureHealthError] = useState<string | null>(null);
  const [quietMicWarning, setQuietMicWarning] = useState(false);
  const [audioNotice, setAudioNotice] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  // Audio & mic state inside active room
  const [noiseReduction, setNoiseReduction] =
    useState<NoiseReductionLevel>("balanced");
  const [audioInputs, setAudioInputs] = useState<AudioInputOption[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState("");
  const [isCapturingMic, setIsCapturingMic] = useState(false);
  const [isOutputMuted, setIsOutputMuted] = useState(false);
  const [hasBufferedSpeech, setHasBufferedSpeech] = useState(false);
  const [showRoomSettings, setShowRoomSettings] = useState(false);

  const isMountedRef = useRef(true);
  const captureAttemptIdRef = useRef(0);
  const isStartingMicRef = useRef(false);
  const claimedFloorRef = useRef(false);
  const hostTokenRef = useRef<string>("");
  const roomRequestAbortRef = useRef<AbortController | null>(null);
  const copyTimeoutRef = useRef<number | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const captureRef = useRef<NoiseReducedCapture | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const canvasCtxRef = useRef<CanvasRenderingContext2D | null>(null);
  const canvasMetricsRef = useRef<{ width: number; height: number; dpr: number }>({
    width: 180,
    height: 26,
    dpr: 1,
  });
  const freqDataRef = useRef<Uint8Array<ArrayBuffer> | null>(null);
  const barLevelsRef = useRef<number[]>(
    new Array<number>(ROOM_WAVEFORM_BAR_COUNT).fill(0.1)
  );
  const rafRef = useRef<number | null>(null);
  const pingIntervalRef = useRef<number | null>(null);
  const audioQueueRef = useRef<QueuedRoomAudio[]>([]);
  const isPlayingAudioRef = useRef(false);
  const activePlaybackRef = useRef<ActiveAudioPlayback | null>(null);
  const seenAudioKeysRef = useRef<Set<string>>(new Set());
  const intentionalLeaveRef = useRef(false);
  const lastRoomParamsRef = useRef<{
    roomCode: string;
    name: string;
    role: ParticipantRole;
    lang: LangCode;
    isHost: boolean;
    hostToken?: string;
  } | null>(null);

  // Synced refs for WebSocket & audio callbacks
  const selfIdRef = useRef<string | null>(null);
  const myLanguageRef = useRef<LangCode>(myLanguage);
  const isOutputMutedRef = useRef(isOutputMuted);
  const roomRef = useRef<RoomSnapshot | null>(room);
  const isCapturingMicRef = useRef(isCapturingMic);
  const onRoomFieldChangeRef = useRef(onRoomFieldChange);
  const i18nRef = useRef({ t, tLang, tServerError, tCaptureHealth });
  i18nRef.current = { t, tLang, tServerError, tCaptureHealth };
  const turnBufferRef = useRef<TurnAudioBuffer>(
    new TurnAudioBuffer({ maxBufferSeconds: ROOM_MAX_BUFFER_SECONDS })
  );
  const lastCanManualSendRef = useRef(false);
  const lastQuietWarnRef = useRef(false);

  const roomMsgCount = room?.messages.length ?? 0;
  const lastRoomMsgId = room?.messages[roomMsgCount - 1]?.id ?? "";
  const {
    containerRef: roomScrollContainerRef,
    contentRef: roomScrollContentRef,
    isPinned: isRoomScrollPinned,
    hasUnseenUpdate: hasUnseenRoomUpdate,
    handleScroll: handleRoomScroll,
    scrollToBottom: scrollRoomToBottom,
  } = useAutoScroll({
    contentKey: `${room?.roomCode ?? ""}|${roomMsgCount}|${lastRoomMsgId}|${translatingNotice ? 1 : 0}`,
    itemCount: roomMsgCount,
  });

  const refreshAudioInputs = useCallback(() => {
    void listAudioInputDevices().then((devices) => {
      if (isMountedRef.current) {
        setAudioInputs(devices);
      }
    });
  }, []);

  useEffect(() => {
    refreshAudioInputs();
    const mediaDevices = navigator.mediaDevices;
    if (!mediaDevices?.addEventListener) return;
    const handleDeviceChange = () => {
      refreshAudioInputs();
    };
    mediaDevices.addEventListener("devicechange", handleDeviceChange);
    return () => {
      mediaDevices.removeEventListener("devicechange", handleDeviceChange);
    };
  }, [refreshAudioInputs]);

  useEffect(() => {
    onRoomFieldChangeRef.current = onRoomFieldChange;
  }, [onRoomFieldChange]);

  useEffect(() => {
    if (!room) {
      onRoomFieldChange?.(null);
      return;
    }
    onRoomFieldChange?.(resolveRoomFieldDirection({ room, selfId, myLanguage }));
  }, [room, selfId, myLanguage, onRoomFieldChange]);

  useEffect(() => {
    if (
      createMode === "dialogue" &&
      !createDialogueLangs.includes(createHostLang)
    ) {
      setCreateHostLang(createDialogueLangs[0] ?? "km");
    }
  }, [createMode, createDialogueLangs, createHostLang]);

  useEffect(() => {
    selfIdRef.current = selfId;
  }, [selfId]);

  useEffect(() => {
    myLanguageRef.current = myLanguage;
  }, [myLanguage]);

  useEffect(() => {
    isOutputMutedRef.current = isOutputMuted;
  }, [isOutputMuted]);

  useEffect(() => {
    roomRef.current = room;
  }, [room]);

  useEffect(() => {
    isCapturingMicRef.current = isCapturingMic;
  }, [isCapturingMic]);

  useEffect(() => {
    captureRef.current?.setNoiseReduction(noiseReduction);
  }, [noiseReduction]);

  const syncRoomCanvasBackingStore = useCallback((canvas: HTMLCanvasElement) => {
    const rect = canvas.getBoundingClientRect();
    const cssWidth = Math.max(60, Math.round(rect.width) || 180);
    const cssHeight = Math.max(18, Math.round(rect.height) || 26);
    const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
    const backingW = Math.round(cssWidth * dpr);
    const backingH = Math.round(cssHeight * dpr);
    if (canvas.width !== backingW) {
      canvas.width = backingW;
    }
    if (canvas.height !== backingH) {
      canvas.height = backingH;
    }
    canvasMetricsRef.current = { width: cssWidth, height: cssHeight, dpr };
  }, []);

  const getRoomCanvasContext = useCallback((): CanvasRenderingContext2D | null => {
    const canvas = canvasRef.current;
    if (!canvas) {
      canvasCtxRef.current = null;
      return null;
    }
    if (canvasCtxRef.current && canvasCtxRef.current.canvas === canvas) {
      return canvasCtxRef.current;
    }
    const ctx = canvas.getContext("2d");
    canvasCtxRef.current = ctx;
    return ctx;
  }, []);

  const drawIdleRoomWaveform = useCallback(() => {
    const ctx = getRoomCanvasContext();
    if (!ctx) return;
    const { width, height, dpr } = canvasMetricsRef.current;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const barCount = ROOM_WAVEFORM_BAR_COUNT;
    const gap = 3;
    const barWidth = Math.max(2, (width - gap * (barCount - 1)) / barCount);
    ctx.fillStyle = "#B8B0A2";
    for (let i = 0; i < barCount; i++) {
      const barH = 5;
      const x = i * (barWidth + gap);
      const y = (height - barH) / 2;
      ctx.fillRect(x, y, barWidth, barH);
    }
  }, [getRoomCanvasContext]);

  const drawWaveformRef = useRef<() => void>(() => {});

  const drawWaveform = useCallback(() => {
    const ctx = getRoomCanvasContext();
    if (!ctx || !isCapturingMicRef.current) {
      rafRef.current = null;
      return;
    }

    const { width, height, dpr } = canvasMetricsRef.current;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const analyser = captureRef.current?.analyser;
    const barCount = ROOM_WAVEFORM_BAR_COUNT;
    const gap = 3;
    const barWidth = Math.max(2, (width - gap * (barCount - 1)) / barCount);
    const levels = barLevelsRef.current;

    if (analyser) {
      const binCount = analyser.frequencyBinCount;
      if (!freqDataRef.current || freqDataRef.current.length !== binCount) {
        freqDataRef.current = new Uint8Array(binCount);
      }
      const data = freqDataRef.current;
      analyser.getByteFrequencyData(data);
      const step = Math.max(1, Math.floor(data.length / barCount));
      for (let i = 0; i < barCount; i++) {
        levels[i] = data[i * step] / 255;
      }
    } else {
      for (let i = 0; i < barCount; i++) {
        levels[i] = 0.1;
      }
    }

    for (let i = 0; i < barCount; i++) {
      const level = Math.max(0.1, levels[i] ?? 0.1);
      const barH = Math.max(4, Math.round(level * (height - 6)));
      const x = i * (barWidth + gap);
      const y = (height - barH) / 2;
      ctx.fillStyle = level > 0.16 ? "#0D5C4B" : "#B8B0A2";
      ctx.fillRect(x, y, barWidth, barH);
    }

    rafRef.current = requestAnimationFrame(drawWaveformRef.current);
  }, [getRoomCanvasContext]);

  drawWaveformRef.current = drawWaveform;

  const startWaveformLoop = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    const canvas = canvasRef.current;
    if (canvas) {
      syncRoomCanvasBackingStore(canvas);
      drawWaveform();
    }
  }, [drawWaveform, syncRoomCanvasBackingStore]);

  useEffect(() => {
    if (!room || !showRoomSettings) {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) return;

    syncRoomCanvasBackingStore(canvas);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => {
        syncRoomCanvasBackingStore(canvas);
        if (!isCapturingMicRef.current) {
          drawIdleRoomWaveform();
        }
      });
      observer.observe(canvas);
    }

    if (!isCapturingMic) {
      drawIdleRoomWaveform();
    } else {
      startWaveformLoop();
    }

    return () => {
      observer?.disconnect();
    };
  }, [
    room,
    isCapturingMic,
    showRoomSettings,
    syncRoomCanvasBackingStore,
    drawIdleRoomWaveform,
    startWaveformLoop,
  ]);

  const clearPingInterval = useCallback(() => {
    if (pingIntervalRef.current !== null) {
      window.clearInterval(pingIntervalRef.current);
      pingIntervalRef.current = null;
    }
  }, []);

  const closeRoomSocket = useCallback(() => {
    clearPingInterval();
    if (wsRef.current) {
      const oldWs = wsRef.current;
      wsRef.current = null;
      oldWs.onopen = null;
      oldWs.onmessage = null;
      oldWs.onerror = null;
      oldWs.onclose = null;
      try {
        oldWs.close();
      } catch {
        // Ignore close errors
      }
    }
  }, [clearPingInterval]);

  const stopAllRoomAudio = useCallback(() => {
    audioQueueRef.current = [];
    if (activePlaybackRef.current) {
      activePlaybackRef.current.cancel();
      activePlaybackRef.current = null;
    }
    isPlayingAudioRef.current = false;
  }, []);

  const drainAudioQueueRef = useRef<() => void>(() => {});

  const drainAudioQueue = useCallback(() => {
    if (
      !isMountedRef.current ||
      isPlayingAudioRef.current ||
      isOutputMutedRef.current
    ) {
      return;
    }
    const nextItem = audioQueueRef.current.shift();
    if (!nextItem) return;

    isPlayingAudioRef.current = true;
    const playback = playBase64Audio({
      audioBase64: nextItem.audioBase64,
      mimeType: nextItem.mimeType ?? "audio/wav",
      playbackRate: myLanguageRef.current === "km" ? 1.15 : 1.0,
      tailMs: 180,
      onStart: () => {
        if (isMountedRef.current) {
          setAudioNotice(null);
        }
      },
      onError: () => {
        if (isMountedRef.current) {
          setAudioNotice(i18nRef.current.t("room.err.audioFailed"));
        }
      },
    });
    activePlaybackRef.current = playback;

    void playback.finished.finally(() => {
      if (activePlaybackRef.current === playback) {
        activePlaybackRef.current = null;
        isPlayingAudioRef.current = false;
        if (isMountedRef.current && !isOutputMutedRef.current) {
          drainAudioQueueRef.current();
        }
      }
    });
  }, []);

  drainAudioQueueRef.current = drainAudioQueue;

  const enqueueAudio = useCallback(
    (item: QueuedRoomAudio, dedupeKey?: string) => {
      if (isOutputMutedRef.current || !isMountedRef.current) return;
      if (dedupeKey) {
        if (seenAudioKeysRef.current.has(dedupeKey)) return;
        seenAudioKeysRef.current.add(dedupeKey);
        if (seenAudioKeysRef.current.size > 60) {
          const first = seenAudioKeysRef.current.values().next().value;
          if (first) seenAudioKeysRef.current.delete(first);
        }
      }
      audioQueueRef.current.push(item);
      drainAudioQueue();
    },
    [drainAudioQueue]
  );

  const sendTurnToRoom = useCallback(
    (
      force = false,
      minSamplesOverride?: number,
      forStop = false
    ): boolean => {
      const merged = forStop
        ? turnBufferRef.current.takeAudioForStop(
            minSamplesOverride ?? MIN_STOP_DRAIN_SAMPLES
          )
        : turnBufferRef.current.takeAudio({
            minSamples:
              minSamplesOverride ??
              (force ? MIN_STOP_DRAIN_SAMPLES : MIN_SEND_SAMPLES),
            resetBelowMin: !force,
          });
      lastCanManualSendRef.current = false;
      lastQuietWarnRef.current = false;
      if (isMountedRef.current) {
        setHasBufferedSpeech(false);
        setQuietMicWarning(false);
      }

      if (!merged) return false;

      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) return false;

      const audioBase64 = encodeFloat32ToWavBase64(merged, 16000);
      if (audioBase64.length < 100) return false;

      ws.send(
        JSON.stringify({
          type: "room:speak_audio",
          audioBase64,
          mimeType: "audio/wav",
          voiceName: "Kore",
        })
      );
      claimedFloorRef.current = false;
      return true;
    },
    []
  );

  const stopMicCapture = useCallback(
    (
      sendRemaining = false,
      options?: { skipFloorRelease?: boolean; isUnmounting?: boolean }
    ) => {
      const isUnmounting = options?.isUnmounting ?? false;
      captureAttemptIdRef.current += 1;

      let sentTurn = false;
      if (sendRemaining && turnBufferRef.current.getTotalSamples() > 0) {
        // Send leftover only if gate opened in it or gate never opened since Start
        sentTurn = sendTurnToRoom(true, MIN_STOP_DRAIN_SAMPLES, true);
      }
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (captureRef.current) {
        captureRef.current.stop();
        captureRef.current = null;
      }
      turnBufferRef.current.resetSession();
      lastCanManualSendRef.current = false;
      lastQuietWarnRef.current = false;
      isCapturingMicRef.current = false;

      if (!isUnmounting && isMountedRef.current) {
        setHasBufferedSpeech(false);
        setQuietMicWarning(false);
        setCaptureHealthError(null);
        setIsCapturingMic(false);
        drawIdleRoomWaveform();
      }

      // Only release client-side if no turn is in flight (server releases floor after translating)
      const hasFloorLocally =
        roomRef.current?.mode === "dialogue" &&
        (roomRef.current.floorHolderId === selfIdRef.current ||
          claimedFloorRef.current);

      if (
        !sentTurn &&
        !options?.skipFloorRelease &&
        hasFloorLocally &&
        wsRef.current?.readyState === WebSocket.OPEN
      ) {
        claimedFloorRef.current = false;
        wsRef.current.send(JSON.stringify({ type: "floor:release" }));
      } else if (!sentTurn) {
        claimedFloorRef.current = false;
      }
    },
    [drawIdleRoomWaveform, sendTurnToRoom]
  );

  const startMicCapture = async () => {
    if (isStartingMicRef.current || isCapturingMicRef.current) return;
    unlockSharedAudioPlayback();
    setErrorMsg(null);
    setCaptureHealthError(null);
    setQuietMicWarning(false);

    const currentRoom = roomRef.current;
    const ws = wsRef.current;
    if (!currentRoom || !ws || ws.readyState !== WebSocket.OPEN) return;

    if (
      currentRoom.mode === "dialogue" &&
      currentRoom.floorHolderId &&
      currentRoom.floorHolderId !== selfIdRef.current
    ) {
      setErrorMsg(
        t("room.controls.floorTaken", {
          name: currentRoom.floorHolderName ?? t("room.defaultGuestName"),
        })
      );
      return;
    }

    isStartingMicRef.current = true;
    const attemptId = ++captureAttemptIdRef.current;
    let captureCtx: AudioContext | undefined;

    try {
      turnBufferRef.current.clear();
      lastCanManualSendRef.current = false;
      lastQuietWarnRef.current = false;

      captureCtx = createTapAudioContext();

      const capture = await startNoiseReducedCapture({
        deviceId: selectedDeviceId || undefined,
        noiseReduction,
        context: captureCtx,
        onFallbackToDefault: () => {
          if (isMountedRef.current) {
            setSelectedDeviceId("");
          }
        },
        onHealthIssue: (issue) => {
          if (!isMountedRef.current || attemptId !== captureAttemptIdRef.current) {
            return;
          }
          const localizedIssue = i18nRef.current.tCaptureHealth(issue.code);
          setCaptureHealthError(localizedIssue);
          if (issue.fatal && isCapturingMicRef.current) {
            stopMicCapture(false);
            setErrorMsg(localizedIssue);
          }
        },
        onHealthRecovered: () => {
          if (!isMountedRef.current || attemptId !== captureAttemptIdRef.current) {
            return;
          }
          setCaptureHealthError(null);
        },
        onAudioFrame: (frame) => {
          if (
            attemptId !== captureAttemptIdRef.current ||
            !isCapturingMicRef.current ||
            isPlayingAudioRef.current
          ) {
            return;
          }

          const update = turnBufferRef.current.pushFrame(
            frame.processed,
            frame.gateOpen,
            Date.now()
          );

          if (update.canManualSend !== lastCanManualSendRef.current) {
            lastCanManualSendRef.current = update.canManualSend;
            if (isMountedRef.current) {
              setHasBufferedSpeech(update.canManualSend);
            }
          }

          if (update.isQuietWarning !== lastQuietWarnRef.current) {
            lastQuietWarnRef.current = update.isQuietWarning;
            if (isMountedRef.current) {
              setQuietMicWarning(update.isQuietWarning);
            }
          }

          if (update.autoFlushReason !== null) {
            const sent = sendTurnToRoom(
              update.autoFlushReason === "max_cap",
              MIN_SEND_SAMPLES
            );
            if (roomRef.current?.mode === "dialogue") {
              stopMicCapture(false, { skipFloorRelease: sent });
            }
          }
        },
      });

      const latestRoom = roomRef.current;
      const latestWs = wsRef.current;
      if (
        !isMountedRef.current ||
        attemptId !== captureAttemptIdRef.current ||
        !latestRoom ||
        latestWs !== ws ||
        !latestWs ||
        latestWs.readyState !== WebSocket.OPEN
      ) {
        capture.stop();
        if (captureCtx && captureCtx.state !== "closed") {
          void captureCtx.close().catch(() => {});
        }
        return;
      }

      if (
        latestRoom.mode === "dialogue" &&
        latestRoom.floorHolderId &&
        latestRoom.floorHolderId !== selfIdRef.current
      ) {
        capture.stop();
        if (captureCtx && captureCtx.state !== "closed") {
          void captureCtx.close().catch(() => {});
        }
        setErrorMsg(
          t("room.controls.floorTaken", {
            name: latestRoom.floorHolderName ?? t("room.defaultGuestName"),
          })
        );
        return;
      }

      if (latestRoom.mode === "dialogue") {
        latestWs.send(JSON.stringify({ type: "floor:claim" }));
        claimedFloorRef.current = true;
      }

      captureRef.current = capture;
      isCapturingMicRef.current = true;
      setIsCapturingMic(true);
      refreshAudioInputs();
      if (canvasRef.current) {
        startWaveformLoop();
      }
    } catch (err) {
      if (captureCtx && captureCtx.state !== "closed") {
        void captureCtx.close().catch(() => {});
      }
      if (
        claimedFloorRef.current &&
        wsRef.current === ws &&
        ws.readyState === WebSocket.OPEN
      ) {
        claimedFloorRef.current = false;
        ws.send(JSON.stringify({ type: "floor:release" }));
      }
      if (isMountedRef.current && attemptId === captureAttemptIdRef.current) {
        setErrorMsg(tMicError(err));
      }
    } finally {
      isStartingMicRef.current = false;
    }
  };

  const connectToRoom = (params: {
    roomCode: string;
    name: string;
    role: ParticipantRole;
    lang: LangCode;
    isHost: boolean;
    hostToken?: string;
  }) => {
    intentionalLeaveRef.current = false;
    claimedFloorRef.current = false;
    seenAudioKeysRef.current.clear();
    const token = params.hostToken ?? (params.isHost ? hostTokenRef.current : "");
    lastRoomParamsRef.current = { ...params, hostToken: token };
    setErrorMsg(null);
    setSavedNotice(false);

    closeRoomSocket();

    const wsProtocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const query = new URLSearchParams({
      room: params.roomCode,
      name: params.name,
      role: params.role,
      lang: params.lang,
      host: params.isHost ? "1" : "0",
    });
    if (token) {
      query.set("hostToken", token);
    }

    const ws = new WebSocket(
      `${wsProtocol}//${window.location.host}/api/room-ws?${query.toString()}`
    );
    wsRef.current = ws;

    ws.onopen = () => {
      if (wsRef.current !== ws || !isMountedRef.current) return;
      setWsConnected(true);
      setErrorMsg(null);
      clearPingInterval();
      pingIntervalRef.current = window.setInterval(() => {
        if (wsRef.current === ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "ping" }));
        }
      }, 20000);
    };

    ws.onmessage = (event) => {
      if (wsRef.current !== ws || !isMountedRef.current) return;
      try {
        const msg = JSON.parse(event.data as string) as {
          type?: string;
          selfId?: string;
          room?: RoomMetaSnapshot;
          message?: RoomMessage | string;
          audioByLang?: Record<string, string>;
          messageId?: string;
          targetLang?: LangCode;
          audioBase64?: string;
          mimeType?: string;
          speakerName?: string;
          sourceLang?: LangCode;
          error?: string;
          code?: string;
        };

        if (msg.type === "room:init" && msg.room && msg.selfId) {
          const fullRoom: RoomSnapshot = {
            ...msg.room,
            messages: msg.room.messages ?? [],
          };
          setSelfId(msg.selfId);
          setRoom(fullRoom);
          const me = fullRoom.participants.find((p) => p.id === msg.selfId);
          if (me) {
            setMyRole(me.role);
            setMyLanguage(me.language);
            if (lastRoomParamsRef.current) {
              lastRoomParamsRef.current = {
                ...lastRoomParamsRef.current,
                lang: me.language,
              };
            }
          }
        } else if (msg.type === "room:state" && msg.room) {
          const incomingRoom = msg.room;
          if (incomingRoom.floorHolderId !== selfIdRef.current) {
            claimedFloorRef.current = false;
          }
          setRoom((prev) => ({
            ...incomingRoom,
            messages: incomingRoom.messages ?? prev?.messages ?? [],
          }));
          if (
            incomingRoom.mode === "dialogue" &&
            isCapturingMicRef.current &&
            incomingRoom.floorHolderId &&
            incomingRoom.floorHolderId !== selfIdRef.current
          ) {
            stopMicCapture(false, { skipFloorRelease: true });
          }
        } else if (msg.type === "room:translating") {
          const { t: translate, tLang: translateLang } = i18nRef.current;
          const langName = translateLang(msg.sourceLang ?? "km");
          setTranslatingNotice(
            translate("room.controls.translating", {
              name: msg.speakerName ?? translate("room.people.speaker"),
              lang: langName,
            })
          );
        } else if (msg.type === "room:translating_done") {
          setTranslatingNotice(null);
        } else if (
          msg.type === "room:message" &&
          msg.message &&
          typeof msg.message === "object"
        ) {
          setTranslatingNotice(null);
          const incoming = msg.message;
          const metaRoom = msg.room;
          setRoom((prev) => {
            if (!prev && !metaRoom) return prev;
            const baseMessages = metaRoom?.messages ?? prev?.messages ?? [];
            const mergedMessages = mergeRoomMessages(baseMessages, incoming);
            if (metaRoom) {
              return {
                ...metaRoom,
                messages: mergedMessages,
              };
            }
            return {
              ...prev!,
              messages: mergedMessages,
            };
          });

          const myLang = myLanguageRef.current;
          if (
            !isOutputMutedRef.current &&
            incoming.speakerId !== selfIdRef.current &&
            incoming.sourceLang !== myLang &&
            msg.audioByLang?.[myLang]
          ) {
            enqueueAudio(
              { audioBase64: msg.audioByLang[myLang] },
              `${incoming.id}:${myLang}`
            );
          }
        } else if (msg.type === "room:audio") {
          if (
            !isOutputMutedRef.current &&
            msg.targetLang === myLanguageRef.current &&
            msg.audioBase64
          ) {
            enqueueAudio(
              { audioBase64: msg.audioBase64, mimeType: msg.mimeType },
              msg.messageId && msg.targetLang
                ? `${msg.messageId}:${msg.targetLang}`
                : undefined
            );
          }
        } else if (msg.type === "room:error") {
          const rawFallback =
            typeof msg.message === "string" ? msg.message : msg.error;
          setErrorMsg(
            i18nRef.current.tServerError(
              msg.code,
              rawFallback,
              "room.err.actionFailed"
            )
          );
          setTranslatingNotice(null);
          if (
            roomRef.current?.mode === "dialogue" &&
            isCapturingMicRef.current &&
            roomRef.current.floorHolderId !== selfIdRef.current
          ) {
            claimedFloorRef.current = false;
            stopMicCapture(false, { skipFloorRelease: true });
          }
        }
      } catch {
        // Ignore malformed packets
      }
    };

    ws.onerror = () => {
      if (wsRef.current !== ws || !isMountedRef.current) return;
      setWsConnected(false);
      setErrorMsg(i18nRef.current.t("room.err.connectionLost"));
    };

    ws.onclose = () => {
      if (wsRef.current !== ws || !isMountedRef.current) return;
      clearPingInterval();
      claimedFloorRef.current = false;
      setWsConnected(false);
      if (!intentionalLeaveRef.current) {
        stopMicCapture(false, { skipFloorRelease: true });
      }
    };
  };

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      intentionalLeaveRef.current = true;
      roomRequestAbortRef.current?.abort();
      roomRequestAbortRef.current = null;
      if (copyTimeoutRef.current !== null) {
        window.clearTimeout(copyTimeoutRef.current);
        copyTimeoutRef.current = null;
      }
      stopAllRoomAudio();
      stopMicCapture(false, { isUnmounting: true });
      closeRoomSocket();
      onRoomFieldChangeRef.current?.(null);
    };
  }, [closeRoomSocket, stopAllRoomAudio, stopMicCapture]);

  const handleToggleDialogueLang = (code: LangCode) => {
    const isSelected = createDialogueLangs.includes(code);
    if (isSelected) {
      if (createDialogueLangs.length <= 2) return;
      const next = createDialogueLangs.filter((c) => c !== code);
      setCreateDialogueLangs(next);
      if (createHostLang === code) {
        setCreateHostLang(next[0]);
      }
      return;
    }
    const next = ALL_ROOM_LANGUAGES.filter(
      (c) => createDialogueLangs.includes(c) || c === code
    );
    setCreateDialogueLangs(next);
  };

  const handleCreateRoom = async () => {
    unlockSharedAudioPlayback();
    roomRequestAbortRef.current?.abort();
    const controller = new AbortController();
    roomRequestAbortRef.current = controller;

    setErrorMsg(null);
    setIsBusy(true);
    try {
      const effectiveHostLang =
        createMode === "dialogue" &&
        !createDialogueLangs.includes(createHostLang)
          ? createDialogueLangs[0] ?? "km"
          : createHostLang;
      const effectivePairId = getDefaultPairForHostLang(effectiveHostLang);
      const roomLanguages =
        createMode === "dialogue"
          ? createDialogueLangs
          : [...ALL_ROOM_LANGUAGES];

      const res = await fetch("/api/rooms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          mode: createMode,
          pairId: effectivePairId,
          hostLanguage: effectiveHostLang,
          languages: roomLanguages,
          glossary: createGlossary,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        roomCode?: string;
        hostToken?: string;
        room?: RoomSnapshot;
        error?: string;
        code?: string;
      };
      if (controller.signal.aborted || !isMountedRef.current) return;
      if (!res.ok || !data.roomCode) {
        throw new Error(
          tServerError(data.code, data.error, "room.err.createFailed")
        );
      }

      hostTokenRef.current = data.hostToken ?? "";
      connectToRoom({
        roomCode: data.roomCode,
        name: hostName.trim() || t("room.defaultHostName"),
        role: "speaker",
        lang: effectiveHostLang,
        isHost: true,
        hostToken: hostTokenRef.current,
      });
    } catch (err) {
      if (
        controller.signal.aborted ||
        !isMountedRef.current ||
        (err instanceof DOMException && err.name === "AbortError")
      ) {
        return;
      }
      setErrorMsg(
        err instanceof Error && err.message
          ? err.message
          : t("room.err.createFailed")
      );
    } finally {
      if (roomRequestAbortRef.current === controller) {
        roomRequestAbortRef.current = null;
      }
      if (isMountedRef.current) {
        setIsBusy(false);
      }
    }
  };

  const handleJoinRoom = async () => {
    const cleanCode = normalizeRoomCode(joinCode);
    if (!cleanCode) {
      setErrorMsg(t("room.err.invalidCode"));
      return;
    }

    unlockSharedAudioPlayback();
    roomRequestAbortRef.current?.abort();
    const controller = new AbortController();
    roomRequestAbortRef.current = controller;

    setErrorMsg(null);
    setIsBusy(true);
    try {
      const res = await fetch(`/api/rooms/${encodeURIComponent(cleanCode)}`, {
        signal: controller.signal,
      });
      const data = (await res.json().catch(() => ({}))) as {
        room?: RoomPublicInfo;
        error?: string;
        code?: string;
      };
      if (controller.signal.aborted || !isMountedRef.current) return;
      if (!res.ok || !data.room) {
        throw new Error(
          data.code
            ? tServerError(data.code, data.error, "room.err.joinFailed")
            : t("room.err.notFound", { code: cleanCode })
        );
      }

      const targetRoom = data.room;
      const langCheck = validateRoomJoinLanguage(targetRoom, joinLang);
      if (!langCheck.ok) {
        const allowedNames = langCheck.allowedLanguages
          .map((code) => tLang(code))
          .join(", ");
        setErrorMsg(t("room.err.langNotAllowed", { languages: allowedNames }));
        return;
      }

      hostTokenRef.current = "";
      connectToRoom({
        roomCode: targetRoom.roomCode,
        name: joinName.trim() || t("room.defaultGuestName"),
        role: targetRoom.mode === "broadcast" ? "listener" : "speaker",
        lang: langCheck.language,
        isHost: false,
        hostToken: "",
      });
    } catch (err) {
      if (
        controller.signal.aborted ||
        !isMountedRef.current ||
        (err instanceof DOMException && err.name === "AbortError")
      ) {
        return;
      }
      setErrorMsg(
        err instanceof Error && err.message
          ? err.message
          : t("room.err.joinFailed")
      );
    } finally {
      if (roomRequestAbortRef.current === controller) {
        roomRequestAbortRef.current = null;
      }
      if (isMountedRef.current) {
        setIsBusy(false);
      }
    }
  };

  const handleLeaveRoom = () => {
    intentionalLeaveRef.current = true;
    roomRequestAbortRef.current?.abort();
    roomRequestAbortRef.current = null;
    lastRoomParamsRef.current = null;
    hostTokenRef.current = "";
    claimedFloorRef.current = false;
    seenAudioKeysRef.current.clear();
    stopAllRoomAudio();
    stopMicCapture(false);
    closeRoomSocket();
    setRoom(null);
    setSelfId(null);
    setWsConnected(false);
    setTranslatingNotice(null);
  };

  const handleReconnect = () => {
    if (lastRoomParamsRef.current) {
      unlockSharedAudioPlayback();
      connectToRoom(lastRoomParamsRef.current);
    }
  };

  const handleChangeMyLanguage = (lang: LangCode) => {
    setMyLanguage(lang);
    if (lastRoomParamsRef.current) {
      lastRoomParamsRef.current = { ...lastRoomParamsRef.current, lang };
    }
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({ type: "participant:update", language: lang })
      );
    }
  };

  const handleSendQuickText = useCallback((trimmed: string) => {
    if (!trimmed || wsRef.current?.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(
      JSON.stringify({
        type: "room:speak_text",
        text: trimmed,
        voiceName: "Kore",
      })
    );
  }, []);

  const handleToggleMute = () => {
    const next = !isOutputMutedRef.current;
    isOutputMutedRef.current = next;
    setIsOutputMuted(next);
    if (next) {
      stopAllRoomAudio();
    } else {
      unlockSharedAudioPlayback();
    }
  };

  const handleCopyInviteLink = async () => {
    if (!room) return;
    const shareUrl = `${window.location.origin}/?room=${room.roomCode}`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      if (!isMountedRef.current) return;
      setCopiedLink(true);
      if (copyTimeoutRef.current !== null) {
        window.clearTimeout(copyTimeoutRef.current);
      }
      copyTimeoutRef.current = window.setTimeout(() => {
        copyTimeoutRef.current = null;
        if (isMountedRef.current) {
          setCopiedLink(false);
        }
      }, 2000);
    } catch {
      // Fallback ignored
    }
  };

  const handleSaveRoomTranscript = () => {
    if (!room || room.messages.length === 0) return;
    const [a, b] = getDialogueLanguages(room.pairId);
    const segments = room.messages.map((msgItem) => {
      const allTranslations = Object.values(msgItem.translations);
      const primary =
        msgItem.translations[myLanguage] ??
        allTranslations[0];
      const combinedText =
        allTranslations.length > 1
          ? allTranslations
              .map((tr) => `[${LANGUAGES[tr.targetLang].name}] ${tr.translatedText}`)
              .join(" | ")
          : primary?.translatedText ?? msgItem.sourceText;

      return {
        id: msgItem.id,
        offsetSeconds: msgItem.offsetSeconds,
        sourceLang: msgItem.sourceLang,
        targetLang: primary?.targetLang ?? (msgItem.sourceLang === a ? b : a),
        sourceText: `${msgItem.speakerName}: ${msgItem.sourceText}`,
        translatedText: combinedText,
        phoneticGuide: primary?.phoneticGuide,
      };
    });
    const lastOffset = room.messages[room.messages.length - 1]?.offsetSeconds ?? 60;
    onSaveSession({
      id: `room-${room.roomCode}-${Date.now()}`,
      title: t("room.savedTitle", {
        code: room.roomCode,
        mode:
          room.mode === "broadcast"
            ? t("room.header.modeBroadcast")
            : t("room.header.modeDialogue"),
      }),
      mode: "live",
      pairId: room.pairId,
      sourceLang: room.mode === "broadcast" ? room.hostLanguage : a,
      targetLang:
        room.mode === "broadcast"
          ? a === room.hostLanguage
            ? b
            : a
          : b,
      createdAt: new Date(room.createdAt).toISOString(),
      durationSeconds: Math.max(60, lastOffset),
      segments,
    });
    setSavedNotice(true);
  };

  const roomLanguages = useMemo(
    () => (room ? getRoomLanguages(room) : []),
    [room]
  );

  const selectableRoomLanguages = useMemo(() => {
    if (!room) return [];
    // Both Broadcast listeners and Dialogue participants can choose any language
    // in the room, including the speaker's language (large-print captions).
    return roomLanguages;
  }, [room, roomLanguages]);

  const broadcastTargetsText = useMemo(
    () =>
      getAllowedTargetLanguages(createHostLang)
        .map((c) => tLang(c))
        .join(", "),
    [createHostLang, tLang]
  );

  // ============================================================
  // Lobby View (Start or Join a Room)
  // ============================================================
  if (!room) {
    return (
      <div className="space-y-6">
        <div className="surface-card rounded-3xl p-6 sm:p-8">
          <h1 className="font-editorial text-3xl text-[#181613] sm:text-4xl">
            {t("room.lobby.title")}
          </h1>
          <p className="mt-2 max-w-2xl text-base leading-relaxed text-[#524E46]">
            {t("room.lobby.subtitle")}
          </p>
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="flex items-start gap-3 rounded-2xl border border-red-200 bg-red-50 px-5 py-4 text-base text-red-900"
          >
            <AlertCircle
              className="mt-0.5 h-5 w-5 shrink-0 text-[#C92A2A]"
              aria-hidden="true"
            />
            <span>{errorMsg}</span>
          </div>
        )}

        <div className="grid grid-cols-1 items-stretch gap-6 lg:grid-cols-2">
          {/* Join Existing Room */}
          <section
            aria-label={t("room.join.sectionAria")}
            className={`surface-card min-w-0 flex flex-col justify-between rounded-3xl p-6 sm:p-7 ${
              initialRoomCode ? "ring-2 ring-[#0D5C4B]/35" : ""
            }`}
          >
            <div className="space-y-5">
              <div>
                <span className="inline-block rounded-full bg-[#FAF8F4] px-3 py-1 text-xs font-semibold text-[#0D5C4B] border border-[#181613]/[0.06]">
                  {t("room.join.badge")}
                </span>
                <h2 className="mt-2.5 text-2xl font-bold text-[#181613]">
                  {t("room.join.title")}
                </h2>
                <p className="mt-1 text-base text-[#524E46]">
                  {t("room.join.subtitle")}
                </p>
              </div>

              <div>
                <label
                  htmlFor="join-room-code"
                  className="block text-sm font-semibold text-[#181613]"
                >
                  {t("room.join.codeLabel")}
                </label>
                <input
                  id="join-room-code"
                  type="text"
                  value={joinCode}
                  onChange={(e) => setJoinCode(normalizeRoomCode(e.target.value))}
                  placeholder="MK-48A2"
                  className="mt-2 min-h-[60px] w-full rounded-2xl border border-[#181613]/15 bg-[#FAF8F4] px-4 py-3 text-center font-mono text-2xl font-semibold uppercase tracking-[0.22em] text-[#181613] placeholder:text-[#6E685E] focus:border-[#0D5C4B] focus:bg-white focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 gap-4">
                <div>
                  <label
                    htmlFor="join-name-input"
                    className="block text-sm font-semibold text-[#181613]"
                  >
                    {t("room.join.nameLabel")}
                  </label>
                  <input
                    id="join-name-input"
                    type="text"
                    value={joinName}
                    onChange={(e) => setJoinName(e.target.value)}
                    placeholder={t("room.join.namePlaceholder")}
                    className="mt-2 min-h-[50px] w-full rounded-2xl border border-[#181613]/15 bg-white px-4 py-2.5 text-base text-[#181613] placeholder:text-[#6E685E] focus:border-[#0D5C4B] focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="join-lang-select"
                    className="block text-sm font-semibold text-[#181613]"
                  >
                    {t("room.join.langLabel")}
                  </label>
                  <div className="relative mt-2">
                    <select
                      id="join-lang-select"
                      value={joinLang}
                      onChange={(e) => setJoinLang(e.target.value as LangCode)}
                      className="min-h-[50px] w-full appearance-none rounded-2xl border border-[#181613]/15 bg-white py-2.5 pl-4 pr-10 text-base font-medium text-[#181613] focus:border-[#0D5C4B] focus:outline-none"
                    >
                      {ALL_ROOM_LANGUAGES.map((code) => (
                        <option key={code} value={code}>
                          {formatRoomLangOption(code)}
                        </option>
                      ))}
                    </select>
                    <ChevronDown
                      className="pointer-events-none absolute top-1/2 right-4 h-4 w-4 -translate-y-1/2 text-[#524E46]"
                      aria-hidden="true"
                    />
                  </div>
                </div>
              </div>

              <p className="rounded-2xl bg-[#FAF8F4] px-4 py-3 text-sm leading-relaxed text-[#524E46] border border-[#181613]/[0.05]">
                {t("room.join.tip")}
              </p>
            </div>

            <div className="mt-6 pt-2">
              <m.button
                type="button"
                whileTap={{ scale: 0.98 }}
                disabled={isBusy}
                onClick={() => void handleJoinRoom()}
                className="inline-flex min-h-[58px] w-full items-center justify-center gap-2 rounded-2xl bg-[#181613] px-6 py-3.5 text-lg font-semibold text-white shadow-sm transition-colors hover:bg-[#2F2B25] disabled:opacity-60"
              >
                {isBusy ? t("room.join.joining") : t("room.join.btn")}
              </m.button>
            </div>
          </section>

          {/* Start a New Room */}
          <section
            aria-label={t("room.create.sectionAria")}
            className="surface-card min-w-0 flex flex-col justify-between rounded-3xl p-6 sm:p-7"
          >
            <div className="space-y-5">
              <div>
                <span className="inline-block rounded-full bg-[#E8F3EF] px-3 py-1 text-xs font-semibold text-[#0D5C4B]">
                  {t("room.create.badge")}
                </span>
                <h2 className="mt-2.5 text-2xl font-bold text-[#181613]">
                  {t("room.create.title")}
                </h2>
                <p className="mt-1 text-base text-[#524E46]">
                  {t("room.create.subtitle")}
                </p>
              </div>

              <div>
                <span className="block text-sm font-semibold text-[#181613]">
                  {t("room.create.modeLabel")}
                </span>
                <div
                  role="group"
                  aria-label={t("room.create.modeAria")}
                  className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2"
                >
                  <button
                    type="button"
                    aria-pressed={createMode === "broadcast"}
                    onClick={() => setCreateMode("broadcast")}
                    className={`min-h-[88px] rounded-2xl border p-4 text-left transition-all ${
                      createMode === "broadcast"
                        ? "border-[#0D5C4B] bg-[#E8F3EF]/60 ring-1 ring-[#0D5C4B]"
                        : "border-[#181613]/12 bg-white hover:bg-[#FAF8F4]"
                    }`}
                  >
                    <div className="flex items-center gap-2 text-base font-bold text-[#181613]">
                      <Radio className="h-4 w-4 shrink-0 text-[#0D5C4B]" aria-hidden="true" />
                      <span>{t("room.create.broadcastTitle")}</span>
                    </div>
                    <p className="mt-1 text-sm text-[#524E46]">
                      {t("room.create.broadcastDesc")}
                    </p>
                  </button>

                  <button
                    type="button"
                    aria-pressed={createMode === "dialogue"}
                    onClick={() => setCreateMode("dialogue")}
                    className={`min-h-[88px] rounded-2xl border p-4 text-left transition-all ${
                      createMode === "dialogue"
                        ? "border-[#0D5C4B] bg-[#E8F3EF]/60 ring-1 ring-[#0D5C4B]"
                        : "border-[#181613]/12 bg-white hover:bg-[#FAF8F4]"
                    }`}
                  >
                    <div className="flex items-center gap-2 text-base font-bold text-[#181613]">
                      <Users className="h-4 w-4 shrink-0 text-[#0D5C4B]" aria-hidden="true" />
                      <span>{t("room.create.dialogueTitle")}</span>
                    </div>
                    <p className="mt-1 text-sm text-[#524E46]">
                      {t("room.create.dialogueDesc")}
                    </p>
                  </button>
                </div>
              </div>

              {/* Stacked full-width fields so options & language names never clip */}
              <div className="grid grid-cols-1 gap-4">
                <div>
                  <label
                    htmlFor="host-name-input"
                    className="block text-sm font-semibold text-[#181613]"
                  >
                    {t("room.create.hostNameLabel")}
                  </label>
                  <input
                    id="host-name-input"
                    type="text"
                    value={hostName}
                    onChange={(e) => setHostName(e.target.value)}
                    placeholder={t("room.create.hostNamePlaceholder")}
                    className="mt-2 min-h-[50px] w-full rounded-2xl border border-[#181613]/15 bg-white px-4 py-2.5 text-base text-[#181613] placeholder:text-[#6E685E] focus:border-[#0D5C4B] focus:outline-none"
                  />
                </div>

                {createMode === "broadcast" ? (
                  <div>
                    <label
                      htmlFor="host-lang-select"
                      className="block text-sm font-semibold text-[#181613]"
                    >
                      {t("room.create.hostLangLabel")}
                    </label>
                    <div className="relative mt-2">
                      <select
                        id="host-lang-select"
                        value={createHostLang}
                        onChange={(e) =>
                          setCreateHostLang(e.target.value as LangCode)
                        }
                        className="min-h-[50px] w-full appearance-none rounded-2xl border border-[#181613]/15 bg-white py-2.5 pl-4 pr-10 text-base font-medium text-[#181613] focus:border-[#0D5C4B] focus:outline-none"
                      >
                        {ALL_ROOM_LANGUAGES.map((code) => (
                          <option key={code} value={code}>
                            {formatRoomLangOption(code)}
                          </option>
                        ))}
                      </select>
                      <ChevronDown
                        className="pointer-events-none absolute top-1/2 right-4 h-4 w-4 -translate-y-1/2 text-[#524E46]"
                        aria-hidden="true"
                      />
                    </div>
                    <p className="mt-1.5 text-xs font-medium text-[#635D54]">
                      {t("room.create.broadcastTargetsHint", {
                        targets: broadcastTargetsText,
                        hostLang: tLang(createHostLang),
                      })}
                    </p>
                  </div>
                ) : (
                  <>
                    <div>
                      <span className="block text-sm font-semibold text-[#181613]">
                        {t("room.create.dialogueLangsLabel")}
                      </span>
                      <div
                        role="group"
                        aria-label={t("room.create.dialogueLangsAria")}
                        className="mt-2 flex flex-wrap gap-2"
                      >
                        {ALL_ROOM_LANGUAGES.map((code) => {
                          const isSelected = createDialogueLangs.includes(code);
                          const theme = LANGUAGE_THEME[code];
                          const localized = tLang(code);
                          const native = LANGUAGES[code].nativeName;
                          const label =
                            native !== localized
                              ? `${localized} · ${native}`
                              : localized;
                          return (
                            <button
                              key={code}
                              type="button"
                              aria-pressed={isSelected}
                              onClick={() => handleToggleDialogueLang(code)}
                              className={`inline-flex min-h-[44px] max-w-full items-center gap-2 rounded-full border px-3.5 py-2 text-sm font-semibold leading-[1.45] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D5C4B] ${
                                isSelected
                                  ? "border-[#0D5C4B] bg-[#0D5C4B] text-white shadow-xs"
                                  : "border-[#181613]/12 bg-[#FAF8F4] text-[#3A3731] hover:bg-[#EFECE4] hover:text-[#181613]"
                              }`}
                            >
                              <span
                                aria-hidden="true"
                                className={`h-2 w-2 shrink-0 rounded-full ${
                                  isSelected ? "ring-1 ring-white/45" : ""
                                }`}
                                style={{ backgroundColor: theme.field }}
                              />
                              <span className="break-words">{label}</span>
                            </button>
                          );
                        })}
                      </div>
                      <p className="mt-1.5 text-xs font-medium text-[#635D54]">
                        {t("room.create.dialogueLangsHint")}
                      </p>
                    </div>

                    <div>
                      <label
                        htmlFor="dialogue-host-lang-select"
                        className="block text-sm font-semibold text-[#181613]"
                      >
                        {t("room.create.myLangLabel")}
                      </label>
                      <div className="relative mt-2">
                        <select
                          id="dialogue-host-lang-select"
                          value={createHostLang}
                          onChange={(e) =>
                            setCreateHostLang(e.target.value as LangCode)
                          }
                          className="min-h-[50px] w-full appearance-none rounded-2xl border border-[#181613]/15 bg-white py-2.5 pl-4 pr-10 text-base font-medium text-[#181613] focus:border-[#0D5C4B] focus:outline-none"
                        >
                          {createDialogueLangs.map((code) => (
                            <option key={code} value={code}>
                              {formatRoomLangOption(code)}
                            </option>
                          ))}
                        </select>
                        <ChevronDown
                          className="pointer-events-none absolute top-1/2 right-4 h-4 w-4 -translate-y-1/2 text-[#524E46]"
                          aria-hidden="true"
                        />
                      </div>
                    </div>
                  </>
                )}
              </div>

              <div>
                <label
                  htmlFor="room-glossary-input"
                  className="block text-sm font-semibold text-[#181613]"
                >
                  {t("room.create.glossaryLabel")}
                </label>
                <input
                  id="room-glossary-input"
                  type="text"
                  value={createGlossary}
                  onChange={(e) => setCreateGlossary(e.target.value)}
                  placeholder={t("room.create.glossaryPlaceholder")}
                  className="mt-2 min-h-[48px] w-full rounded-2xl border border-[#181613]/15 bg-white px-4 py-2.5 text-base text-[#181613] placeholder:text-[#6E685E] focus:border-[#0D5C4B] focus:outline-none"
                />
                <p className="mt-1 text-xs text-[#635D54]">
                  {t("live.settings.glossaryHint")}
                </p>
              </div>
            </div>

            <div className="mt-6 pt-2">
              <m.button
                type="button"
                whileTap={{ scale: 0.98 }}
                disabled={isBusy}
                onClick={() => void handleCreateRoom()}
                className="inline-flex min-h-[58px] w-full items-center justify-center gap-2 rounded-2xl bg-[#0D5C4B] px-6 py-3.5 text-lg font-semibold text-white shadow-md transition-colors hover:bg-[#094538] disabled:opacity-60"
              >
                {isBusy ? (
                  <>
                    <Loader2 className="h-5 w-5 animate-spin shrink-0" aria-hidden="true" />
                    <span>{t("room.create.creating")}</span>
                  </>
                ) : (
                  t("room.create.btn")
                )}
              </m.button>
            </div>
          </section>
        </div>
      </div>
    );
  }

  // ============================================================
  // Active Multi-Device Room View
  // ============================================================
  const canSpeak =
    room.mode === "dialogue" || (room.mode === "broadcast" && myRole === "speaker");
  const floorTakenByOther =
    room.mode === "dialogue" &&
    room.floorHolderId !== null &&
    room.floorHolderId !== selfId;

  return (
    <div className="space-y-6">
      {/* Room Header Card */}
      <section
        aria-label={t("room.header.codeLabel")}
        className="surface-card flex flex-col gap-5 rounded-3xl p-6 lg:flex-row lg:items-center lg:justify-between"
      >
        <div className="min-w-0 space-y-2">
          <div className="flex flex-wrap items-center gap-3">
            <span className="rounded-2xl bg-[#FAF8F4] px-4 py-1.5 font-mono text-2xl font-bold tracking-[0.18em] text-[#181613] border border-[#181613]/10">
              {room.roomCode}
            </span>
            <span
              className={`inline-flex items-center gap-2 rounded-full px-3.5 py-1 text-sm font-semibold ${
                wsConnected
                  ? "bg-[#E8F3EF] text-[#0D5C4B]"
                  : "bg-amber-50 text-[#B45309]"
              }`}
            >
              {wsConnected
                ? `${t("room.header.connected")} (${room.participants.length})`
                : t("room.header.disconnected")}
            </span>
          </div>
          <p className="text-base text-[#524E46]">
            {room.mode === "broadcast"
              ? `${t("room.header.modeBroadcast")} · ${tLang(room.hostLanguage)}`
              : `${t("room.header.modeDialogue")} (${roomLanguages.length})`}
          </p>
          <div
            aria-label={t("room.create.dialogueLangsAria")}
            className="flex flex-wrap items-center gap-1.5 pt-0.5"
          >
            {roomLanguages.map((code) => {
              const theme = LANGUAGE_THEME[code];
              return (
                <span
                  key={code}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#181613]/[0.08] bg-[#FAF8F4] px-2.5 py-1 text-xs font-semibold leading-[1.4]"
                  style={{ color: theme.ink }}
                >
                  <span
                    aria-hidden="true"
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: theme.field }}
                  />
                  <span>{tLang(code)}</span>
                </span>
              );
            })}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {!wsConnected && lastRoomParamsRef.current && (
            <button
              type="button"
              onClick={handleReconnect}
              className="inline-flex min-h-[48px] items-center gap-2 rounded-2xl bg-[#B45309] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#92400E]"
            >
              <RefreshCw className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{t("room.header.reconnect")}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => void handleCopyInviteLink()}
            className="inline-flex min-h-[48px] items-center gap-2 rounded-2xl bg-[#0D5C4B] px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#094538]"
          >
            {copiedLink ? (
              <>
                <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{t("room.header.linkCopied")}</span>
              </>
            ) : (
              <>
                <Copy className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{t("room.header.copyInvite")}</span>
              </>
            )}
          </button>

          <button
            type="button"
            disabled={room.messages.length === 0}
            onClick={handleSaveRoomTranscript}
            className="inline-flex min-h-[48px] items-center gap-2 rounded-2xl border border-[#181613]/12 bg-white px-4 py-2.5 text-sm font-semibold text-[#181613] hover:bg-[#F6F3EC] disabled:opacity-40"
          >
            <Save className="h-4 w-4 shrink-0 text-[#0D5C4B]" aria-hidden="true" />
            <span>
              {savedNotice ? t("room.header.saved") : t("room.header.saveNotes")}
            </span>
          </button>

          <button
            type="button"
            onClick={handleLeaveRoom}
            className="inline-flex min-h-[48px] items-center gap-2 rounded-2xl border border-red-200 bg-red-50/70 px-4 py-2.5 text-sm font-semibold text-[#C92A2A] hover:bg-red-100/70"
          >
            <LogOut className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{t("room.header.leave")}</span>
          </button>
        </div>
      </section>

      {errorMsg && (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-2xl border border-red-200 bg-red-50 px-5 py-4 text-base text-red-900"
        >
          <AlertCircle
            className="mt-0.5 h-5 w-5 shrink-0 text-[#C92A2A]"
            aria-hidden="true"
          />
          <span className="break-words">{errorMsg}</span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left 8 Columns: Controls + Large-Print Feed */}
        <div className="min-w-0 space-y-6 lg:col-span-8">
          <section
            aria-label={t("room.controls.aria")}
            className="surface-card rounded-3xl p-6"
          >
            <div className="flex flex-col gap-5 md:flex-row md:items-center md:justify-between">
              <div className="min-w-0 space-y-1.5">
                <div className="flex items-center gap-2.5 text-xl font-bold text-[#181613]">
                  {canSpeak ? (
                    <>
                      <Mic className="h-5 w-5 shrink-0 text-[#0D5C4B]" aria-hidden="true" />
                      <span>
                        {room.mode === "broadcast"
                          ? t("room.controls.speakerMic")
                          : t("room.controls.speakingIn", {
                              lang: tLang(myLanguage),
                            })}
                      </span>
                    </>
                  ) : (
                    <>
                      <Headphones className="h-5 w-5 shrink-0 text-[#0D5C4B]" aria-hidden="true" />
                      <span>
                        {t("room.controls.listeningIn", {
                          lang: tLang(myLanguage),
                        })}
                      </span>
                    </>
                  )}
                </div>
                <p className="text-base text-[#524E46]">
                  {translatingNotice
                    ? translatingNotice
                    : floorTakenByOther
                      ? t("room.controls.floorTaken", {
                          name: room.floorHolderName ?? t("room.defaultGuestName"),
                        })
                      : canSpeak
                        ? t("room.controls.canSpeakHint")
                        : room.mode === "broadcast" && myLanguage === room.hostLanguage
                          ? t("room.controls.sameLangHint", {
                              lang: tLang(myLanguage),
                            })
                          : t("room.controls.listenerHint")}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                {canSpeak && (
                  <>
                    {!isCapturingMic ? (
                      <m.button
                        type="button"
                        whileTap={{ scale: 0.98 }}
                        disabled={floorTakenByOther || !wsConnected}
                        onClick={() => void startMicCapture()}
                        className="inline-flex min-h-[56px] max-w-full items-center gap-2.5 rounded-2xl bg-[#0D5C4B] px-6 py-3.5 text-base font-semibold text-white shadow-sm transition-colors hover:bg-[#094538] disabled:opacity-45"
                      >
                        <Mic className="h-5 w-5 shrink-0" aria-hidden="true" />
                        <span>
                          {room.mode === "broadcast"
                            ? t("room.controls.startSpeaking")
                            : t("room.controls.tapToSpeak")}
                        </span>
                      </m.button>
                    ) : (
                      <>
                        <m.button
                          type="button"
                          whileTap={{ scale: 0.98 }}
                          disabled={!hasBufferedSpeech}
                          onClick={() => {
                            const sent = sendTurnToRoom(true, MIN_SEND_SAMPLES);
                            if (room.mode === "dialogue") {
                              stopMicCapture(false, { skipFloorRelease: sent });
                            }
                          }}
                          className="inline-flex min-h-[56px] max-w-full items-center gap-2 rounded-2xl bg-[#0D5C4B] px-5 py-3.5 text-base font-semibold text-white hover:bg-[#094538] disabled:opacity-45"
                        >
                          <Send className="h-4 w-4 shrink-0" aria-hidden="true" />
                          <span>{t("room.controls.sendNow")}</span>
                        </m.button>
                        <m.button
                          type="button"
                          whileTap={{ scale: 0.98 }}
                          onClick={() => stopMicCapture(true)}
                          className="inline-flex min-h-[56px] max-w-full items-center gap-2 rounded-2xl bg-[#C92A2A] px-5 py-3.5 text-base font-semibold text-white hover:bg-[#A61E1E]"
                        >
                          <Square className="h-4 w-4 shrink-0 fill-current" aria-hidden="true" />
                          <span>{t("room.controls.stopMic")}</span>
                        </m.button>
                      </>
                    )}
                  </>
                )}

                <button
                  type="button"
                  onClick={handleToggleMute}
                  className="inline-flex min-h-[56px] max-w-full items-center gap-2 rounded-2xl border border-[#181613]/12 bg-white px-4 py-3.5 text-base font-semibold text-[#181613] hover:bg-[#F6F3EC]"
                >
                  {isOutputMuted ? (
                    <>
                      <VolumeX className="h-5 w-5 shrink-0 text-[#635D54]" aria-hidden="true" />
                      <span>{t("room.controls.muted")}</span>
                    </>
                  ) : (
                    <>
                      <Volume2 className="h-5 w-5 shrink-0 text-[#0D5C4B]" aria-hidden="true" />
                      <span>{t("room.controls.soundOn")}</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {audioNotice && (
              <div
                role="status"
                data-testid="room-audio-notice"
                className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50/90 px-4 py-3 text-sm text-amber-950"
              >
                <div className="flex items-start gap-2.5 min-w-0 flex-1">
                  <Volume2
                    className="mt-0.5 h-4 w-4 shrink-0 text-[#B45309]"
                    aria-hidden="true"
                  />
                  <span>{audioNotice}</span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setAudioNotice(null);
                    unlockSharedAudioPlayback();
                  }}
                  className="min-h-[44px] rounded-xl bg-[#0D5C4B] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#094538] shrink-0"
                >
                  {t("live.btn.enableSound")}
                </button>
              </div>
            )}

            {captureHealthError && (
              <div
                role="alert"
                data-testid="room-capture-health-error"
                className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-red-200 bg-red-50/90 px-4 py-3 text-sm text-red-900"
              >
                <div className="flex items-start gap-2.5 min-w-0 flex-1">
                  <AlertCircle
                    className="mt-0.5 h-4 w-4 shrink-0 text-[#C92A2A]"
                    aria-hidden="true"
                  />
                  <span className="break-words">{captureHealthError}</span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    stopMicCapture(false);
                    void startMicCapture();
                  }}
                  className="min-h-[44px] rounded-xl bg-[#C92A2A] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#A61E1E] shrink-0"
                >
                  {t("live.btn.retryMic")}
                </button>
              </div>
            )}

            {quietMicWarning && isCapturingMic && !captureHealthError && (
              <div
                role="status"
                className="mt-4 flex items-start gap-2.5 rounded-2xl border border-amber-200 bg-amber-50/90 px-4 py-3 text-sm text-amber-950"
              >
                <AlertCircle
                  className="mt-0.5 h-4 w-4 shrink-0 text-[#B45309]"
                  aria-hidden="true"
                />
                <span>
                  {t("room.controls.quietWarningBefore")}{" "}
                  <strong className="font-semibold">
                    {t("room.controls.sendNow")}
                  </strong>
                  {t("room.controls.quietWarningAfter")}
                </span>
              </div>
            )}

            {/* Language Selector + Settings Toggle */}
            <div className="mt-5 flex flex-col gap-4 border-t border-[#181613]/[0.07] pt-5 sm:flex-row sm:items-end sm:justify-between">
              <div className="w-full sm:max-w-sm">
                {room.mode === "broadcast" && myRole === "speaker" ? (
                  <div>
                    <span className="block text-sm font-semibold text-[#181613]">
                      {t("room.controls.speakingLangLabel")}
                    </span>
                    <div className="mt-1.5 flex min-h-[48px] flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#181613]/10 bg-[#FAF8F4] px-4 py-2.5">
                      <span className="text-base font-semibold text-[#181613]">
                        {formatRoomLangOption(myLanguage)}
                      </span>
                      <span className="rounded-full bg-[#E8F3EF] px-2.5 py-0.5 text-xs font-semibold text-[#0D5C4B]">
                        {t("room.controls.lockedForRoom")}
                      </span>
                    </div>
                  </div>
                ) : (
                  <div>
                    <label
                      htmlFor="room-my-language"
                      className="block text-sm font-semibold text-[#181613]"
                    >
                      {t("room.controls.myLangLabel")}
                    </label>
                    <div className="relative mt-1.5">
                      <select
                        id="room-my-language"
                        value={myLanguage}
                        onChange={(e) =>
                          handleChangeMyLanguage(e.target.value as LangCode)
                        }
                        className="min-h-[48px] w-full appearance-none rounded-2xl border border-[#181613]/15 bg-white py-2 pl-4 pr-10 text-base font-medium text-[#181613] focus:border-[#0D5C4B] focus:outline-none"
                      >
                        {selectableRoomLanguages.map((code) => (
                          <option key={code} value={code}>
                            {formatRoomLangOption(code)}
                          </option>
                        ))}
                      </select>
                      <ChevronDown
                        className="pointer-events-none absolute top-1/2 right-4 h-4 w-4 -translate-y-1/2 text-[#524E46]"
                        aria-hidden="true"
                      />
                    </div>
                  </div>
                )}
              </div>

              {canSpeak && (
                <button
                  type="button"
                  aria-expanded={showRoomSettings}
                  onClick={() => setShowRoomSettings((s) => !s)}
                  className="inline-flex min-h-[44px] max-w-full items-center justify-center gap-2 rounded-full border border-[#181613]/10 bg-[#FAF8F4] px-4 py-2 text-sm font-semibold text-[#3A3731] shrink-0 transition-colors hover:bg-[#EFECE4]"
                >
                  <SlidersHorizontal className="h-4 w-4 shrink-0 text-[#0D5C4B]" aria-hidden="true" />
                  <span>{t("room.controls.micSettings")}</span>
                  <ChevronDown
                    className={`h-4 w-4 shrink-0 transition-transform ${showRoomSettings ? "rotate-180" : ""}`}
                    aria-hidden="true"
                  />
                </button>
              )}
            </div>

            {canSpeak && (
              <AnimatePresence initial={false}>
                {showRoomSettings && (
                  <m.div
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: "auto" }}
                    exit={{ opacity: 0, height: 0 }}
                    transition={{ duration: 0.2 }}
                    className="overflow-hidden"
                  >
                    <div className="mt-4 grid grid-cols-1 gap-4 rounded-2xl bg-[#FAF8F4] p-4 border border-[#181613]/[0.06] md:grid-cols-2 xl:grid-cols-3">
                      <div>
                        <label
                          htmlFor="room-mic-select"
                          className="block text-sm font-semibold text-[#181613]"
                        >
                          {t("room.controls.micDevice")}
                        </label>
                        <div className="relative mt-1.5">
                          <select
                            id="room-mic-select"
                            disabled={isCapturingMic}
                            value={selectedDeviceId}
                            onChange={(e) => setSelectedDeviceId(e.target.value)}
                            className="min-h-[44px] w-full appearance-none rounded-xl border border-[#181613]/12 bg-white py-2 pl-3.5 pr-9 text-sm font-medium text-[#181613] focus:border-[#0D5C4B] focus:outline-none disabled:opacity-60"
                          >
                            <option value="">{t("room.controls.defaultMic")}</option>
                            {audioInputs.map((d) => (
                              <option key={d.deviceId} value={d.deviceId}>
                                {d.label}
                              </option>
                            ))}
                          </select>
                          <ChevronDown
                            className="pointer-events-none absolute top-1/2 right-3 h-4 w-4 -translate-y-1/2 text-[#524E46]"
                            aria-hidden="true"
                          />
                        </div>
                      </div>

                      <div>
                        <span className="block text-sm font-semibold text-[#181613]">
                          {t("room.controls.noiseFilter")}
                        </span>
                        <div
                          role="group"
                          aria-label={t("room.controls.noiseAria")}
                          className="mt-1.5 flex items-center gap-1 rounded-xl bg-white p-1 border border-[#181613]/[0.07]"
                        >
                          {NOISE_OPTIONS.map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              aria-pressed={noiseReduction === opt.id}
                              onClick={() => setNoiseReduction(opt.id)}
                              className={`flex-1 min-h-[42px] rounded-lg px-2 py-1 text-sm font-semibold transition-colors ${
                                noiseReduction === opt.id
                                  ? "bg-[#0D5C4B] text-white"
                                  : "text-[#524E46] hover:text-[#181613]"
                              }`}
                            >
                              {t(opt.labelKey)}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="md:col-span-2 xl:col-span-1">
                        <span className="block text-sm font-semibold text-[#181613]">
                          {t("room.controls.micLevel")}
                        </span>
                        <div className="mt-1.5 flex min-h-[44px] items-center gap-2.5 rounded-xl border border-[#181613]/10 bg-white px-3 py-1.5">
                          <span
                            className={`shrink-0 text-xs font-semibold ${
                              isCapturingMic ? "text-[#0D5C4B]" : "text-[#635D54]"
                            }`}
                          >
                            {isCapturingMic
                              ? t("room.controls.live")
                              : t("room.controls.idle")}
                          </span>
                          <canvas
                            ref={canvasRef}
                            width={180}
                            height={26}
                            aria-label={t("room.controls.micLevelAria")}
                            className="h-6 flex-1 min-w-0"
                          />
                        </div>
                      </div>
                    </div>
                  </m.div>
                )}
              </AnimatePresence>
            )}

            {canSpeak && (
              <RoomQuickTextComposer
                disabled={floorTakenByOther || !wsConnected}
                myLanguageName={tLang(myLanguage)}
                onSend={handleSendQuickText}
              />
            )}
          </section>

          {/* Live Room Conversation */}
          <section
            aria-label={t("room.feed.aria")}
            className="surface-card rounded-3xl overflow-hidden"
          >
            <div className="flex items-center justify-between border-b border-[#181613]/[0.07] px-6 py-4">
              <h2 className="text-lg font-bold text-[#181613]">
                {t("room.feed.title")}{" "}
                <span className="ml-1.5 rounded-full bg-[#F6F3EC] px-3 py-0.5 font-mono text-sm font-medium text-[#524E46] tabular-nums">
                  {room.messages.length}
                </span>
              </h2>
              {translatingNotice && (
                <span className="inline-flex items-center gap-2 text-sm font-semibold text-[#0D5C4B]">
                  <Loader2 className="h-4 w-4 animate-spin shrink-0" aria-hidden="true" />
                  <span>{t("room.feed.translating")}</span>
                </span>
              )}
            </div>

            <div className="relative">
              <div
                ref={roomScrollContainerRef}
                onScroll={handleRoomScroll}
                className="max-h-[62dvh] min-h-[260px] overflow-y-auto overscroll-y-contain"
              >
                <div
                  ref={roomScrollContentRef}
                  className="divide-y divide-[#181613]/[0.06]"
                >
                  {room.messages.length === 0 ? (
                    <div className="px-6 py-14 text-center">
                      <p className="font-editorial text-2xl text-[#181613]">
                        {t("room.feed.readyTitle", { code: room.roomCode })}
                      </p>
                      <p className="mx-auto mt-2 max-w-md text-base text-[#524E46]">
                        {t("room.feed.readyBody")}
                      </p>
                    </div>
                  ) : (
                    room.messages.map((msgItem) => (
                      <RoomMessageItem
                        key={msgItem.id}
                        message={msgItem}
                        selfId={selfId}
                        myRole={myRole}
                        myLanguage={myLanguage}
                        roomMode={room.mode}
                      />
                    ))
                  )}
                </div>
              </div>

              {!isRoomScrollPinned && room.messages.length > 0 && (
                <div className="pointer-events-none absolute inset-x-0 bottom-4 z-10 flex justify-center px-4">
                  <button
                    type="button"
                    onClick={scrollRoomToBottom}
                    className="pointer-events-auto inline-flex min-h-[44px] items-center gap-2 rounded-full bg-[#0D5C4B] px-4 py-2 text-sm font-semibold text-white shadow-md transition-colors hover:bg-[#094538] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D5C4B]"
                  >
                    <ArrowDown className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>
                      {hasUnseenRoomUpdate
                        ? t("room.feed.newJumpToLive")
                        : t("room.feed.jumpToLive")}
                    </span>
                  </button>
                </div>
              )}
            </div>
          </section>
        </div>

        {/* Right 4 Columns: People in Room */}
        <aside
          aria-label={t("room.people.aria")}
          className="surface-card h-fit min-w-0 rounded-3xl overflow-hidden lg:col-span-4"
        >
          <div className="border-b border-[#181613]/[0.07] px-6 py-4">
            <h2 className="text-lg font-bold text-[#181613]">
              {t("room.people.title")} ({room.participants.length})
            </h2>
          </div>
          <ul className="divide-y divide-[#181613]/[0.06]">
            {room.participants.map((p) => {
              const isMe = p.id === selfId;
              const hasFloor = room.floorHolderId === p.id;
              const langTheme = LANGUAGE_THEME[p.language];
              return (
                <li key={p.id} className="px-6 py-4">
                  <div className="flex items-center justify-between gap-2">
                    <p className="min-w-0 truncate text-base font-semibold text-[#181613]">
                      {p.name} {isMe ? `(${t("room.people.you")})` : ""}
                    </p>
                    {hasFloor && (
                      <span className="shrink-0 rounded-full bg-[#E8F3EF] px-2.5 py-0.5 text-xs font-semibold text-[#0D5C4B]">
                        {t("room.people.speakingNow")}
                      </span>
                    )}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-sm text-[#524E46]">
                    <span>
                      {p.role === "speaker"
                        ? t("room.people.speaker")
                        : t("room.people.listener")}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span
                      className="inline-flex items-center gap-1.5 font-semibold"
                      style={{ color: langTheme.ink }}
                    >
                      <span
                        aria-hidden="true"
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: langTheme.field }}
                      />
                      <span>{tLang(p.language)}</span>
                    </span>
                    {p.isHost && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{t("room.people.host")}</span>
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </aside>
      </div>
    </div>
  );
}
