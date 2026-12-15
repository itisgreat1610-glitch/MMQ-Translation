import { useEffect, useMemo, useRef, useState } from "react";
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
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import {
  LANGUAGES,
  getDefaultPairForHostLang,
  type LangCode,
} from "../utils/languagePairs";
import { LANGUAGE_THEME } from "../utils/languageTheme";
import {
  concatFloat32Arrays,
  encodeFloat32ToWavBase64,
  type NoiseReductionLevel,
} from "../utils/audioPcm";
import {
  listAudioInputDevices,
  startNoiseReducedCapture,
  type AudioInputOption,
  type NoiseReducedCapture,
} from "../utils/audioCapture";
import {
  ALL_ROOM_LANGUAGES,
  getAllowedTargetLanguages,
  getDialogueLanguages,
  getRoomLanguages,
  mergeRoomMessages,
  normalizeRoomCode,
  resolveRoomFieldDirection,
  type ParticipantRole,
  type RoomMessage,
  type RoomMode,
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

const NOISE_OPTIONS: { id: NoiseReductionLevel; label: string }[] = [
  { id: "off", label: "Off" },
  { id: "balanced", label: "Normal" },
  { id: "strong", label: "Strong" },
];

const SILENCE_FLUSH_MS = 1150;
const MAX_TURN_MS = 14000;
const MIN_TURN_SAMPLES = 16000 * 0.4;

export function GroupRoomView({
  initialRoomCode = "",
  onSaveSession,
  onRoomFieldChange,
}: GroupRoomViewProps) {
  // Lobby state
  const [createMode, setCreateMode] = useState<RoomMode>("broadcast");
  const [createDialogueLangs, setCreateDialogueLangs] = useState<LangCode[]>(
    () => [...ALL_ROOM_LANGUAGES]
  );
  const [createHostLang, setCreateHostLang] = useState<LangCode>("km");
  const [createGlossary, setCreateGlossary] = useState("");
  const [hostName, setHostName] = useState("Main Speaker");

  const [joinCode, setJoinCode] = useState(normalizeRoomCode(initialRoomCode));
  const [joinName, setJoinName] = useState("Listener");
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
  const [quickText, setQuickText] = useState("");
  const [showRoomSettings, setShowRoomSettings] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const captureRef = useRef<NoiseReducedCapture | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const pingIntervalRef = useRef<number | null>(null);
  const audioQueueRef = useRef<string[]>([]);
  const isPlayingAudioRef = useRef(false);
  const activeRoomAudioRef = useRef<HTMLAudioElement | null>(null);
  const intentionalLeaveRef = useRef(false);
  const lastRoomParamsRef = useRef<{
    roomCode: string;
    name: string;
    role: ParticipantRole;
    lang: LangCode;
    isHost: boolean;
  } | null>(null);

  // Synced refs for WebSocket & audio callbacks
  const selfIdRef = useRef<string | null>(null);
  const myLanguageRef = useRef<LangCode>(myLanguage);
  const isOutputMutedRef = useRef(isOutputMuted);
  const roomRef = useRef<RoomSnapshot | null>(room);
  const isCapturingMicRef = useRef(isCapturingMic);
  const onRoomFieldChangeRef = useRef(onRoomFieldChange);
  const preRollRef = useRef<Float32Array[]>([]);
  const turnChunksRef = useRef<Float32Array[]>([]);
  const speechActiveRef = useRef(false);
  const speechStartRef = useRef(0);
  const lastSpeechRef = useRef(0);

  useEffect(() => {
    void listAudioInputDevices().then(setAudioInputs);
  }, []);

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
    return () => {
      onRoomFieldChangeRef.current?.(null);
    };
  }, []);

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

  const drawIdleRoomWaveform = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const width = canvas.width;
    const height = canvas.height;
    ctx.clearRect(0, 0, width, height);
    const barCount = 32;
    const gap = 3;
    const barWidth = Math.max(2, (width - gap * (barCount - 1)) / barCount);
    ctx.fillStyle = "#B8B0A2";
    for (let i = 0; i < barCount; i++) {
      const barH = 5;
      const x = i * (barWidth + gap);
      const y = (height - barH) / 2;
      ctx.fillRect(x, y, barWidth, barH);
    }
  };

  useEffect(() => {
    if (!room || !showRoomSettings) return;
    if (!isCapturingMic) {
      drawIdleRoomWaveform();
    } else if (rafRef.current === null) {
      drawWaveform();
    }
  }, [room, isCapturingMic, showRoomSettings]);

  const stopAllRoomAudio = () => {
    audioQueueRef.current = [];
    if (activeRoomAudioRef.current) {
      try {
        activeRoomAudioRef.current.pause();
      } catch {
        // Ignore pause errors
      }
      activeRoomAudioRef.current = null;
    }
    isPlayingAudioRef.current = false;
  };

  const playNextQueuedAudio = () => {
    if (isPlayingAudioRef.current || isOutputMutedRef.current) return;
    const nextBase64 = audioQueueRef.current.shift();
    if (!nextBase64) return;
    isPlayingAudioRef.current = true;
    const audio = new Audio(`data:audio/wav;base64,${nextBase64}`);
    activeRoomAudioRef.current = audio;
    const finish = () => {
      if (activeRoomAudioRef.current === audio) {
        activeRoomAudioRef.current = null;
      }
      isPlayingAudioRef.current = false;
      playNextQueuedAudio();
    };
    audio.onended = finish;
    audio.onerror = finish;
    audio.play().catch(finish);
  };

  const enqueueAudio = (base64Wav: string) => {
    if (isOutputMutedRef.current) return;
    audioQueueRef.current.push(base64Wav);
    playNextQueuedAudio();
  };

  const drawWaveform = () => {
    const canvas = canvasRef.current;
    if (!canvas) {
      rafRef.current = null;
      return;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      rafRef.current = null;
      return;
    }

    const width = canvas.width;
    const height = canvas.height;
    ctx.clearRect(0, 0, width, height);

    const analyser = captureRef.current?.analyser;
    const barCount = 32;
    const gap = 3;
    const barWidth = Math.max(2, (width - gap * (barCount - 1)) / barCount);

    let levels: number[] = [];
    if (analyser) {
      const data = new Uint8Array(analyser.frequencyBinCount);
      analyser.getByteFrequencyData(data);
      const step = Math.max(1, Math.floor(data.length / barCount));
      for (let i = 0; i < barCount; i++) {
        levels.push(data[i * step] / 255);
      }
    } else {
      levels = Array.from({ length: barCount }, () => 0.1);
    }

    for (let i = 0; i < barCount; i++) {
      const level = Math.max(0.1, levels[i] ?? 0.1);
      const barH = Math.max(4, Math.round(level * (height - 6)));
      const x = i * (barWidth + gap);
      const y = (height - barH) / 2;
      ctx.fillStyle = level > 0.16 ? "#0D5C4B" : "#B8B0A2";
      ctx.fillRect(x, y, barWidth, barH);
    }

    rafRef.current = requestAnimationFrame(drawWaveform);
  };

  const stopMicCapture = (sendRemaining = false) => {
    let sentTurn = false;
    if (sendRemaining && turnChunksRef.current.length > 0) {
      sentTurn = sendTurnToRoom(true);
    }
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (captureRef.current) {
      captureRef.current.stop();
      captureRef.current = null;
    }
    preRollRef.current = [];
    turnChunksRef.current = [];
    speechActiveRef.current = false;
    setHasBufferedSpeech(false);
    setIsCapturingMic(false);
    drawIdleRoomWaveform();

    // Only release client-side if no turn is in flight (server releases floor after translating)
    if (
      !sentTurn &&
      roomRef.current?.mode === "dialogue" &&
      roomRef.current.floorHolderId === selfIdRef.current &&
      wsRef.current?.readyState === WebSocket.OPEN
    ) {
      wsRef.current.send(JSON.stringify({ type: "floor:release" }));
    }
  };

  const sendTurnToRoom = (force = false): boolean => {
    const chunks = turnChunksRef.current;
    if (chunks.length === 0) return false;

    const merged = concatFloat32Arrays(chunks);
    turnChunksRef.current = [];
    speechActiveRef.current = false;
    setHasBufferedSpeech(false);

    if (!force && merged.length < MIN_TURN_SAMPLES) return false;

    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;

    const audioBase64 = encodeFloat32ToWavBase64(merged, 16000);
    ws.send(
      JSON.stringify({
        type: "room:speak_audio",
        audioBase64,
        mimeType: "audio/wav",
        voiceName: "Kore",
      })
    );
    return true;
  };

  const startMicCapture = async () => {
    setErrorMsg(null);
    const currentRoom = roomRef.current;
    const ws = wsRef.current;
    if (!currentRoom || !ws || ws.readyState !== WebSocket.OPEN) return;

    if (currentRoom.mode === "dialogue") {
      if (
        currentRoom.floorHolderId &&
        currentRoom.floorHolderId !== selfIdRef.current
      ) {
        setErrorMsg(
          `${currentRoom.floorHolderName ?? "Another person"} is speaking right now.`
        );
        return;
      }
      ws.send(JSON.stringify({ type: "floor:claim" }));
    }

    try {
      preRollRef.current = [];
      turnChunksRef.current = [];
      speechActiveRef.current = false;

      const capture = await startNoiseReducedCapture({
        deviceId: selectedDeviceId || undefined,
        noiseReduction,
        onAudioFrame: (frame) => {
          if (isPlayingAudioRef.current) return;

          const now = Date.now();
          if (!speechActiveRef.current) {
            preRollRef.current.push(frame.processed);
            if (preRollRef.current.length > 3) {
              preRollRef.current.shift();
            }
            if (frame.gateOpen) {
              speechActiveRef.current = true;
              speechStartRef.current = now;
              lastSpeechRef.current = now;
              turnChunksRef.current = [...preRollRef.current];
              preRollRef.current = [];
              setHasBufferedSpeech(true);
            }
          } else {
            turnChunksRef.current.push(frame.processed);
            if (frame.gateOpen) {
              lastSpeechRef.current = now;
            }
            const silenceMs = now - lastSpeechRef.current;
            const totalMs = now - speechStartRef.current;
            if (silenceMs >= SILENCE_FLUSH_MS || totalMs >= MAX_TURN_MS) {
              const sent = sendTurnToRoom(false);
              if (roomRef.current?.mode === "dialogue") {
                // Stop mic without prematurely releasing floor if a turn was sent to server
                if (sent) {
                  if (rafRef.current !== null) {
                    cancelAnimationFrame(rafRef.current);
                    rafRef.current = null;
                  }
                  captureRef.current?.stop();
                  captureRef.current = null;
                  preRollRef.current = [];
                  turnChunksRef.current = [];
                  speechActiveRef.current = false;
                  setHasBufferedSpeech(false);
                  setIsCapturingMic(false);
                  drawIdleRoomWaveform();
                } else {
                  stopMicCapture(false);
                }
              }
            }
          }
        },
      });
      captureRef.current = capture;
      setIsCapturingMic(true);
      void listAudioInputDevices().then(setAudioInputs);
      if (canvasRef.current) {
        drawWaveform();
      }
    } catch (err) {
      if (currentRoom.mode === "dialogue") {
        ws.send(JSON.stringify({ type: "floor:release" }));
      }
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Could not access microphone for group room."
      );
    }
  };

  const connectToRoom = (params: {
    roomCode: string;
    name: string;
    role: ParticipantRole;
    lang: LangCode;
    isHost: boolean;
  }) => {
    intentionalLeaveRef.current = false;
    lastRoomParamsRef.current = params;
    setErrorMsg(null);
    setSavedNotice(false);

    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }

    const wsProtocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const query = new URLSearchParams({
      room: params.roomCode,
      name: params.name,
      role: params.role,
      lang: params.lang,
      host: params.isHost ? "1" : "0",
    });

    const ws = new WebSocket(
      `${wsProtocol}//${window.location.host}/api/room-ws?${query.toString()}`
    );
    wsRef.current = ws;

    ws.onopen = () => {
      setWsConnected(true);
      setErrorMsg(null);
      if (pingIntervalRef.current !== null) {
        window.clearInterval(pingIntervalRef.current);
      }
      pingIntervalRef.current = window.setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "ping" }));
        }
      }, 20000);
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data as string) as {
          type?: string;
          selfId?: string;
          room?: RoomSnapshot;
          message?: RoomMessage;
          audioByLang?: Record<string, string>;
          speakerName?: string;
          sourceLang?: LangCode;
          error?: string;
        };

        if (msg.type === "room:init" && msg.room && msg.selfId) {
          setSelfId(msg.selfId);
          setRoom(msg.room);
          const me = msg.room.participants.find((p) => p.id === msg.selfId);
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
          setRoom(msg.room);
          if (
            msg.room.mode === "dialogue" &&
            isCapturingMicRef.current &&
            msg.room.floorHolderId &&
            msg.room.floorHolderId !== selfIdRef.current
          ) {
            stopMicCapture(false);
          }
        } else if (msg.type === "room:translating") {
          setTranslatingNotice(
            `Translating ${msg.speakerName ?? "speaker"} (${LANGUAGES[msg.sourceLang ?? "km"].name})...`
          );
        } else if (msg.type === "room:translating_done") {
          setTranslatingNotice(null);
        } else if (msg.type === "room:message" && msg.message) {
          setTranslatingNotice(null);
          const incoming = msg.message;
          setRoom((prev) => {
            if (msg.room) return msg.room;
            if (!prev) return prev;
            return {
              ...prev,
              messages: mergeRoomMessages(prev.messages, incoming),
            };
          });

          const myLang = myLanguageRef.current;
          if (
            incoming.speakerId !== selfIdRef.current &&
            incoming.sourceLang !== myLang &&
            msg.audioByLang?.[myLang]
          ) {
            enqueueAudio(msg.audioByLang[myLang]);
          }
        } else if (msg.type === "room:error") {
          setErrorMsg(
            (msg as unknown as { message?: string }).message ??
              "Room action failed."
          );
          setTranslatingNotice(null);
        }
      } catch {
        // Ignore malformed packets
      }
    };

    ws.onerror = () => {
      setWsConnected(false);
      setErrorMsg("Room connection interrupted. Tap Reconnect below to rejoin.");
    };

    ws.onclose = () => {
      setWsConnected(false);
      if (pingIntervalRef.current !== null) {
        window.clearInterval(pingIntervalRef.current);
        pingIntervalRef.current = null;
      }
      if (!intentionalLeaveRef.current) {
        stopMicCapture(false);
      }
    };
  };

  useEffect(() => {
    return () => {
      intentionalLeaveRef.current = true;
      stopAllRoomAudio();
      stopMicCapture(false);
      if (pingIntervalRef.current !== null) {
        window.clearInterval(pingIntervalRef.current);
      }
      wsRef.current?.close();
    };
  }, []);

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
        body: JSON.stringify({
          mode: createMode,
          pairId: effectivePairId,
          hostLanguage: effectiveHostLang,
          languages: roomLanguages,
          glossary: createGlossary,
        }),
      });
      const data = (await res.json()) as {
        roomCode?: string;
        room?: RoomSnapshot;
        error?: string;
      };
      if (!res.ok || !data.roomCode) {
        throw new Error(data.error ?? "Could not create room.");
      }

      connectToRoom({
        roomCode: data.roomCode,
        name: hostName.trim() || "Main Speaker",
        role: "speaker",
        lang: effectiveHostLang,
        isHost: true,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to create room.");
    } finally {
      setIsBusy(false);
    }
  };

  const handleJoinRoom = async () => {
    const cleanCode = normalizeRoomCode(joinCode);
    if (!cleanCode) {
      setErrorMsg("Enter a valid Room Code (for example, MK-48A2).");
      return;
    }
    setErrorMsg(null);
    setIsBusy(true);
    try {
      const res = await fetch(`/api/rooms/${encodeURIComponent(cleanCode)}`);
      const data = (await res.json()) as {
        room?: RoomSnapshot;
        error?: string;
      };
      if (!res.ok || !data.room) {
        throw new Error(data.error ?? `Room "${cleanCode}" was not found.`);
      }

      const targetRoom = data.room;
      const roomLangs = getRoomLanguages(targetRoom);
      let chosenLang: LangCode = joinLang;
      if (targetRoom.mode === "dialogue") {
        if (!roomLangs.includes(chosenLang)) {
          chosenLang =
            roomLangs.find((code) => code !== targetRoom.hostLanguage) ??
            roomLangs[0];
        }
      } else {
        const allowed = getAllowedTargetLanguages(
          targetRoom.hostLanguage,
          roomLangs
        );
        if (!allowed.includes(chosenLang)) {
          chosenLang = allowed[0] ?? targetRoom.hostLanguage;
        }
      }

      connectToRoom({
        roomCode: targetRoom.roomCode,
        name: joinName.trim() || "Guest",
        role: targetRoom.mode === "broadcast" ? "listener" : "speaker",
        lang: chosenLang,
        isHost: false,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to join room.");
    } finally {
      setIsBusy(false);
    }
  };

  const handleLeaveRoom = () => {
    intentionalLeaveRef.current = true;
    lastRoomParamsRef.current = null;
    stopAllRoomAudio();
    stopMicCapture(false);
    wsRef.current?.close();
    wsRef.current = null;
    setRoom(null);
    setSelfId(null);
    setWsConnected(false);
    setTranslatingNotice(null);
  };

  const handleReconnect = () => {
    if (lastRoomParamsRef.current) {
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

  const handleSendQuickText = () => {
    const trimmed = quickText.trim();
    if (!trimmed || wsRef.current?.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(
      JSON.stringify({
        type: "room:speak_text",
        text: trimmed,
        voiceName: "Kore",
      })
    );
    setQuickText("");
  };

  const handleToggleMute = () => {
    setIsOutputMuted((prev) => {
      const next = !prev;
      if (next) {
        stopAllRoomAudio();
      }
      return next;
    });
  };

  const handleCopyInviteLink = async () => {
    if (!room) return;
    const shareUrl = `${window.location.origin}/?room=${room.roomCode}`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      // Fallback ignored
    }
  };

  const handleSaveRoomTranscript = () => {
    if (!room || room.messages.length === 0) return;
    const [a, b] = getDialogueLanguages(room.pairId);
    const segments = room.messages.map((m) => {
      const allTranslations = Object.values(m.translations);
      const primary =
        m.translations[myLanguage] ??
        allTranslations[0];
      const combinedText =
        allTranslations.length > 1
          ? allTranslations
              .map((tr) => `[${LANGUAGES[tr.targetLang].name}] ${tr.translatedText}`)
              .join(" | ")
          : primary?.translatedText ?? m.sourceText;

      return {
        id: m.id,
        offsetSeconds: m.offsetSeconds,
        sourceLang: m.sourceLang,
        targetLang: primary?.targetLang ?? (m.sourceLang === a ? b : a),
        sourceText: `${m.speakerName}: ${m.sourceText}`,
        translatedText: combinedText,
        phoneticGuide: primary?.phoneticGuide,
      };
    });
    const lastOffset = room.messages[room.messages.length - 1]?.offsetSeconds ?? 60;
    onSaveSession({
      id: `room-${room.roomCode}-${Date.now()}`,
      title: `Room ${room.roomCode} (${room.mode === "broadcast" ? "Broadcast" : "Group Dialogue"})`,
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
    if (room.mode === "dialogue") {
      return roomLanguages;
    }
    return getAllowedTargetLanguages(room.hostLanguage, roomLanguages);
  }, [room, roomLanguages]);

  const broadcastTargetsText = useMemo(
    () =>
      getAllowedTargetLanguages(createHostLang)
        .map((c) => LANGUAGES[c].name)
        .join(", "),
    [createHostLang]
  );

  // ============================================================
  // Lobby View (Start or Join a Room)
  // ============================================================
  if (!room) {
    return (
      <div className="space-y-6">
        <div className="surface-card rounded-3xl p-6 sm:p-8">
          <h1 className="font-editorial text-3xl text-[#181613] sm:text-4xl">
            Connect multiple phones in one live room
          </h1>
          <p className="mt-2 max-w-2xl text-base leading-relaxed text-[#524E46]">
            One speaker can talk while up to 10 family members or colleagues listen in their own language on earbuds, or everyone can take turns speaking.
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
            aria-label="Join an existing room"
            className={`surface-card min-w-0 flex flex-col justify-between rounded-3xl p-6 sm:p-7 ${
              initialRoomCode ? "ring-2 ring-[#0D5C4B]/35" : ""
            }`}
          >
            <div className="space-y-5">
              <div>
                <span className="inline-block rounded-full bg-[#FAF8F4] px-3 py-1 text-xs font-semibold uppercase tracking-wider text-[#0D5C4B] border border-[#181613]/[0.06]">
                  For Listeners &amp; Guests
                </span>
                <h2 className="mt-2.5 text-2xl font-bold text-[#181613]">
                  Join a Room with Code
                </h2>
                <p className="mt-1 text-base text-[#524E46]">
                  Type the short code from the speaker&apos;s screen.
                </p>
              </div>

              <div>
                <label
                  htmlFor="join-room-code"
                  className="block text-sm font-semibold text-[#181613]"
                >
                  Room Code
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
                    Your Name
                  </label>
                  <input
                    id="join-name-input"
                    type="text"
                    value={joinName}
                    onChange={(e) => setJoinName(e.target.value)}
                    placeholder="Your name"
                    className="mt-2 min-h-[50px] w-full rounded-2xl border border-[#181613]/15 bg-white px-4 py-2.5 text-base text-[#181613] placeholder:text-[#6E685E] focus:border-[#0D5C4B] focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="join-lang-select"
                    className="block text-sm font-semibold text-[#181613]"
                  >
                    Language You Want to Hear
                  </label>
                  <div className="relative mt-2">
                    <select
                      id="join-lang-select"
                      value={joinLang}
                      onChange={(e) => setJoinLang(e.target.value as LangCode)}
                      className="min-h-[50px] w-full appearance-none rounded-2xl border border-[#181613]/15 bg-white py-2.5 pl-4 pr-10 text-base font-medium text-[#181613] focus:border-[#0D5C4B] focus:outline-none"
                    >
                      <option value="km">Khmer (ភាសាខ្មែរ)</option>
                      <option value="vi">Vietnamese (Tiếng Việt)</option>
                      <option value="zh">Chinese (中文)</option>
                      <option value="en">English</option>
                    </select>
                    <ChevronDown
                      className="pointer-events-none absolute top-1/2 right-4 h-4 w-4 -translate-y-1/2 text-[#524E46]"
                      aria-hidden="true"
                    />
                  </div>
                </div>
              </div>

              <p className="rounded-2xl bg-[#FAF8F4] px-4 py-3 text-sm leading-relaxed text-[#524E46] border border-[#181613]/[0.05]">
                Tip: Wear earphones if you are sitting in the same room so voices stay crisp and clear.
              </p>
            </div>

            <div className="mt-6 pt-2">
              <motion.button
                type="button"
                whileTap={{ scale: 0.98 }}
                disabled={isBusy}
                onClick={() => void handleJoinRoom()}
                className="inline-flex min-h-[58px] w-full items-center justify-center gap-2 rounded-2xl bg-[#181613] px-6 py-3.5 text-lg font-semibold text-white shadow-sm transition-colors hover:bg-[#2F2B25] disabled:opacity-60"
              >
                {isBusy ? "Joining..." : "Join Room"}
              </motion.button>
            </div>
          </section>

          {/* Start a New Room */}
          <section
            aria-label="Create a multi-device room"
            className="surface-card min-w-0 flex flex-col justify-between rounded-3xl p-6 sm:p-7"
          >
            <div className="space-y-5">
              <div>
                <span className="inline-block rounded-full bg-[#E8F3EF] px-3 py-1 text-xs font-semibold uppercase tracking-wider text-[#0D5C4B]">
                  For Host / Main Speaker
                </span>
                <h2 className="mt-2.5 text-2xl font-bold text-[#181613]">
                  Start a New Room
                </h2>
                <p className="mt-1 text-base text-[#524E46]">
                  Create a room and share the code or link with everyone.
                </p>
              </div>

              <div>
                <span className="block text-sm font-semibold text-[#181613]">
                  How will you use this room?
                </span>
                <div
                  role="group"
                  aria-label="Room mode"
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
                      <Radio className="h-4 w-4 text-[#0D5C4B]" aria-hidden="true" />
                      <span>1 Speaker → Group</span>
                    </div>
                    <p className="mt-1 text-sm text-[#524E46]">
                      You speak; up to 10 people listen in their chosen language.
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
                      <Users className="h-4 w-4 text-[#0D5C4B]" aria-hidden="true" />
                      <span>Group Discussion</span>
                    </div>
                    <p className="mt-1 text-sm text-[#524E46]">
                      Everyone takes turns speaking across 2–4 languages.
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
                    Your Name
                  </label>
                  <input
                    id="host-name-input"
                    type="text"
                    value={hostName}
                    onChange={(e) => setHostName(e.target.value)}
                    placeholder="Main Speaker"
                    className="mt-2 min-h-[50px] w-full rounded-2xl border border-[#181613]/15 bg-white px-4 py-2.5 text-base text-[#181613] placeholder:text-[#6E685E] focus:border-[#0D5C4B] focus:outline-none"
                  />
                </div>

                {createMode === "broadcast" ? (
                  <div>
                    <label
                      htmlFor="host-lang-select"
                      className="block text-sm font-semibold text-[#181613]"
                    >
                      Language You Speak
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
                        <option value="km">Khmer (ភាសាខ្មែរ)</option>
                        <option value="vi">Vietnamese (Tiếng Việt)</option>
                        <option value="zh">Chinese (中文)</option>
                        <option value="en">English</option>
                      </select>
                      <ChevronDown
                        className="pointer-events-none absolute top-1/2 right-4 h-4 w-4 -translate-y-1/2 text-[#524E46]"
                        aria-hidden="true"
                      />
                    </div>
                    <p className="mt-1.5 text-xs font-medium text-[#635D54]">
                      Listeners can hear in: {broadcastTargetsText}
                    </p>
                  </div>
                ) : (
                  <>
                    <div>
                      <span className="block text-sm font-semibold text-[#181613]">
                        Languages in This Room (2–4)
                      </span>
                      <div
                        role="group"
                        aria-label="Languages in this room"
                        className="mt-2 flex flex-wrap gap-2"
                      >
                        {ALL_ROOM_LANGUAGES.map((code) => {
                          const isSelected = createDialogueLangs.includes(code);
                          const theme = LANGUAGE_THEME[code];
                          const meta = LANGUAGES[code];
                          const label =
                            meta.nativeName !== meta.name
                              ? `${meta.name} · ${meta.nativeName}`
                              : meta.name;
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
                        Select 2 to 4 languages — everyone hears translations in their own language.
                      </p>
                    </div>

                    <div>
                      <label
                        htmlFor="dialogue-host-lang-select"
                        className="block text-sm font-semibold text-[#181613]"
                      >
                        Your Language (Host)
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
                              {LANGUAGES[code].nativeName !==
                              LANGUAGES[code].name
                                ? `${LANGUAGES[code].name} (${LANGUAGES[code].nativeName})`
                                : LANGUAGES[code].name}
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
                  Special Names or Words (Optional)
                </label>
                <input
                  id="room-glossary-input"
                  type="text"
                  value={createGlossary}
                  onChange={(e) => setCreateGlossary(e.target.value)}
                  placeholder="e.g., Phnom Penh, Bavet, Dr. Sok"
                  className="mt-2 min-h-[48px] w-full rounded-2xl border border-[#181613]/15 bg-white px-4 py-2.5 text-base text-[#181613] placeholder:text-[#6E685E] focus:border-[#0D5C4B] focus:outline-none"
                />
                <p className="mt-1 text-xs text-[#635D54]">
                  Add people, clinics, or places so names translate accurately.
                </p>
              </div>
            </div>

            <div className="mt-6 pt-2">
              <motion.button
                type="button"
                whileTap={{ scale: 0.98 }}
                disabled={isBusy}
                onClick={() => void handleCreateRoom()}
                className="inline-flex min-h-[58px] w-full items-center justify-center gap-2 rounded-2xl bg-[#0D5C4B] px-6 py-3.5 text-lg font-semibold text-white shadow-md transition-colors hover:bg-[#094538] disabled:opacity-60"
              >
                {isBusy ? (
                  <>
                    <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
                    <span>Starting room...</span>
                  </>
                ) : (
                  "Start New Room"
                )}
              </motion.button>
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
        aria-label="Active room header"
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
                ? `${room.participants.length} ${room.participants.length === 1 ? "person" : "people"} connected`
                : "Disconnected"}
            </span>
          </div>
          <p className="text-base text-[#524E46]">
            {room.mode === "broadcast"
              ? `Speaker speaks ${LANGUAGES[room.hostLanguage].name}. Share this code so others can listen.`
              : `${roomLanguages.length}-language group discussion — tap to speak in your language.`}
          </p>
          <div
            aria-label="Active room languages"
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
                  <span>{LANGUAGES[code].name}</span>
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
              className="inline-flex min-h-[48px] items-center gap-2 rounded-2xl bg-[#B45309] px-4 py-2.5 text-sm font-semibold text-white whitespace-nowrap hover:bg-[#92400E]"
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              <span>Reconnect</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => void handleCopyInviteLink()}
            className="inline-flex min-h-[48px] items-center gap-2 rounded-2xl bg-[#0D5C4B] px-5 py-2.5 text-sm font-semibold text-white whitespace-nowrap transition-colors hover:bg-[#094538]"
          >
            {copiedLink ? (
              <>
                <Check className="h-4 w-4" aria-hidden="true" />
                <span>Invite Link Copied</span>
              </>
            ) : (
              <>
                <Copy className="h-4 w-4" aria-hidden="true" />
                <span>Copy Invite Link</span>
              </>
            )}
          </button>

          <button
            type="button"
            disabled={room.messages.length === 0}
            onClick={handleSaveRoomTranscript}
            className="inline-flex min-h-[48px] items-center gap-2 rounded-2xl border border-[#181613]/12 bg-white px-4 py-2.5 text-sm font-semibold text-[#181613] whitespace-nowrap hover:bg-[#F6F3EC] disabled:opacity-40"
          >
            <Save className="h-4 w-4 text-[#0D5C4B]" aria-hidden="true" />
            <span>{savedNotice ? "Saved" : "Save Notes"}</span>
          </button>

          <button
            type="button"
            onClick={handleLeaveRoom}
            className="inline-flex min-h-[48px] items-center gap-2 rounded-2xl border border-red-200 bg-red-50/70 px-4 py-2.5 text-sm font-semibold text-[#C92A2A] whitespace-nowrap hover:bg-red-100/70"
          >
            <LogOut className="h-4 w-4" aria-hidden="true" />
            <span>Leave</span>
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
            aria-label="Room audio controls"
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
                          ? "Speaker Microphone"
                          : `Speaking in ${LANGUAGES[myLanguage].name}`}
                      </span>
                    </>
                  ) : (
                    <>
                      <Headphones className="h-5 w-5 shrink-0 text-[#0D5C4B]" aria-hidden="true" />
                      <span>Listening in {LANGUAGES[myLanguage].name}</span>
                    </>
                  )}
                </div>
                <p className="text-base text-[#524E46]">
                  {translatingNotice
                    ? translatingNotice
                    : floorTakenByOther
                      ? `${room.floorHolderName} is speaking now — please wait.`
                      : canSpeak
                        ? "Tap the green button, speak clearly, and pause briefly after each sentence."
                        : "Translated voice and big text captions appear automatically."}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 sm:flex-nowrap shrink-0">
                {canSpeak && (
                  <>
                    {!isCapturingMic ? (
                      <motion.button
                        type="button"
                        whileTap={{ scale: 0.98 }}
                        disabled={floorTakenByOther || !wsConnected}
                        onClick={() => void startMicCapture()}
                        className="inline-flex min-h-[56px] items-center gap-2.5 rounded-2xl bg-[#0D5C4B] px-6 py-3.5 text-base font-semibold text-white shadow-sm whitespace-nowrap transition-colors hover:bg-[#094538] disabled:opacity-45"
                      >
                        <Mic className="h-5 w-5" aria-hidden="true" />
                        <span>
                          {room.mode === "broadcast"
                            ? "Start Speaking"
                            : "Tap to Speak"}
                        </span>
                      </motion.button>
                    ) : (
                      <>
                        <motion.button
                          type="button"
                          whileTap={{ scale: 0.98 }}
                          disabled={!hasBufferedSpeech}
                          onClick={() => {
                            const sent = sendTurnToRoom(true);
                            if (sent && room.mode === "dialogue") {
                              if (rafRef.current !== null) {
                                cancelAnimationFrame(rafRef.current);
                                rafRef.current = null;
                              }
                              captureRef.current?.stop();
                              captureRef.current = null;
                              preRollRef.current = [];
                              turnChunksRef.current = [];
                              speechActiveRef.current = false;
                              setHasBufferedSpeech(false);
                              setIsCapturingMic(false);
                              drawIdleRoomWaveform();
                            }
                          }}
                          className="inline-flex min-h-[56px] items-center gap-2 rounded-2xl bg-[#0D5C4B] px-5 py-3.5 text-base font-semibold text-white whitespace-nowrap hover:bg-[#094538] disabled:opacity-45"
                        >
                          <Send className="h-4 w-4" aria-hidden="true" />
                          <span>Send Now</span>
                        </motion.button>
                        <motion.button
                          type="button"
                          whileTap={{ scale: 0.98 }}
                          onClick={() => stopMicCapture(true)}
                          className="inline-flex min-h-[56px] items-center gap-2 rounded-2xl bg-[#C92A2A] px-5 py-3.5 text-base font-semibold text-white whitespace-nowrap hover:bg-[#A61E1E]"
                        >
                          <Square className="h-4 w-4 fill-current" aria-hidden="true" />
                          <span>Stop Mic</span>
                        </motion.button>
                      </>
                    )}
                  </>
                )}

                <button
                  type="button"
                  onClick={handleToggleMute}
                  className="inline-flex min-h-[56px] items-center gap-2 rounded-2xl border border-[#181613]/12 bg-white px-4 py-3.5 text-base font-semibold text-[#181613] whitespace-nowrap hover:bg-[#F6F3EC]"
                >
                  {isOutputMuted ? (
                    <>
                      <VolumeX className="h-5 w-5 text-[#635D54]" aria-hidden="true" />
                      <span>Muted</span>
                    </>
                  ) : (
                    <>
                      <Volume2 className="h-5 w-5 text-[#0D5C4B]" aria-hidden="true" />
                      <span>Sound On</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Language Selector + Settings Toggle */}
            <div className="mt-5 flex flex-col gap-4 border-t border-[#181613]/[0.07] pt-5 sm:flex-row sm:items-end sm:justify-between">
              <div className="w-full sm:max-w-sm">
                {room.mode === "broadcast" && myRole === "speaker" ? (
                  <div>
                    <span className="block text-sm font-semibold text-[#181613]">
                      Speaking Language
                    </span>
                    <div className="mt-1.5 flex min-h-[48px] flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#181613]/10 bg-[#FAF8F4] px-4 py-2.5">
                      <span className="text-base font-semibold text-[#181613]">
                        {LANGUAGES[myLanguage].name}{" "}
                        <span className="font-normal text-[#524E46]">
                          ({LANGUAGES[myLanguage].nativeName})
                        </span>
                      </span>
                      <span className="rounded-full bg-[#E8F3EF] px-2.5 py-0.5 text-xs font-semibold text-[#0D5C4B]">
                        Locked for room
                      </span>
                    </div>
                  </div>
                ) : (
                  <div>
                    <label
                      htmlFor="room-my-language"
                      className="block text-sm font-semibold text-[#181613]"
                    >
                      My Language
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
                            {LANGUAGES[code].name} ({LANGUAGES[code].nativeName})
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
                  className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-full border border-[#181613]/10 bg-[#FAF8F4] px-4 py-2 text-sm font-semibold text-[#3A3731] whitespace-nowrap shrink-0 transition-colors hover:bg-[#EFECE4]"
                >
                  <SlidersHorizontal className="h-4 w-4 text-[#0D5C4B]" aria-hidden="true" />
                  <span>Mic &amp; Noise Settings</span>
                  <ChevronDown
                    className={`h-4 w-4 transition-transform ${showRoomSettings ? "rotate-180" : ""}`}
                    aria-hidden="true"
                  />
                </button>
              )}
            </div>

            {canSpeak && (
              <AnimatePresence initial={false}>
                {showRoomSettings && (
                  <motion.div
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
                          Microphone
                        </label>
                        <div className="relative mt-1.5">
                          <select
                            id="room-mic-select"
                            disabled={isCapturingMic}
                            value={selectedDeviceId}
                            onChange={(e) => setSelectedDeviceId(e.target.value)}
                            className="min-h-[44px] w-full appearance-none rounded-xl border border-[#181613]/12 bg-white py-2 pl-3.5 pr-9 text-sm font-medium text-[#181613] focus:border-[#0D5C4B] focus:outline-none disabled:opacity-60"
                          >
                            <option value="">Default Microphone</option>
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
                          Noise Filter
                        </span>
                        <div
                          role="group"
                          aria-label="Room noise reduction"
                          className="mt-1.5 flex items-center gap-1 rounded-xl bg-white p-1 border border-[#181613]/[0.07]"
                        >
                          {NOISE_OPTIONS.map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              aria-pressed={noiseReduction === opt.id}
                              onClick={() => setNoiseReduction(opt.id)}
                              className={`flex-1 min-h-[38px] rounded-lg px-2 py-1 text-sm font-semibold transition-colors ${
                                noiseReduction === opt.id
                                  ? "bg-[#0D5C4B] text-white"
                                  : "text-[#524E46] hover:text-[#181613]"
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="md:col-span-2 xl:col-span-1">
                        <span className="block text-sm font-semibold text-[#181613]">
                          Mic Level
                        </span>
                        <div className="mt-1.5 flex min-h-[44px] items-center gap-2.5 rounded-xl border border-[#181613]/10 bg-white px-3 py-1.5">
                          <span
                            className={`shrink-0 text-xs font-semibold ${
                              isCapturingMic ? "text-[#0D5C4B]" : "text-[#635D54]"
                            }`}
                          >
                            {isCapturingMic ? "Live" : "Idle"}
                          </span>
                          <canvas
                            ref={canvasRef}
                            width={180}
                            height={26}
                            aria-label="Room microphone level"
                            className="h-6 flex-1 min-w-0"
                          />
                        </div>
                      </div>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            )}

            {canSpeak && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleSendQuickText();
                }}
                className="mt-4 flex flex-col gap-2.5 border-t border-[#181613]/[0.07] pt-4 sm:flex-row sm:items-center"
              >
                <input
                  type="text"
                  disabled={floorTakenByOther || !wsConnected}
                  aria-label="Send typed message to room"
                  value={quickText}
                  onChange={(e) => setQuickText(e.target.value)}
                  placeholder={`Type a ${LANGUAGES[myLanguage].name} message...`}
                  className="min-h-[48px] flex-1 rounded-2xl border border-[#181613]/15 bg-[#FAF8F4] px-4 py-2.5 text-base text-[#181613] placeholder:text-[#6E685E] focus:border-[#0D5C4B] focus:bg-white focus:outline-none disabled:opacity-50"
                />
                <button
                  type="submit"
                  disabled={!quickText.trim() || !wsConnected || floorTakenByOther}
                  className="min-h-[48px] rounded-2xl border border-[#181613]/12 bg-white px-6 py-2.5 text-base font-semibold text-[#181613] whitespace-nowrap transition-colors hover:bg-[#F6F3EC] disabled:opacity-40"
                >
                  Send Text
                </button>
              </form>
            )}
          </section>

          {/* Live Room Conversation */}
          <section
            aria-label="Live room transcript"
            className="surface-card rounded-3xl overflow-hidden"
          >
            <div className="flex items-center justify-between border-b border-[#181613]/[0.07] px-6 py-4">
              <h2 className="text-lg font-bold text-[#181613]">
                Room Conversation{" "}
                <span className="ml-1.5 rounded-full bg-[#F6F3EC] px-3 py-0.5 font-mono text-sm font-medium text-[#524E46] tabular-nums">
                  {room.messages.length}
                </span>
              </h2>
              {translatingNotice && (
                <span className="inline-flex items-center gap-2 text-sm font-semibold text-[#0D5C4B]">
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <span>Translating...</span>
                </span>
              )}
            </div>

            <div className="min-h-[260px] divide-y divide-[#181613]/[0.06]">
              {room.messages.length === 0 ? (
                <div className="px-6 py-14 text-center">
                  <p className="font-editorial text-2xl text-[#181613]">
                    Room {room.roomCode} is ready
                  </p>
                  <p className="mx-auto mt-2 max-w-md text-base text-[#524E46]">
                    Share the Invite Link with your group. Spoken translations will appear here in large text and play aloud.
                  </p>
                </div>
              ) : (
                room.messages.map((m) => {
                  const translationList = Object.values(m.translations);
                  const myTranslation = m.translations[myLanguage];
                  const fallbackTranslation = translationList[0];
                  const activeTranslation = myTranslation ?? fallbackTranslation;
                  const showAllTranslations =
                    (m.speakerId === selfId ||
                      (myRole === "speaker" && room.mode === "broadcast")) &&
                    translationList.length > 0;
                  const showTranslationCard =
                    m.sourceLang !== myLanguage && Boolean(activeTranslation);
                  const sourceTheme = LANGUAGE_THEME[m.sourceLang];

                  return (
                    <motion.div
                      key={m.id}
                      initial={{ opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.2 }}
                      className="space-y-3 p-6"
                    >
                      <div className="flex flex-wrap items-center gap-2 text-sm text-[#635D54]">
                        <span className="font-mono tabular-nums">
                          {formatClock(m.offsetSeconds)}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-semibold text-[#181613]">
                          {m.speakerName}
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
                          <span>{LANGUAGES[m.sourceLang].name}</span>
                        </span>
                      </div>
                      <p
                        lang={m.sourceLang}
                        className="break-words text-lg leading-[1.5] text-[#3A3731]"
                      >
                        {m.sourceText}
                      </p>
                      {showAllTranslations ? (
                        <div className="space-y-2.5 rounded-2xl border border-[#181613]/[0.08] bg-[#FAF8F4] p-4">
                          {translationList.map((tr) => {
                            const trTheme = LANGUAGE_THEME[tr.targetLang];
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
                                  <span>{LANGUAGES[tr.targetLang].name}</span>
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
                                LANGUAGE_THEME[activeTranslation.targetLang]
                                  .ink,
                            }}
                          >
                            <span
                              aria-hidden="true"
                              className="h-2 w-2 shrink-0 rounded-full"
                              style={{
                                backgroundColor:
                                  LANGUAGE_THEME[activeTranslation.targetLang]
                                    .field,
                              }}
                            />
                            <span>
                              {LANGUAGES[activeTranslation.targetLang].name}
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
                    </motion.div>
                  );
                })
              )}
            </div>
          </section>
        </div>

        {/* Right 4 Columns: People in Room */}
        <aside
          aria-label="Connected devices"
          className="surface-card h-fit min-w-0 rounded-3xl overflow-hidden lg:col-span-4"
        >
          <div className="border-b border-[#181613]/[0.07] px-6 py-4">
            <h2 className="text-lg font-bold text-[#181613]">
              People in Room ({room.participants.length})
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
                      {p.name} {isMe ? "(You)" : ""}
                    </p>
                    {hasFloor && (
                      <span className="shrink-0 rounded-full bg-[#E8F3EF] px-2.5 py-0.5 text-xs font-semibold text-[#0D5C4B]">
                        Speaking
                      </span>
                    )}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-sm text-[#524E46]">
                    <span>{p.role === "speaker" ? "Speaker" : "Listener"}</span>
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
                      <span>{LANGUAGES[p.language].name}</span>
                    </span>
                    {p.isHost && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>Host</span>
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
