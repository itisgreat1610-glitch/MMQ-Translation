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
} from "lucide-react";
import {
  LANGUAGE_PAIRS,
  LANGUAGES,
  type LangCode,
  type PairId,
} from "../utils/languagePairs";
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
  getAllowedTargetLanguages,
  getDialogueLanguages,
  mergeRoomMessages,
  normalizeRoomCode,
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
}

const NOISE_OPTIONS: { id: NoiseReductionLevel; label: string }[] = [
  { id: "off", label: "Off" },
  { id: "balanced", label: "Balanced" },
  { id: "strong", label: "Strong" },
];

const SILENCE_FLUSH_MS = 1150;
const MAX_TURN_MS = 14000;
const MIN_TURN_SAMPLES = 16000 * 0.4;

export function GroupRoomView({
  initialRoomCode = "",
  onSaveSession,
}: GroupRoomViewProps) {
  // Lobby state
  const [createMode, setCreateMode] = useState<RoomMode>("broadcast");
  const [createPairId, setCreatePairId] = useState<PairId>("km-zh");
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

  const wsRef = useRef<WebSocket | null>(null);
  const captureRef = useRef<NoiseReducedCapture | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const pingIntervalRef = useRef<number | null>(null);
  const audioQueueRef = useRef<string[]>([]);
  const isPlayingAudioRef = useRef(false);

  // Synced refs for WebSocket & audio callbacks
  const selfIdRef = useRef<string | null>(null);
  const myLanguageRef = useRef<LangCode>(myLanguage);
  const isOutputMutedRef = useRef(isOutputMuted);
  const roomRef = useRef<RoomSnapshot | null>(room);
  const preRollRef = useRef<Float32Array[]>([]);
  const turnChunksRef = useRef<Float32Array[]>([]);
  const speechActiveRef = useRef(false);
  const speechStartRef = useRef(0);
  const lastSpeechRef = useRef(0);

  useEffect(() => {
    void listAudioInputDevices().then(setAudioInputs);
  }, []);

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
    captureRef.current?.setNoiseReduction(noiseReduction);
  }, [noiseReduction]);

  useEffect(() => {
    if (!room || isCapturingMic) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const width = canvas.width;
    const height = canvas.height;
    ctx.clearRect(0, 0, width, height);
    const barCount = 36;
    const gap = 3;
    const barWidth = Math.max(2, (width - gap * (barCount - 1)) / barCount);
    ctx.fillStyle = "#CBD5E1";
    for (let i = 0; i < barCount; i++) {
      const barH = 3;
      const x = i * (barWidth + gap);
      const y = (height - barH) / 2;
      ctx.fillRect(x, y, barWidth, barH);
    }
  }, [room, isCapturingMic]);

  const playNextQueuedAudio = () => {
    if (isPlayingAudioRef.current || isOutputMutedRef.current) return;
    const nextBase64 = audioQueueRef.current.shift();
    if (!nextBase64) return;
    isPlayingAudioRef.current = true;
    const audio = new Audio(`data:audio/wav;base64,${nextBase64}`);
    const finish = () => {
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
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const width = canvas.width;
    const height = canvas.height;
    ctx.clearRect(0, 0, width, height);

    const analyser = captureRef.current?.analyser;
    const barCount = 40;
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
      levels = Array.from({ length: barCount }, () => 0.06);
    }

    for (let i = 0; i < barCount; i++) {
      const level = Math.max(0.06, levels[i] ?? 0.06);
      const barH = Math.max(3, Math.round(level * (height - 8)));
      const x = i * (barWidth + gap);
      const y = (height - barH) / 2;
      ctx.fillStyle = level > 0.14 ? "#0F766E" : "#CBD5E1";
      ctx.fillRect(x, y, barWidth, barH);
    }

    rafRef.current = requestAnimationFrame(drawWaveform);
  };

  const stopMicCapture = (sendRemaining = false) => {
    if (sendRemaining && turnChunksRef.current.length > 0) {
      sendTurnToRoom(true);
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

    if (
      roomRef.current?.mode === "dialogue" &&
      wsRef.current?.readyState === WebSocket.OPEN
    ) {
      wsRef.current.send(JSON.stringify({ type: "floor:release" }));
    }
  };

  const sendTurnToRoom = (force = false) => {
    const chunks = turnChunksRef.current;
    if (chunks.length === 0) return;

    const merged = concatFloat32Arrays(chunks);
    turnChunksRef.current = [];
    speechActiveRef.current = false;
    setHasBufferedSpeech(false);

    if (!force && merged.length < MIN_TURN_SAMPLES) return;

    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;

    const audioBase64 = encodeFloat32ToWavBase64(merged, 16000);
    ws.send(
      JSON.stringify({
        type: "room:speak_audio",
        audioBase64,
        mimeType: "audio/wav",
        voiceName: "Kore",
      })
    );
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
          `${currentRoom.floorHolderName ?? "Another participant"} currently has the mic.`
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
          // Do not capture while our own earbuds/speakers are playing another person's reply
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
              sendTurnToRoom(false);
              // In 2-language dialogue mode, auto-release floor after delivering a turn so the partner can reply immediately
              if (roomRef.current?.mode === "dialogue") {
                stopMicCapture(false);
              }
            }
          }
        },
      });
      captureRef.current = capture;
      setIsCapturingMic(true);
      void listAudioInputDevices().then(setAudioInputs);
      drawWaveform();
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
          }
        } else if (msg.type === "room:state" && msg.room) {
          setRoom(msg.room);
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

          // Play translated audio ONLY for listeners / opposite-language participants (never echo to speaker!)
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

    ws.onclose = () => {
      setWsConnected(false);
      if (pingIntervalRef.current !== null) {
        window.clearInterval(pingIntervalRef.current);
        pingIntervalRef.current = null;
      }
    };
  };

  useEffect(() => {
    return () => {
      stopMicCapture(false);
      if (pingIntervalRef.current !== null) {
        window.clearInterval(pingIntervalRef.current);
      }
      wsRef.current?.close();
    };
  }, []);

  const handleCreateRoom = async () => {
    setErrorMsg(null);
    setIsBusy(true);
    try {
      const res = await fetch("/api/rooms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: createMode,
          pairId: createPairId,
          hostLanguage:
            createMode === "broadcast"
              ? createHostLang
              : getDialogueLanguages(createPairId)[0],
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

      const [langA] = getDialogueLanguages(createPairId);
      const startLang = createMode === "broadcast" ? createHostLang : langA;
      connectToRoom({
        roomCode: data.roomCode,
        name: hostName.trim() || "Main Speaker",
        role: "speaker",
        lang: startLang,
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
      let chosenLang: LangCode = joinLang;
      if (targetRoom.mode === "dialogue") {
        const [a, b] = getDialogueLanguages(targetRoom.pairId);
        if (chosenLang !== a && chosenLang !== b) {
          chosenLang = b;
        }
      } else {
        const allowed = getAllowedTargetLanguages(targetRoom.hostLanguage);
        if (
          chosenLang !== targetRoom.hostLanguage &&
          !allowed.includes(chosenLang)
        ) {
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
    stopMicCapture(false);
    wsRef.current?.close();
    wsRef.current = null;
    setRoom(null);
    setSelfId(null);
    setWsConnected(false);
    setTranslatingNotice(null);
    audioQueueRef.current = [];
  };

  const handleChangeMyLanguage = (lang: LangCode) => {
    setMyLanguage(lang);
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
      const firstTranslation =
        m.translations[myLanguage] ?? Object.values(m.translations)[0];
      return {
        id: m.id,
        offsetSeconds: m.offsetSeconds,
        sourceLang: m.sourceLang,
        targetLang: firstTranslation?.targetLang ?? (m.sourceLang === a ? b : a),
        sourceText: `${m.speakerName}: ${m.sourceText}`,
        translatedText: firstTranslation?.translatedText ?? m.sourceText,
        phoneticGuide: firstTranslation?.phoneticGuide,
      };
    });
    const lastOffset = room.messages[room.messages.length - 1]?.offsetSeconds ?? 60;
    onSaveSession({
      id: `room-${room.roomCode}-${Date.now()}`,
      title: `Room ${room.roomCode} (${room.mode === "broadcast" ? "Broadcast" : "Group Dialogue"})`,
      mode: "live",
      pairId: room.pairId,
      sourceLang: a,
      targetLang: b,
      createdAt: new Date(room.createdAt).toISOString(),
      durationSeconds: Math.max(60, lastOffset),
      segments,
    });
    setSavedNotice(true);
  };

  const selectableRoomLanguages = useMemo(() => {
    if (!room) return [];
    if (room.mode === "dialogue") {
      return getDialogueLanguages(room.pairId);
    }
    return [room.hostLanguage, ...getAllowedTargetLanguages(room.hostLanguage)];
  }, [room]);

  // ============================================================
  // Lobby View (Create or Join Multi-Device Room)
  // ============================================================
  if (!room) {
    return (
      <div className="mx-auto w-full max-w-6xl space-y-6 p-5 lg:p-6">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold text-slate-900">
            Multi-Device Translation Rooms (5–10 Devices)
          </h2>
          <p className="max-w-3xl text-sm text-slate-600">
            Connect multiple phones or laptops into one live room. Broadcast one Bluetooth speaker microphone to up to 10 listener earbuds, or run a two-language group meeting with turn-taking floor lock.
          </p>
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
          >
            <AlertCircle
              className="mt-0.5 h-4 w-4 shrink-0 text-[#DC2626]"
              aria-hidden="true"
            />
            <span>{errorMsg}</span>
          </div>
        )}

        <div className="grid grid-cols-1 items-stretch gap-5 lg:grid-cols-2">
          {/* Create Room Card */}
          <section
            aria-label="Create a multi-device room"
            className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5"
          >
            <div className="space-y-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Host a New Room
                </h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  Start a room and share the 6-character code or link with your group.
                </p>
              </div>

              <div>
                <span className="block text-xs font-medium text-slate-700">
                  Meeting topology
                </span>
                <div
                  role="group"
                  aria-label="Room mode"
                  className="mt-1.5 grid grid-cols-1 gap-2 sm:grid-cols-2"
                >
                  <button
                    type="button"
                    aria-pressed={createMode === "broadcast"}
                    onClick={() => setCreateMode("broadcast")}
                    className={`rounded-lg border p-3 text-left transition-colors ${
                      createMode === "broadcast"
                        ? "border-[#0F766E] bg-[#0F766E]/[0.04]"
                        : "border-slate-200 bg-white hover:bg-slate-50"
                    }`}
                  >
                    <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
                      <Radio className="h-3.5 w-3.5 text-[#0F766E]" aria-hidden="true" />
                      1 Speaker → Listeners
                    </div>
                    <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
                      Bluetooth mic on host; 5–10 phones hear direct voice in their chosen language.
                    </p>
                  </button>

                  <button
                    type="button"
                    aria-pressed={createMode === "dialogue"}
                    onClick={() => setCreateMode("dialogue")}
                    className={`rounded-lg border p-3 text-left transition-colors ${
                      createMode === "dialogue"
                        ? "border-[#0F766E] bg-[#0F766E]/[0.04]"
                        : "border-slate-200 bg-white hover:bg-slate-50"
                    }`}
                  >
                    <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
                      <Users className="h-3.5 w-3.5 text-[#0F766E]" aria-hidden="true" />
                      2-Language Dialogue
                    </div>
                    <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
                      Group takes turns speaking across 2 languages with single-speaker floor lock.
                    </p>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="host-name-input"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Your display name
                  </label>
                  <input
                    id="host-name-input"
                    type="text"
                    value={hostName}
                    onChange={(e) => setHostName(e.target.value)}
                    placeholder="Main Speaker"
                    className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900 focus:border-[#0F766E] focus:outline-none"
                  />
                </div>

                {createMode === "broadcast" ? (
                  <div>
                    <label
                      htmlFor="host-lang-select"
                      className="block text-xs font-medium text-slate-700"
                    >
                      Main speaker language
                    </label>
                    <select
                      id="host-lang-select"
                      value={createHostLang}
                      onChange={(e) =>
                        setCreateHostLang(e.target.value as LangCode)
                      }
                      className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-[#0F766E] focus:outline-none"
                    >
                      <option value="km">Khmer (ភាសាខ្មែរ) → VI / EN / ZH</option>
                      <option value="vi">Vietnamese (Tiếng Việt) → KM</option>
                      <option value="zh">Chinese (中文) → KM / EN</option>
                      <option value="en">English → KM / ZH</option>
                    </select>
                  </div>
                ) : (
                  <div>
                    <label
                      htmlFor="dialogue-pair-select"
                      className="block text-xs font-medium text-slate-700"
                    >
                      Dialogue language pair
                    </label>
                    <select
                      id="dialogue-pair-select"
                      value={createPairId}
                      onChange={(e) => setCreatePairId(e.target.value as PairId)}
                      className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-[#0F766E] focus:outline-none"
                    >
                      {LANGUAGE_PAIRS.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              <div>
                <label
                  htmlFor="room-glossary-input"
                  className="block text-xs font-medium text-slate-700"
                >
                  Shared meeting glossary (optional)
                </label>
                <input
                  id="room-glossary-input"
                  type="text"
                  value={createGlossary}
                  onChange={(e) => setCreateGlossary(e.target.value)}
                  placeholder="e.g., Sihanoukville, Bavet, Container #12"
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#0F766E] focus:outline-none"
                />
              </div>
            </div>

            <div className="mt-5 border-t border-slate-100 pt-4">
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleCreateRoom()}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#0F766E] px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#0D625B] disabled:opacity-60"
              >
                {isBusy ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    Creating room...
                  </>
                ) : (
                  "Create & Enter Room"
                )}
              </button>
            </div>
          </section>

          {/* Join Room Card */}
          <section
            aria-label="Join an existing room"
            className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5"
          >
            <div className="space-y-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Join Existing Room
                </h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  Enter the Room Code from the host device to listen or take turns speaking.
                </p>
              </div>

              <div>
                <label
                  htmlFor="join-room-code"
                  className="block text-xs font-medium text-slate-700"
                >
                  Room Code
                </label>
                <input
                  id="join-room-code"
                  type="text"
                  value={joinCode}
                  onChange={(e) => setJoinCode(normalizeRoomCode(e.target.value))}
                  placeholder="MK-48A2"
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm uppercase tracking-wider text-slate-900 placeholder:text-slate-400 focus:border-[#0F766E] focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="join-name-input"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Your name
                  </label>
                  <input
                    id="join-name-input"
                    type="text"
                    value={joinName}
                    onChange={(e) => setJoinName(e.target.value)}
                    placeholder="Listener 1"
                    className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900 focus:border-[#0F766E] focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="join-lang-select"
                    className="block text-xs font-medium text-slate-700"
                  >
                    My language (earbuds)
                  </label>
                  <select
                    id="join-lang-select"
                    value={joinLang}
                    onChange={(e) => setJoinLang(e.target.value as LangCode)}
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-[#0F766E] focus:outline-none"
                  >
                    <option value="km">Khmer (ភាសាខ្មែរ)</option>
                    <option value="vi">Vietnamese (Tiếng Việt)</option>
                    <option value="zh">Chinese (中文)</option>
                    <option value="en">English</option>
                  </select>
                </div>
              </div>

              <p className="rounded-lg border border-slate-100 bg-slate-50 px-3.5 py-2.5 text-xs leading-relaxed text-slate-600">
                Wear earbuds when joining from the same physical room so translated audio plays cleanly without triggering nearby microphones.
              </p>
            </div>

            <div className="mt-5 border-t border-slate-100 pt-4">
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleJoinRoom()}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-900 transition-colors hover:bg-slate-50 disabled:opacity-60"
              >
                Join Room
              </button>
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
    <div className="mx-auto w-full max-w-6xl space-y-5 p-5 lg:p-6">
      {/* Room Header Bar */}
      <section
        aria-label="Active room header"
        className="flex flex-col gap-4 rounded-xl border border-slate-200 bg-white p-5 lg:flex-row lg:items-center lg:justify-between"
      >
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="font-mono text-lg font-semibold tracking-wider text-slate-900">
              {room.roomCode}
            </span>
            <span className="text-xs text-slate-500">
              · {room.mode === "broadcast" ? "Broadcast (1 Speaker → Listeners)" : "2-Language Group Dialogue"}
            </span>
            <span className="text-xs font-medium text-[#16A34A]">
              · {wsConnected ? `${room.participants.length} connected` : "Reconnecting..."}
            </span>
          </div>
          <p className="text-xs text-slate-500">
            {room.mode === "broadcast"
              ? `Main speaker speaks ${LANGUAGES[room.hostLanguage].name}. Server translates once per active listener language.`
              : `Pair: ${LANGUAGE_PAIRS.find((p) => p.id === room.pairId)?.label}. Only one speaker holds the mic at a time.`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleCopyInviteLink()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 whitespace-nowrap hover:bg-slate-50"
          >
            {copiedLink ? (
              <>
                <Check className="h-3.5 w-3.5 text-[#16A34A]" aria-hidden="true" />
                Link Copied
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                Copy Join Link
              </>
            )}
          </button>

          <button
            type="button"
            disabled={room.messages.length === 0}
            onClick={handleSaveRoomTranscript}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 whitespace-nowrap hover:bg-slate-50 disabled:opacity-40"
          >
            <Save className="h-3.5 w-3.5" aria-hidden="true" />
            {savedNotice ? "Saved" : "Save Transcript"}
          </button>

          <button
            type="button"
            onClick={handleLeaveRoom}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-[#DC2626] whitespace-nowrap hover:bg-red-50"
          >
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            Leave
          </button>
        </div>
      </section>

      {errorMsg && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          <AlertCircle
            className="mt-0.5 h-4 w-4 shrink-0 text-[#DC2626]"
            aria-hidden="true"
          />
          <span>{errorMsg}</span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left 8 Columns: Controls + Transcript */}
        <div className="space-y-5 lg:col-span-8">
          {/* Audio / Speaking Controls */}
          <section
            aria-label="Room audio controls"
            className="rounded-xl border border-slate-200 bg-white p-5"
          >
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                  {canSpeak ? (
                    <>
                      <Mic className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
                      <span>
                        {room.mode === "broadcast"
                          ? "Speaker Broadcast Microphone"
                          : `Speaking as ${LANGUAGES[myLanguage].name}`}
                      </span>
                    </>
                  ) : (
                    <>
                      <Headphones className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
                      <span>Listener Earbuds Mode</span>
                    </>
                  )}
                </div>
                <p className="text-xs text-slate-500">
                  {translatingNotice
                    ? translatingNotice
                    : floorTakenByOther
                      ? `${room.floorHolderName} currently holds the microphone...`
                      : canSpeak
                        ? room.mode === "broadcast"
                          ? "Speak into your Bluetooth mic; pause briefly after each phrase to broadcast."
                          : "Take the mic when it is your turn; it releases automatically when you finish."
                        : `Listening live in ${LANGUAGES[myLanguage].name}. Switch hearing language anytime.`}
                </p>
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-2">
                {canSpeak && (
                  <>
                    {!isCapturingMic ? (
                      <button
                        type="button"
                        disabled={floorTakenByOther || !wsConnected}
                        onClick={() => void startMicCapture()}
                        className="inline-flex items-center gap-2 rounded-lg bg-[#0F766E] px-4 py-2.5 text-xs font-medium text-white whitespace-nowrap transition-colors hover:bg-[#0D625B] disabled:opacity-40"
                      >
                        <Mic className="h-3.5 w-3.5" aria-hidden="true" />
                        {room.mode === "broadcast"
                          ? "Start Broadcasting"
                          : "Take Mic & Speak"}
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          disabled={!hasBufferedSpeech}
                          onClick={() => sendTurnToRoom(true)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F766E] px-3.5 py-2.5 text-xs font-medium text-white whitespace-nowrap hover:bg-[#0D625B] disabled:opacity-40"
                        >
                          <Send className="h-3.5 w-3.5" aria-hidden="true" />
                          Send Phrase
                        </button>
                        <button
                          type="button"
                          onClick={() => stopMicCapture(true)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[#DC2626] px-3.5 py-2.5 text-xs font-medium text-white whitespace-nowrap hover:bg-red-700"
                        >
                          <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                          Stop Mic
                        </button>
                      </>
                    )}
                  </>
                )}

                <button
                  type="button"
                  onClick={() => setIsOutputMuted((m) => !m)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-xs font-medium text-slate-700 whitespace-nowrap hover:bg-slate-50"
                >
                  {isOutputMuted ? (
                    <>
                      <VolumeX className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                      Audio Muted
                    </>
                  ) : (
                    <>
                      <Volume2 className="h-3.5 w-3.5 text-slate-700" aria-hidden="true" />
                      Audio On
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Language Channel + Noise Reduction + Bluetooth Mic */}
            <div className="mt-4 grid grid-cols-1 gap-4 border-t border-slate-100 pt-4 sm:grid-cols-3">
              {/* My Language Switcher */}
              <div>
                <label
                  htmlFor="room-my-language"
                  className="block text-xs font-medium text-slate-600"
                >
                  {room.mode === "broadcast" && myRole === "speaker"
                    ? "Broadcasting Language"
                    : "My Language"}
                </label>
                <select
                  id="room-my-language"
                  disabled={room.mode === "broadcast" && myRole === "speaker"}
                  value={myLanguage}
                  onChange={(e) =>
                    handleChangeMyLanguage(e.target.value as LangCode)
                  }
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-[#0F766E] focus:outline-none disabled:bg-slate-50"
                >
                  {selectableRoomLanguages.map((code) => (
                    <option key={code} value={code}>
                      {LANGUAGES[code].name} ({LANGUAGES[code].nativeName})
                    </option>
                  ))}
                </select>
              </div>

              {canSpeak && (
                <>
                  <div>
                    <label
                      htmlFor="room-mic-select"
                      className="block text-xs font-medium text-slate-600"
                    >
                      Bluetooth / Mic Input
                    </label>
                    <select
                      id="room-mic-select"
                      disabled={isCapturingMic}
                      value={selectedDeviceId}
                      onChange={(e) => setSelectedDeviceId(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-[#0F766E] focus:outline-none disabled:bg-slate-50"
                    >
                      <option value="">System default mic</option>
                      {audioInputs.map((d) => (
                        <option key={d.deviceId} value={d.deviceId}>
                          {d.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <span className="block text-xs font-medium text-slate-600">
                      Noise Reduction
                    </span>
                    <div
                      role="group"
                      aria-label="Room noise reduction"
                      className="mt-1 flex items-center gap-1 rounded-lg bg-slate-100 p-0.5"
                    >
                      {NOISE_OPTIONS.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          aria-pressed={noiseReduction === opt.id}
                          onClick={() => setNoiseReduction(opt.id)}
                          className={`flex-1 rounded-md px-2 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                            noiseReduction === opt.id
                              ? "bg-white text-slate-900 shadow-xs"
                              : "text-slate-600 hover:text-slate-900"
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}
            </div>

            {canSpeak && (
              <div className="mt-4 flex flex-col gap-3 border-t border-slate-100 pt-4 sm:flex-row sm:items-center">
                <div className="flex items-center justify-center rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 sm:w-52">
                  <canvas
                    ref={canvasRef}
                    width={190}
                    height={28}
                    aria-label="Room microphone level"
                    className="h-7 w-full"
                  />
                </div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleSendQuickText();
                  }}
                  className="flex flex-1 items-center gap-2"
                >
                  <input
                    type="text"
                    aria-label="Send typed announcement to room"
                    value={quickText}
                    onChange={(e) => setQuickText(e.target.value)}
                    placeholder={`Type a quick ${LANGUAGES[myLanguage].name} message to broadcast...`}
                    className="flex-1 rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#0F766E] focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={!quickText.trim() || !wsConnected}
                    className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 whitespace-nowrap hover:bg-slate-50 disabled:opacity-40"
                  >
                    Send
                  </button>
                </form>
              </div>
            )}
          </section>

          {/* Live Room Transcript */}
          <section
            aria-label="Live room transcript"
            className="rounded-xl border border-slate-200 bg-white"
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <h3 className="text-sm font-semibold text-slate-900">
                Room Feed{" "}
                <span className="font-normal text-slate-500 tabular-nums">
                  · {room.messages.length}{" "}
                  {room.messages.length === 1 ? "turn" : "turns"}
                </span>
              </h3>
              {translatingNotice && (
                <span className="inline-flex items-center gap-1.5 text-xs text-[#0F766E]">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  Translating
                </span>
              )}
            </div>

            <div className="min-h-[260px] divide-y divide-slate-100">
              {room.messages.length === 0 ? (
                <div className="px-6 py-14 text-center">
                  <p className="text-sm font-medium text-slate-900">
                    Room {room.roomCode} is live and ready
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    Share the Join Link with up to 10 devices. Spoken turns and translated voice will appear here in real time.
                  </p>
                </div>
              ) : (
                room.messages.map((m) => {
                  const preferredTranslation =
                    m.translations[myLanguage] ?? Object.values(m.translations)[0];
                  return (
                    <div key={m.id} className="space-y-2 px-5 py-4">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                        <span className="font-mono tabular-nums">
                          {formatClock(m.offsetSeconds)}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-medium text-slate-700">
                          {m.speakerName}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{LANGUAGES[m.sourceLang].name}</span>
                      </div>
                      <p className="text-sm leading-relaxed text-slate-700">
                        {m.sourceText}
                      </p>
                      {myRole === "speaker" && room.mode === "broadcast" ? (
                        <div className="space-y-1.5 border-t border-slate-100 pt-2">
                          {Object.values(m.translations).map((tr) => (
                            <div key={tr.targetLang}>
                              <span className="text-xs font-medium text-[#0F766E]">
                                {LANGUAGES[tr.targetLang].name}:{" "}
                              </span>
                              <span className="text-sm font-medium text-slate-900">
                                {tr.translatedText}
                              </span>
                            </div>
                          ))}
                        </div>
                      ) : preferredTranslation ? (
                        <div className="border-t border-slate-100 pt-2">
                          <p className="text-sm font-medium leading-relaxed text-slate-900">
                            {preferredTranslation.translatedText}
                          </p>
                          {preferredTranslation.phoneticGuide && (
                            <p className="mt-0.5 text-xs text-slate-500">
                              {preferredTranslation.phoneticGuide}
                            </p>
                          )}
                        </div>
                      ) : null}
                    </div>
                  );
                })
              )}
            </div>
          </section>
        </div>

        {/* Right 4 Columns: Connected Devices Presence List */}
        <aside
          aria-label="Connected devices"
          className="rounded-xl border border-slate-200 bg-white lg:col-span-4"
        >
          <div className="border-b border-slate-100 px-5 py-3.5">
            <h3 className="text-sm font-semibold text-slate-900">
              Connected Devices ({room.participants.length})
            </h3>
          </div>
          <ul className="divide-y divide-slate-100">
            {room.participants.map((p) => {
              const isMe = p.id === selfId;
              const hasFloor = room.floorHolderId === p.id;
              return (
                <li key={p.id} className="px-5 py-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="truncate text-sm font-medium text-slate-900">
                      {p.name} {isMe ? "(You)" : ""}
                    </p>
                    {hasFloor && (
                      <span className="text-xs font-medium text-[#0F766E]">
                        Speaking
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-xs text-slate-500">
                    {p.role === "speaker" ? "Speaker" : "Listener"} ·{" "}
                    {LANGUAGES[p.language].name}
                    {p.isHost ? " · Host" : ""}
                  </p>
                </li>
              );
            })}
          </ul>
        </aside>
      </div>
    </div>
  );
}
