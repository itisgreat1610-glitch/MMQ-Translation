import "dotenv/config";
import http from "node:http";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import express from "express";
import { WebSocketServer, WebSocket } from "ws";
import {
  GoogleGenAI,
  Modality,
  ThinkingLevel,
  Type,
  type LiveServerMessage,
} from "@google/genai";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT ?? 3000);
const IS_PROD =
  process.env.NODE_ENV === "production" ||
  path.basename(__filename) === "server.js";

const API_KEY_MISSING_MSG =
  "GEMINI_API_KEY is not configured yet. Add your Gemini API key in your host Environment settings (or .env locally) and restart the server.";

function hasConfiguredApiKey(): boolean {
  const key = process.env.GEMINI_API_KEY?.trim() ?? "";
  return key.length > 0 && key !== "MY_GEMINI_API_KEY";
}

const USER_AGENT_HEADERS = {
  "User-Agent": "aistudio-build",
};

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: USER_AGENT_HEADERS,
  },
});

const liveAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: "v1beta",
  httpOptions: {
    headers: USER_AGENT_HEADERS,
  },
});

const ttsAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: "v1beta",
  httpOptions: {
    headers: USER_AGENT_HEADERS,
  },
});

type LangCode = "km" | "vi" | "en" | "zh";
type PairId = "km-vi" | "km-en" | "km-zh" | "zh-en";
type RoomMode = "broadcast" | "dialogue";
type ParticipantRole = "speaker" | "listener";

const LANGUAGE_LABELS: Record<LangCode, string> = {
  km: "Khmer (Cambodian, ភាសាខ្មែរ)",
  vi: "Vietnamese (Tiếng Việt)",
  en: "English",
  zh: "Chinese (Mandarin, Simplified 中文)",
};

const TTS_STYLES: Record<LangCode, string> = {
  km: "Clear, natural Cambodian Khmer interpreter voice with steady articulation",
  vi: "Clear, natural Vietnamese interpreter voice with accurate tones",
  zh: "Clear, standard Mandarin Chinese interpreter voice",
  en: "Clear, articulate English interpreter voice",
};

const PAIR_LANGUAGES: Record<PairId, [LangCode, LangCode]> = {
  "km-vi": ["km", "vi"],
  "km-en": ["km", "en"],
  "km-zh": ["km", "zh"],
  "zh-en": ["zh", "en"],
};

const ALLOWED_DIRECTIONS = new Set([
  "km->vi",
  "vi->km",
  "km->en",
  "en->km",
  "km->zh",
  "zh->km",
  "zh->en",
  "en->zh",
]);

const ALLOWED_VOICES = new Set([
  "mirror",
  "Kore",
  "Puck",
  "Zephyr",
  "Charon",
  "Fenrir",
]);

const ALL_ROOM_LANGS: LangCode[] = ["km", "vi", "zh", "en"];

function isValidLang(val: unknown): val is LangCode {
  return val === "km" || val === "vi" || val === "en" || val === "zh";
}

function normalizeRoomLanguages(
  raw: unknown,
  requiredLang: LangCode,
  fallback: LangCode[] = ALL_ROOM_LANGS
): LangCode[] {
  const unique = new Set<LangCode>();
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (isValidLang(item)) unique.add(item);
    }
  }
  if (unique.size < 2) {
    for (const code of fallback) unique.add(code);
  }
  if (!unique.has(requiredLang)) {
    return [requiredLang, ...Array.from(unique)];
  }
  return Array.from(unique);
}

function isValidPairId(val: unknown): val is PairId {
  return val === "km-vi" || val === "km-en" || val === "km-zh" || val === "zh-en";
}

function resolveBroadcastPair(hostLang: LangCode, requestedPairId: unknown): PairId {
  if (isValidPairId(requestedPairId)) {
    const [a, b] = PAIR_LANGUAGES[requestedPairId];
    if (a === hostLang || b === hostLang) {
      return requestedPairId;
    }
  }
  if (hostLang === "vi") return "km-vi";
  if (hostLang === "en") return "km-en";
  if (hostLang === "zh") return "km-zh";
  return "km-vi";
}

function extractErrorMessage(err: unknown): { status: number; message: string } {
  if (err && typeof err === "object") {
    const anyErr = err as { status?: number; message?: string };
    const rawMsg = anyErr.message ?? "Upstream translation service error.";
    let status =
      typeof anyErr.status === "number" && anyErr.status >= 400 && anyErr.status < 600
        ? anyErr.status
        : 500;
    if (rawMsg.includes("API_KEY_INVALID") || status === 403) {
      return {
        status: 403,
        message: "API authentication failed. Check GEMINI_API_KEY in Settings > Secrets.",
      };
    }
    if (rawMsg.includes("RESOURCE_EXHAUSTED") || status === 429) {
      return {
        status: 429,
        message: "Rate limit reached. Please retry shortly or upgrade your API quota.",
      };
    }
    if (
      status === 500 &&
      (rawMsg.includes("503") || rawMsg.includes("UNAVAILABLE") || rawMsg.includes("overloaded"))
    ) {
      status = 503;
    }
    return { status, message: rawMsg };
  }
  return { status: 500, message: "Unexpected server error." };
}

function sendJson(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function isRetryableError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const anyErr = err as { status?: number; message?: string };
  if (anyErr.status === 503 || anyErr.status === 500 || anyErr.status === 429) {
    return true;
  }
  const msg = anyErr.message ?? "";
  return (
    msg.includes("503") ||
    msg.includes("UNAVAILABLE") ||
    msg.includes("overloaded") ||
    msg.includes("RESOURCE_EXHAUSTED")
  );
}

async function withRetry<T>(fn: () => Promise<T>, maxAttempts = 3): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt === maxAttempts || !isRetryableError(err)) {
        throw err;
      }
      const delayMs = 600 * Math.pow(2, attempt - 1);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastErr;
}

async function synthesizeSpeechWav(
  text: string,
  targetLang: LangCode,
  voiceName: string
): Promise<{ audioBase64: string; voiceName: string }> {
  const safeVoice =
    typeof voiceName === "string" && ALLOWED_VOICES.has(voiceName) && voiceName !== "mirror"
      ? voiceName
      : "Kore";

  const response = await withRetry(() =>
    ttsAi.models.generateContent({
      model: "gemini-3.8-flash-lite-tts",
      contents: [
        {
          role: "user",
          parts: [
            {
              text: text.trim().slice(0, 2000),
              speechMetadata: {
                style: TTS_STYLES[targetLang] ?? TTS_STYLES.en,
              },
            },
          ],
        },
      ],
      config: {
        responseModalities: ["AUDIO"],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: safeVoice },
          },
        },
      },
    })
  );

  const base64Audio =
    response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;

  if (!base64Audio) {
    throw new Error("Speech model did not return audio.");
  }

  return { audioBase64: base64Audio, voiceName: safeVoice };
}

interface MultiTargetTranslationResult {
  hasSpeech: boolean;
  sourceTranscript: string;
  translations: Record<
    string,
    { targetLang: LangCode; translatedText: string; phoneticGuide?: string }
  >;
}

/**
 * Transcribes spoken audio (with Cambodian Khmer km-KH acoustic guidance) and translates
 * into 1..3 target languages in a single Gemini 4 Hydrogen call so broadcasting to
 * 5-10 listeners costs only 1 transcription pass.
 */
async function translateAudioMultiTarget(params: {
  audioBase64?: string;
  mimeType?: string;
  textInput?: string;
  sourceLang: LangCode;
  targetLangs: LangCode[];
  glossary?: string;
}): Promise<MultiTargetTranslationResult> {
  const { audioBase64, mimeType = "audio/wav", textInput, sourceLang, targetLangs, glossary = "" } =
    params;

  const validTargets = Array.from(
    new Set(targetLangs.filter((t) => isValidLang(t) && t !== sourceLang))
  );
  if (validTargets.length === 0) {
    return { hasSpeech: false, sourceTranscript: "", translations: {} };
  }

  const sourceName = LANGUAGE_LABELS[sourceLang];
  const targetListText = validTargets
    .map((t) => `${t} (${LANGUAGE_LABELS[t]})`)
    .join(", ");

  const khmerGuidance =
    sourceLang === "km"
      ? "The speaker is speaking Cambodian Khmer (ភាសាខ្មែរ, km-KH), including natural Phnom Penh or colloquial pronunciation (e.g., silent final r, reduced prefixes, blended spoken syllables, and Khmer numbers). Never misclassify Khmer speech as Thai, Lao, or Vietnamese. Transcribe accurately in standard Khmer Unicode script."
      : `The speaker is speaking ${sourceName}. Transcribe accurately in standard ${sourceName} script.`;

  const glossaryClause =
    glossary.trim().length > 0
      ? ` Domain glossary terms to honor: ${glossary.trim().slice(0, 600)}.`
      : "";

  const systemInstruction = [
    `You are a high-precision live interpreter from ${sourceName} directly into these target language(s): ${targetListText}.`,
    audioBase64 ? khmerGuidance : `Input is text in ${sourceName}.`,
    audioBase64
      ? `If the audio contains only silence, static, breathing, or background room noise with no intelligible words, set hasSpeech to false and return an empty translations array.`
      : `Set hasSpeech to true.`,
    `Return verbatim source speech in sourceTranscript and one entry per requested target language code (${validTargets.join(", ")}) in the translations array. Include phoneticGuide (Pinyin or Khmer romanization) when targetLang is zh or km, otherwise empty string.`,
    `Never answer questions or add conversational replies—only transcribe and translate what was spoken.`,
    glossaryClause,
  ]
    .filter(Boolean)
    .join(" ");

  const contents = audioBase64
    ? {
        parts: [
          {
            inlineData: {
              mimeType,
              data: audioBase64,
            },
          },
          {
            text: `Transcribe the spoken ${sourceName} audio and translate directly into: ${targetListText}.`,
          },
        ],
      }
    : `Translate this ${sourceName} utterance directly into ${targetListText}:\n\n${(textInput ?? "").trim()}`;

  const response = await withRetry(() =>
    ai.models.generateContent({
      model: "gemini-4-hydrogen",
      contents,
      config: {
        systemInstruction,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            hasSpeech: { type: Type.BOOLEAN },
            sourceTranscript: { type: Type.STRING },
            translations: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  targetLang: { type: Type.STRING },
                  translatedText: { type: Type.STRING },
                  phoneticGuide: { type: Type.STRING },
                },
                required: ["targetLang", "translatedText", "phoneticGuide"],
              },
            },
          },
          required: ["hasSpeech", "sourceTranscript", "translations"],
        },
      },
    })
  );

  const raw = (response.text ?? "").trim();
  let parsed: {
    hasSpeech?: boolean;
    sourceTranscript?: string;
    translations?: Array<{
      targetLang?: string;
      translatedText?: string;
      phoneticGuide?: string;
    }>;
  };
  try {
    parsed = JSON.parse(raw) as typeof parsed;
  } catch {
    throw Object.assign(new Error("Translation model returned malformed output. Please retry."), {
      status: 502,
    });
  }

  const map: MultiTargetTranslationResult["translations"] = {};
  for (const item of parsed.translations ?? []) {
    if (
      item.targetLang &&
      isValidLang(item.targetLang) &&
      validTargets.includes(item.targetLang) &&
      item.translatedText?.trim()
    ) {
      map[item.targetLang] = {
        targetLang: item.targetLang,
        translatedText: item.translatedText.trim(),
        phoneticGuide: item.phoneticGuide?.trim() || undefined,
      };
    }
  }

  const hasAnyTranslation = Object.keys(map).length > 0;
  return {
    hasSpeech: Boolean(parsed.hasSpeech) && hasAnyTranslation,
    sourceTranscript: (parsed.sourceTranscript?.trim() || (textInput ?? "").trim()),
    translations: map,
  };
}

// ============================================================
// Multi-Device Room Store (Server-Authoritative State)
// ============================================================

interface RoomClient {
  id: string;
  name: string;
  role: ParticipantRole;
  language: LangCode;
  isHost: boolean;
  ws: WebSocket;
}

interface ServerRoomMessage {
  id: string;
  offsetSeconds: number;
  speakerId: string;
  speakerName: string;
  sourceLang: LangCode;
  sourceText: string;
  translations: Record<
    string,
    { targetLang: LangCode; translatedText: string; phoneticGuide?: string }
  >;
}

interface ServerRoom {
  roomCode: string;
  mode: RoomMode;
  pairId: PairId;
  hostLanguage: LangCode;
  languages: LangCode[];
  glossary: string;
  createdAt: number;
  lastActiveAt: number;
  floorHolderId: string | null;
  clients: Map<string, RoomClient>;
  messages: ServerRoomMessage[];
}

const rooms = new Map<string, ServerRoom>();

function generateUniqueRoomCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  for (let attempt = 0; attempt < 20; attempt++) {
    let suffix = "";
    for (let i = 0; i < 4; i++) {
      suffix += alphabet[crypto.randomInt(0, alphabet.length)];
    }
    const code = `MK-${suffix}`;
    if (!rooms.has(code)) return code;
  }
  return `MK-${Date.now().toString(36).slice(-4).toUpperCase()}`;
}

function serializeRoom(room: ServerRoom) {
  const floorHolder = room.floorHolderId
    ? room.clients.get(room.floorHolderId)
    : undefined;
  return {
    roomCode: room.roomCode,
    mode: room.mode,
    pairId: room.pairId,
    hostLanguage: room.hostLanguage,
    languages: room.languages,
    glossary: room.glossary,
    createdAt: room.createdAt,
    floorHolderId: room.floorHolderId,
    floorHolderName: floorHolder?.name ?? null,
    participants: Array.from(room.clients.values()).map((c) => ({
      id: c.id,
      name: c.name,
      role: c.role,
      language: c.language,
      isHost: c.isHost,
    })),
    messages: room.messages,
  };
}

function broadcastToRoom(room: ServerRoom, payload: Record<string, unknown>): void {
  const encoded = JSON.stringify(payload);
  for (const client of room.clients.values()) {
    if (client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(encoded);
    }
  }
}

// Periodically evict stale empty rooms after 30 minutes
setInterval(() => {
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const [code, room] of rooms.entries()) {
    if (room.clients.size === 0 && room.lastActiveAt < cutoff) {
      rooms.delete(code);
    }
  }
}, 5 * 60 * 1000);

async function startServer(): Promise<void> {
  const app = express();
  app.set("trust proxy", 1);
  app.use(express.json({ limit: "12mb" }));
  app.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (err && typeof err === "object" && "type" in err && (err as { type?: string }).type === "entity.parse.failed") {
      res.status(400).json({ error: "Invalid JSON request body." });
      return;
    }
    next(err);
  });

  app.get("/api/health", (_req, res) => {
    res.json({
      ok: true,
      service: "MMQTranslator",
      mode: IS_PROD ? "production" : "development",
      apiKeyConfigured: hasConfiguredApiKey(),
      supportedDirections: Array.from(ALLOWED_DIRECTIONS),
      activeRooms: rooms.size,
    });
  });

  // Create a multi-device translation room (supports 2–4 languages in Broadcast & Dialogue)
  app.post("/api/rooms", (req, res) => {
    const {
      mode = "broadcast",
      pairId = "km-vi",
      hostLanguage,
      languages,
      glossary = "",
    } = req.body ?? {};

    const safeMode: RoomMode = mode === "dialogue" ? "dialogue" : "broadcast";
    let safePair: PairId = isValidPairId(pairId) ? pairId : "km-vi";
    let safeHostLang: LangCode;
    let safeLanguages: LangCode[];

    if (safeMode === "broadcast") {
      safeHostLang = isValidLang(hostLanguage) ? hostLanguage : PAIR_LANGUAGES[safePair][0];
      safePair = resolveBroadcastPair(safeHostLang, pairId);
      safeLanguages = normalizeRoomLanguages(languages, safeHostLang, ALL_ROOM_LANGS);
    } else {
      const requestedValid: LangCode[] = Array.isArray(languages)
        ? Array.from(new Set(languages.filter(isValidLang)))
        : [];
      const [langA] = PAIR_LANGUAGES[safePair];
      safeHostLang = isValidLang(hostLanguage)
        ? hostLanguage
        : requestedValid[0] ?? langA;
      safeLanguages = normalizeRoomLanguages(
        requestedValid.length >= 2 ? requestedValid : ALL_ROOM_LANGS,
        safeHostLang,
        ALL_ROOM_LANGS
      );
      safePair = resolveBroadcastPair(safeHostLang, safePair);
    }

    const roomCode = generateUniqueRoomCode();
    const now = Date.now();
    const room: ServerRoom = {
      roomCode,
      mode: safeMode,
      pairId: safePair,
      hostLanguage: safeHostLang,
      languages: safeLanguages,
      glossary: typeof glossary === "string" ? glossary.trim().slice(0, 500) : "",
      createdAt: now,
      lastActiveAt: now,
      floorHolderId: null,
      clients: new Map(),
      messages: [],
    };
    rooms.set(roomCode, room);

    res.status(201).json({
      roomCode,
      room: serializeRoom(room),
    });
  });

  // Lookup an existing room before joining
  app.get("/api/rooms/:code", (req, res) => {
    const code = String(req.params.code ?? "")
      .toUpperCase()
      .replace(/[^A-Z0-9-]/g, "");
    const room = rooms.get(code);
    if (!room) {
      res.status(404).json({ error: `Room "${code}" was not found or has ended.` });
      return;
    }
    res.json({ room: serializeRoom(room) });
  });

  app.post("/api/translate", async (req, res) => {
    try {
      if (!hasConfiguredApiKey()) {
        res.status(503).json({ error: API_KEY_MISSING_MSG });
        return;
      }
      const {
        text,
        sourceLang,
        targetLang,
        register = "natural",
        glossary = "",
        includePhonetic = true,
      } = req.body ?? {};

      if (typeof text !== "string" || text.trim().length === 0) {
        res.status(400).json({ error: "Please enter text to translate." });
        return;
      }
      if (text.length > 8000) {
        res.status(400).json({ error: "Text exceeds the 8,000-character direct translation limit." });
        return;
      }
      const directionKey = `${sourceLang}->${targetLang}`;
      if (!ALLOWED_DIRECTIONS.has(directionKey)) {
        res.status(400).json({
          error: `Unsupported translation direction: ${directionKey}. Allowed pairs: Khmer-Vietnamese, Khmer-English, Khmer-Chinese, Chinese-English.`,
        });
        return;
      }

      const sourceName = LANGUAGE_LABELS[sourceLang as LangCode];
      const targetName = LANGUAGE_LABELS[targetLang as LangCode];

      const registerInstruction: Record<string, string> = {
        natural: "Natural, idiomatic spoken and written register.",
        business: "Polite, professional business register appropriate for meetings and trade.",
        medical: "Precise clinical and healthcare terminology.",
        legal: "Formal legal and contractual precision.",
      };

      const glossaryClause =
        typeof glossary === "string" && glossary.trim().length > 0
          ? ` Honor these domain glossary terms strictly: ${glossary.trim().slice(0, 600)}.`
          : "";

      const safeRegister =
        typeof register === "string" && Object.hasOwn(registerInstruction, register)
          ? register
          : "natural";

      const systemInstruction = [
        `You are an expert direct interpreter translating strictly from ${sourceName} to ${targetName}.`,
        `Translate directly without pivoting artifacts, preserving tone, numbers, dates, names, and cultural politeness.`,
        `Register: ${registerInstruction[safeRegister]}`,
        includePhonetic
          ? `Provide a clean phoneticGuide (romanization / Pinyin / pronunciation guide) for the translated text when the target language is Khmer or Chinese, or a concise pronunciation aid otherwise.`
          : `Set phoneticGuide to an empty string.`,
        `Keep registerNotes to one concise sentence (or empty if straightforward) explaining any key nuance or polite form.`,
        glossaryClause,
      ]
        .filter(Boolean)
        .join(" ");

      const response = await withRetry(() =>
        ai.models.generateContent({
          model: "gemini-4-hydrogen",
          contents: text.trim(),
          config: {
            systemInstruction,
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                translatedText: {
                  type: Type.STRING,
                  description: "The direct translation in the target language.",
                },
                phoneticGuide: {
                  type: Type.STRING,
                  description: "Romanization, Pinyin, or pronunciation guide if requested, else empty.",
                },
                registerNotes: {
                  type: Type.STRING,
                  description: "One brief note on politeness or terminology if helpful, else empty.",
                },
              },
              required: ["translatedText", "phoneticGuide", "registerNotes"],
            },
          },
        })
      );

      const raw = (response.text ?? "").trim();
      let parsed: {
        translatedText?: string;
        phoneticGuide?: string;
        registerNotes?: string;
      };
      try {
        parsed = JSON.parse(raw) as typeof parsed;
      } catch {
        res.status(502).json({ error: "Translation model returned malformed output. Please retry." });
        return;
      }

      res.json({
        translatedText: parsed.translatedText ?? "",
        phoneticGuide: includePhonetic ? (parsed.phoneticGuide ?? "") : "",
        registerNotes: parsed.registerNotes ?? "",
        sourceLang,
        targetLang,
        model: "gemini-4-hydrogen",
      });
    } catch (err) {
      const { status, message } = extractErrorMessage(err);
      res.status(status).json({ error: message });
    }
  });

  // High-accuracy spoken turn interpreter (especially tuned for Cambodian Khmer km-KH input)
  app.post("/api/translate-audio", async (req, res) => {
    try {
      if (!hasConfiguredApiKey()) {
        res.status(503).json({ error: API_KEY_MISSING_MSG });
        return;
      }
      const {
        audioBase64,
        mimeType = "audio/wav",
        sourceLang = "km",
        targetLang = "zh",
        glossary = "",
        speakOutput = true,
        voiceName = "Kore",
      } = req.body ?? {};

      if (typeof audioBase64 !== "string" || audioBase64.length < 100) {
        res.status(400).json({ error: "Captured audio clip is empty or too short." });
        return;
      }

      if (typeof mimeType !== "string" || !mimeType.startsWith("audio/")) {
        res.status(400).json({ error: "Invalid audio mimeType." });
        return;
      }

      if (!isValidLang(sourceLang) || !isValidLang(targetLang)) {
        res.status(400).json({ error: "Invalid source or target language code." });
        return;
      }

      const directionKey = `${sourceLang}->${targetLang}`;
      if (!ALLOWED_DIRECTIONS.has(directionKey)) {
        res.status(400).json({ error: `Unsupported translation direction: ${directionKey}.` });
        return;
      }

      const result = await translateAudioMultiTarget({
        audioBase64,
        mimeType,
        sourceLang,
        targetLangs: [targetLang],
        glossary: typeof glossary === "string" ? glossary : "",
      });

      const primary = result.translations[targetLang];
      if (!result.hasSpeech || !primary?.translatedText) {
        res.json({
          hasSpeech: false,
          sourceTranscript: "",
          translatedText: "",
          phoneticGuide: "",
          audioBase64: null,
        });
        return;
      }

      let outputAudioBase64: string | null = null;
      if (speakOutput) {
        try {
          const tts = await synthesizeSpeechWav(
            primary.translatedText,
            targetLang,
            voiceName
          );
          outputAudioBase64 = tts.audioBase64;
        } catch {
          outputAudioBase64 = null;
        }
      }

      res.json({
        hasSpeech: true,
        sourceTranscript: result.sourceTranscript,
        translatedText: primary.translatedText,
        phoneticGuide: primary.phoneticGuide ?? "",
        audioBase64: outputAudioBase64,
        mimeType: outputAudioBase64 ? "audio/wav" : null,
      });
    } catch (err) {
      const { status, message } = extractErrorMessage(err);
      res.status(status).json({ error: message });
    }
  });

  app.post("/api/tts", async (req, res) => {
    try {
      if (!hasConfiguredApiKey()) {
        res.status(503).json({ error: API_KEY_MISSING_MSG });
        return;
      }
      const { text, voiceName = "Kore", targetLang = "en" } = req.body ?? {};
      if (typeof text !== "string" || text.trim().length === 0) {
        res.status(400).json({ error: "Text is required for speech synthesis." });
        return;
      }
      if (!isValidLang(targetLang)) {
        res.status(400).json({ error: "Invalid target language code." });
        return;
      }
      const tts = await synthesizeSpeechWav(text, targetLang, voiceName);
      res.json({
        audioBase64: tts.audioBase64,
        mimeType: "audio/wav",
        voiceName: tts.voiceName,
      });
    } catch (err) {
      const { status, message } = extractErrorMessage(err);
      res.status(status).json({ error: message });
    }
  });

  const server = http.createServer(app);
  const liveWss = new WebSocketServer({ noServer: true });
  const roomWss = new WebSocketServer({ noServer: true });

  server.on("upgrade", (req, socket, head) => {
    try {
      const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
      if (url.pathname === "/api/live-translate") {
        liveWss.handleUpgrade(req, socket, head, (ws) => {
          liveWss.emit("connection", ws, req);
        });
      } else if (url.pathname === "/api/room-ws") {
        roomWss.handleUpgrade(req, socket, head, (ws) => {
          roomWss.emit("connection", ws, req);
        });
      } else {
        socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
        socket.destroy();
      }
    } catch {
      socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      socket.destroy();
    }
  });

  // ============================================================
  // 1-to-1 Instant Stream WebSocket (/api/live-translate)
  // ============================================================
  liveWss.on("connection", async (clientWs, req) => {
    if (!hasConfiguredApiKey()) {
      sendJson(clientWs, {
        type: "error",
        message: API_KEY_MISSING_MSG,
      });
      clientWs.close(1013, "API key not configured");
      return;
    }

    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const sourceLang = url.searchParams.get("sourceLang") ?? "km";
    const targetLang = url.searchParams.get("targetLang") ?? "vi";
    const voiceName = url.searchParams.get("voice") ?? "mirror";
    const glossary = (url.searchParams.get("glossary") ?? "").trim().slice(0, 500);

    const directionKey = `${sourceLang}->${targetLang}`;
    if (!ALLOWED_DIRECTIONS.has(directionKey)) {
      sendJson(clientWs, {
        type: "error",
        message: `Unsupported live translation direction: ${directionKey}.`,
      });
      clientWs.close(1008, "Invalid language direction");
      return;
    }

    let closedByClient = false;
    let activeSession: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;
    let reconnectCount = 0;

    const heartbeat = setInterval(() => {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.ping();
      }
    }, 25000);

    clientWs.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as { type?: string; audio?: string };
        if (msg.type === "ping") {
          sendJson(clientWs, { type: "pong" });
          return;
        }
        if (typeof msg.audio === "string" && activeSession) {
          activeSession.sendRealtimeInput({
            audio: { data: msg.audio, mimeType: "audio/pcm;rate=16000" },
          });
        }
      } catch {
        // Ignore malformed client frames
      }
    });

    clientWs.on("close", () => {
      clearInterval(heartbeat);
      closedByClient = true;
      try {
        activeSession?.close();
      } catch {
        // Ignore close errors
      }
      activeSession = null;
    });

    const connectUpstream = async (): Promise<void> => {
      if (closedByClient || clientWs.readyState !== WebSocket.OPEN) return;

      const sourceName = LANGUAGE_LABELS[sourceLang as LangCode];
      const targetName = LANGUAGE_LABELS[targetLang as LangCode];
      const glossarySuffix = glossary.length > 0 ? ` Glossary terms: ${glossary}.` : "";

      const useKhmerAnchoredLive = sourceLang === "km";
      const selectedModel = useKhmerAnchoredLive
        ? "gemini-4-live"
        : "gemini-4-live-translate";

      const liveConfig: Record<string, unknown> = {
        responseModalities: [Modality.AUDIO],
        inputAudioTranscription: {},
        outputAudioTranscription: {},
      };

      if (useKhmerAnchoredLive) {
        const safeVoice =
          voiceName !== "mirror" && ALLOWED_VOICES.has(voiceName)
            ? voiceName
            : "Kore";
        liveConfig.speechConfig = {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: safeVoice },
          },
        };
        liveConfig.systemInstruction =
          `You are a strict real-time simultaneous interpreter from Cambodian Khmer (ភាសាខ្មែរ, km-KH) directly into ${targetName}. ` +
          `The speaker is speaking Cambodian Khmer (including natural Phnom Penh pronunciation). ` +
          `Listen carefully and immediately speak ONLY the direct, accurate ${targetName} translation of what the speaker said. ` +
          `Never reply conversationally, never greet, never answer questions, and never explain—only interpret.${glossarySuffix}`;
      } else {
        liveConfig.translationConfig = {
          targetLanguageCode: targetLang,
          echoTargetLanguage: false,
        };
        liveConfig.systemInstruction = `Translate spoken ${sourceName} directly into ${targetName}.${glossarySuffix}`;
        if (voiceName !== "mirror" && ALLOWED_VOICES.has(voiceName)) {
          liveConfig.speechConfig = {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName },
            },
          };
        }
      }

      try {
        const session = await liveAi.live.connect({
          model: selectedModel,
          config: liveConfig,
          callbacks: {
            onopen: () => {
              sendJson(clientWs, {
                type: "ready",
                sourceLang,
                targetLang,
                model: selectedModel,
                reconnectCount,
              });
            },
            onmessage: (message: LiveServerMessage) => {
              const content = message.serverContent;
              if (content?.inputTranscription?.text) {
                sendJson(clientWs, {
                  type: "inputTranscript",
                  text: content.inputTranscription.text,
                });
              }
              if (content?.outputTranscription?.text) {
                sendJson(clientWs, {
                  type: "outputTranscript",
                  text: content.outputTranscription.text,
                });
              }
              for (const part of content?.modelTurn?.parts ?? []) {
                if (part.inlineData?.data) {
                  sendJson(clientWs, {
                    type: "audio",
                    data: part.inlineData.data,
                  });
                }
              }
              if (content?.turnComplete) {
                sendJson(clientWs, { type: "turnComplete" });
              }
              if (content?.interrupted) {
                sendJson(clientWs, { type: "interrupted" });
              }
              if (message.goAway) {
                sendJson(clientWs, {
                  type: "reconnecting",
                  reason: "Refreshing upstream live session for uninterrupted 60-minute coverage.",
                });
              }
            },
            onerror: (event: unknown) => {
              const { message } = extractErrorMessage(event);
              sendJson(clientWs, { type: "error", message });
            },
            onclose: () => {
              activeSession = null;
              if (!closedByClient && clientWs.readyState === WebSocket.OPEN) {
                if (reconnectCount < 8) {
                  reconnectCount += 1;
                  sendJson(clientWs, {
                    type: "reconnecting",
                    reason: `Re-establishing live interpreter link (handover #${reconnectCount}).`,
                  });
                  setTimeout(() => {
                    void connectUpstream();
                  }, 400);
                } else {
                  sendJson(clientWs, {
                    type: "error",
                    message: "Live interpreter upstream session ended. Please start again.",
                  });
                  clientWs.close(1011, "Upstream reconnect limit reached");
                }
              }
            },
          },
        });
        if (closedByClient || clientWs.readyState !== WebSocket.OPEN) {
          try {
            session.close();
          } catch {
            // Ignore close errors
          }
          return;
        }
        activeSession = session;
      } catch (err) {
        const { message } = extractErrorMessage(err);
        sendJson(clientWs, { type: "error", message });
        clientWs.close(1011, "Upstream live connection failed");
      }
    };

    await connectUpstream();
  });

  // ============================================================
  // Multi-Device Room WebSocket (/api/room-ws)
  // Supports Scenario 1 (1 Speaker + Bluetooth Mic -> 5-10 Listeners)
  // & Scenario 2 (2-Language Group Dialogue with Floor Lock)
  // ============================================================
  roomWss.on("connection", (ws, req) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const roomCode = (url.searchParams.get("room") ?? "")
      .toUpperCase()
      .replace(/[^A-Z0-9-]/g, "");
    const name = (url.searchParams.get("name") ?? "Guest").trim().slice(0, 32) || "Guest";
    const roleParam = url.searchParams.get("role") === "speaker" ? "speaker" : "listener";
    const isHost = url.searchParams.get("host") === "1";
    const langParam = url.searchParams.get("lang");

    const room = rooms.get(roomCode);
    if (!room) {
      sendJson(ws, {
        type: "room:error",
        message: `Room "${roomCode}" does not exist or has expired.`,
      });
      ws.close(1008, "Room not found");
      return;
    }

    const roomLangs = room.languages.length >= 2 ? room.languages : ALL_ROOM_LANGS;
    const firstNonHostLang: LangCode =
      roomLangs.find((c) => c !== room.hostLanguage) ?? roomLangs[0];
    const defaultLang: LangCode =
      room.mode === "broadcast"
        ? roleParam === "speaker"
          ? room.hostLanguage
          : firstNonHostLang
        : isHost
          ? room.hostLanguage
          : firstNonHostLang;

    const effectiveRole: ParticipantRole =
      room.mode === "dialogue" ? "speaker" : roleParam;

    let safeLang: LangCode = defaultLang;
    if (isValidLang(langParam)) {
      if (room.mode === "dialogue") {
        if (roomLangs.includes(langParam)) {
          safeLang = langParam;
        }
      } else if (effectiveRole === "speaker") {
        safeLang = room.hostLanguage;
      } else if (roomLangs.includes(langParam)) {
        safeLang = langParam;
      }
    }

    const clientId = `u-${crypto.randomBytes(4).toString("hex")}`;
    const client: RoomClient = {
      id: clientId,
      name,
      role: effectiveRole,
      language: safeLang,
      isHost: isHost || room.clients.size === 0,
      ws,
    };

    room.clients.set(clientId, client);
    room.lastActiveAt = Date.now();

    sendJson(ws, {
      type: "room:init",
      selfId: clientId,
      room: serializeRoom(room),
    });
    broadcastToRoom(room, {
      type: "room:state",
      room: serializeRoom(room),
    });

    const handleSpeakTurn = async (payload: {
      audioBase64?: string;
      mimeType?: string;
      text?: string;
      voiceName?: string;
    }) => {
      room.lastActiveAt = Date.now();

      if (room.mode === "broadcast" && client.role !== "speaker") {
        sendJson(ws, {
          type: "room:error",
          message: "Listeners cannot broadcast audio in Broadcast mode.",
        });
        return;
      }

      if (room.mode === "dialogue") {
        if (room.floorHolderId && room.floorHolderId !== client.id) {
          const holder = room.clients.get(room.floorHolderId);
          sendJson(ws, {
            type: "room:error",
            message: `${holder?.name ?? "Another participant"} currently has the microphone.`,
          });
          return;
        }
        if (!room.floorHolderId) {
          room.floorHolderId = client.id;
          broadcastToRoom(room, {
            type: "room:state",
            room: serializeRoom(room),
          });
        }
      }

      const sourceLang =
        room.mode === "broadcast" ? room.hostLanguage : client.language;

      // Determine active target languages across connected participants (translate ONCE per unique target!)
      const activeTargets = new Set<LangCode>();
      for (const peer of room.clients.values()) {
        if (
          peer.id !== client.id &&
          peer.language !== sourceLang &&
          roomLangs.includes(peer.language)
        ) {
          activeTargets.add(peer.language);
        }
      }
      // If no peers in another language have joined yet, fall back to another room language so the speaker can test live
      if (activeTargets.size === 0) {
        const fallback = roomLangs.find((c) => c !== sourceLang);
        if (fallback) {
          activeTargets.add(fallback);
        }
      }
      const targetLangs: LangCode[] = Array.from(activeTargets);

      const releaseDialogueFloor = () => {
        if (room.mode === "dialogue" && room.floorHolderId === client.id) {
          room.floorHolderId = null;
          broadcastToRoom(room, {
            type: "room:state",
            room: serializeRoom(room),
          });
        }
      };

      if (!hasConfiguredApiKey()) {
        releaseDialogueFloor();
        sendJson(ws, { type: "room:error", message: API_KEY_MISSING_MSG });
        return;
      }

      broadcastToRoom(room, {
        type: "room:translating",
        speakerId: client.id,
        speakerName: client.name,
        sourceLang,
      });

      try {
        const result = await translateAudioMultiTarget({
          audioBase64: payload.audioBase64,
          mimeType: payload.mimeType ?? "audio/wav",
          textInput: payload.text,
          sourceLang,
          targetLangs,
          glossary: room.glossary,
        });

        if (!result.hasSpeech || Object.keys(result.translations).length === 0) {
          releaseDialogueFloor();
          broadcastToRoom(room, { type: "room:translating_done" });
          return;
        }

        // Synthesize spoken audio ONCE per active target language in parallel
        const voiceName = payload.voiceName ?? "Kore";
        const audioByLang: Record<string, string> = {};
        await Promise.all(
          Object.entries(result.translations).map(async ([langKey, item]) => {
            try {
              const tts = await synthesizeSpeechWav(
                item.translatedText,
                langKey as LangCode,
                voiceName
              );
              audioByLang[langKey] = tts.audioBase64;
            } catch {
              // Keep caption broadcast even if TTS temporarily fails
            }
          })
        );

        const message: ServerRoomMessage = {
          id: `msg-${Date.now()}-${crypto.randomBytes(2).toString("hex")}`,
          offsetSeconds: Math.max(0, Math.floor((Date.now() - room.createdAt) / 1000)),
          speakerId: client.id,
          speakerName: client.name,
          sourceLang,
          sourceText: result.sourceTranscript,
          translations: result.translations,
        };

        room.messages.push(message);
        if (room.messages.length > 200) {
          room.messages = room.messages.slice(-200);
        }

        // Release dialogue floor automatically after turn finishes
        if (room.mode === "dialogue" && room.floorHolderId === client.id) {
          room.floorHolderId = null;
        }

        broadcastToRoom(room, {
          type: "room:message",
          message,
          audioByLang,
          room: serializeRoom(room),
        });
      } catch (err) {
        const { message } = extractErrorMessage(err);
        releaseDialogueFloor();
        broadcastToRoom(room, { type: "room:translating_done" });
        sendJson(ws, { type: "room:error", message });
      }
    };

    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as {
          type?: string;
          language?: string;
          audioBase64?: string;
          mimeType?: string;
          text?: string;
          voiceName?: string;
        };

        if (msg.type === "ping") {
          sendJson(ws, { type: "pong" });
          return;
        }

        if (msg.type === "participant:update") {
          if (isValidLang(msg.language) && roomLangs.includes(msg.language)) {
            if (room.mode === "dialogue" || client.role === "listener") {
              client.language = msg.language;
            }
          }
          broadcastToRoom(room, {
            type: "room:state",
            room: serializeRoom(room),
          });
          return;
        }

        if (msg.type === "floor:claim") {
          if (room.mode === "broadcast" && client.role !== "speaker") {
            sendJson(ws, {
              type: "room:error",
              message: "Only the main speaker can claim the microphone in Broadcast mode.",
            });
            return;
          }
          if (room.floorHolderId && room.floorHolderId !== client.id) {
            const holder = room.clients.get(room.floorHolderId);
            sendJson(ws, {
              type: "room:error",
              message: `${holder?.name ?? "Someone"} is currently speaking. Wait for them to finish.`,
            });
            return;
          }
          room.floorHolderId = client.id;
          broadcastToRoom(room, {
            type: "room:state",
            room: serializeRoom(room),
          });
          return;
        }

        if (msg.type === "floor:release") {
          if (room.floorHolderId === client.id) {
            room.floorHolderId = null;
            broadcastToRoom(room, {
              type: "room:state",
              room: serializeRoom(room),
            });
          }
          return;
        }

        if (
          msg.type === "room:speak_audio" &&
          typeof msg.audioBase64 === "string" &&
          msg.audioBase64.length >= 100
        ) {
          void handleSpeakTurn({
            audioBase64: msg.audioBase64,
            mimeType:
              typeof msg.mimeType === "string" && msg.mimeType.startsWith("audio/")
                ? msg.mimeType
                : "audio/wav",
            voiceName: msg.voiceName,
          });
          return;
        }

        if (msg.type === "room:speak_text" && typeof msg.text === "string" && msg.text.trim()) {
          void handleSpeakTurn({
            text: msg.text.trim().slice(0, 1500),
            voiceName: msg.voiceName,
          });
          return;
        }
      } catch {
        // Ignore malformed messages
      }
    });

    const roomHeartbeat = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.ping();
      }
    }, 25000);

    ws.on("close", () => {
      clearInterval(roomHeartbeat);
      room.clients.delete(clientId);
      room.lastActiveAt = Date.now();
      if (room.floorHolderId === clientId) {
        room.floorHolderId = null;
      }
      broadcastToRoom(room, {
        type: "room:state",
        room: serializeRoom(room),
      });
    });
  });

  app.all("/api", (_req, res) => {
    res.status(404).json({ error: "API endpoint not found." });
  });
  app.all("/api/*", (_req, res) => {
    res.status(404).json({ error: "API endpoint not found." });
  });

  if (IS_PROD) {
    const distPath = path.resolve(__dirname, "dist");
    app.use(express.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  } else {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: "spa",
    });
    app.use(vite.middlewares);
  }

  server.listen(PORT, "0.0.0.0", () => {
    console.log(`MMQTranslator server listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
