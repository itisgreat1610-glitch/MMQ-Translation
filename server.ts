import "dotenv/config";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import zlib from "node:zlib";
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
import {
  LANGUAGE_PAIRS,
  getDefaultPairForHostLang,
  type LangCode,
  type PairId,
} from "./src/utils/languagePairs";
import {
  ALL_ROOM_LANGUAGES,
  normalizeRoomCode,
  type ParticipantRole,
  type RoomMessage,
  type RoomMetaSnapshot,
  type RoomMode,
  type RoomPublicInfo,
  type RoomSnapshot,
  type RoomTranslationOutput,
} from "./src/utils/roomProtocol";
import { startKeepAwake } from "./src/utils/keepAwake";
import {
  DuplicateUserError,
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
  decryptSecret,
  encryptSecret,
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  initializeAuthRuntime,
  isValidLoginIdentifier,
  maskApiKey,
  normalizeLoginIdentifier,
  parseCookies,
  serializeSessionCookie,
  validatePassword,
  verifyPassword,
  type AuthUser,
  type UserRole,
} from "./src/utils/authStore";
import {
  normalizeUsageRange,
  type UsageFeature,
} from "./src/utils/usagePricing";
import {
  normalizeDetectedAudioResult,
  parseCandidateLanguages,
  type DetectionConfidence,
} from "./src/utils/handsFreeDetect";
import {
  ensureWavAudio,
  formatRecentContextPrompt,
  needsKhmerScriptRepair,
  sanitizeRecentContext,
  type RecentContextTurn,
} from "./src/utils/khmerAndAudio";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const parsedPort = Number.parseInt(process.env.PORT ?? "", 10);
const PORT =
  Number.isFinite(parsedPort) && parsedPort > 0 && parsedPort <= 65535
    ? parsedPort
    : 3000;

const IS_PROD =
  process.env.NODE_ENV === "production" ||
  path.basename(__filename) === "server.js";

const API_KEY_MISSING_MSG =
  "Gemini API key is not configured yet. Ask the administrator to paste a Gemini API key in the Admin Panel (or set GEMINI_API_KEY in host Environment settings).";

const TRANSLATION_PAUSED_MSG =
  "Translation is currently paused by the administrator.";

const USER_AGENT_HEADERS = {
  "User-Agent": "aistudio-build",
};

let runtimeAdminApiKey: string | null = null;
let runtimeTranslationEnabled = true;

function getEnvApiKey(): string {
  const raw = process.env.GEMINI_API_KEY?.trim() ?? "";
  return raw.length > 0 && raw !== "MY_GEMINI_API_KEY" ? raw : "";
}

function getConfiguredApiKey(): string {
  if (runtimeAdminApiKey && runtimeAdminApiKey.trim().length > 0) {
    return runtimeAdminApiKey.trim();
  }
  return getEnvApiKey();
}

function hasConfiguredApiKey(): boolean {
  return getConfiguredApiKey().length > 0;
}

function getApiKeySource(): "admin" | "env" | "none" {
  if (runtimeAdminApiKey && runtimeAdminApiKey.trim().length > 0) {
    return "admin";
  }
  return getEnvApiKey() ? "env" : "none";
}

let cachedAiClient: { key: string; client: GoogleGenAI } | null = null;
let cachedBetaAiClient: { key: string; client: GoogleGenAI } | null = null;

function getAiClient(): GoogleGenAI {
  const key = getConfiguredApiKey();
  if (!cachedAiClient || cachedAiClient.key !== key) {
    cachedAiClient = {
      key,
      client: new GoogleGenAI({
        apiKey: key,
        httpOptions: {
          headers: USER_AGENT_HEADERS,
        },
      }),
    };
  }
  return cachedAiClient.client;
}

function getBetaAiClient(): GoogleGenAI {
  const key = getConfiguredApiKey();
  if (!cachedBetaAiClient || cachedBetaAiClient.key !== key) {
    cachedBetaAiClient = {
      key,
      client: new GoogleGenAI({
        apiKey: key,
        apiVersion: "v1beta",
        httpOptions: {
          headers: USER_AGENT_HEADERS,
        },
      }),
    };
  }
  return cachedBetaAiClient.client;
}

type LiveSession = Awaited<ReturnType<GoogleGenAI["live"]["connect"]>>;

const LANGUAGE_LABELS: Record<LangCode, string> = {
  km: "Khmer (Cambodian, ភាសាខ្មែរ)",
  vi: "Vietnamese (Tiếng Việt)",
  en: "English",
  zh: "Chinese (Mandarin, Simplified 中文)",
};

const TTS_STYLES: Record<LangCode, string> = {
  km: "Natural, fluent Cambodian Khmer interpreter voice speaking at a lively, brisk everyday conversational pace (not slow or overly deliberate)",
  vi: "Natural, fluent Vietnamese interpreter voice with accurate tones at a brisk conversational pace",
  zh: "Natural, standard Mandarin Chinese interpreter voice at a fluent conversational pace",
  en: "Natural, articulate English interpreter voice at a fluent conversational pace",
};

const PAIR_LANGUAGES = Object.fromEntries(
  LANGUAGE_PAIRS.map((p) => [p.id, [p.langA, p.langB] as [LangCode, LangCode]])
) as Record<PairId, [LangCode, LangCode]>;

const ALLOWED_DIRECTIONS = new Set<string>(
  LANGUAGE_PAIRS.flatMap((p) => [`${p.langA}->${p.langB}`, `${p.langB}->${p.langA}`])
);

const ALLOWED_VOICES = new Set([
  "mirror",
  "Kore",
  "Puck",
  "Zephyr",
  "Charon",
  "Fenrir",
]);

const ALLOWED_AUDIO_MIME_TYPES = new Set([
  "audio/wav",
  "audio/webm",
  "audio/ogg",
  "audio/mp4",
  "audio/mpeg",
  "audio/pcm",
  "audio/x-wav",
]);

const MAX_AUDIO_BASE64_HTTP = 2_500_000;
const MAX_AUDIO_BASE64_ROOM = 1_500_000;
const MAX_LIVE_AUDIO_CHUNK = 48_000;
const MAX_TTS_TEXT_LENGTH = 4_000;

const WS_AUDIO_BACKPRESSURE_LIMIT = 1_000_000;
const WS_STALLED_BUFFER_LIMIT = 4_000_000;
const WS_HEARTBEAT_INTERVAL_MS = 25_000;

const LIVE_CONNECT_TIMEOUT_MS = 12_000;
const LIVE_SESSION_TTL_MS = 65 * 60 * 1000;
const LIVE_STABLE_RESET_MS = 60_000;
const MAX_LIVE_SESSIONS_PER_IP = 4;
const MAX_LIVE_SESSIONS_GLOBAL = 50;

const MAX_ROOMS = 200;
const MAX_PARTICIPANTS_PER_ROOM = 30;
const MAX_BROADCAST_QUEUED_TURNS = 3;
const FLOOR_LEASE_MS = 45_000;
const ROOM_TURN_TIMEOUT_MS = 30_000;
const ROOM_EMPTY_EVICT_MS = 15 * 60 * 1000;
const ROOM_STALE_EVICT_MS = 3 * 60 * 60 * 1000;

const MAX_TTS_CACHE_ENTRIES = 48;
const MAX_TTS_CACHE_BYTES = 12 * 1024 * 1024;
const TTS_CACHE_TTL_MS = 20 * 60 * 1000;

const RATE_LIMIT_MAX_KEYS = 2_000;
const RATE_LIMIT_ERROR_MSG =
  "Too many requests. Please pause briefly and try again.";

function isValidLang(val: unknown): val is LangCode {
  return val === "km" || val === "vi" || val === "en" || val === "zh";
}

function isValidPairId(val: unknown): val is PairId {
  return (
    val === "km-vi" ||
    val === "km-en" ||
    val === "km-zh" ||
    val === "zh-en" ||
    val === "vi-en" ||
    val === "vi-zh"
  );
}

function isAllowedAudioMimeType(mimeType: unknown): mimeType is string {
  if (typeof mimeType !== "string") return false;
  const base = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  return ALLOWED_AUDIO_MIME_TYPES.has(base);
}

function normalizeRoomLanguages(
  raw: unknown,
  requiredLang: LangCode,
  fallback: readonly LangCode[] = ALL_ROOM_LANGUAGES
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

function resolveBroadcastPair(hostLang: LangCode, requestedPairId: unknown): PairId {
  if (isValidPairId(requestedPairId)) {
    const [a, b] = PAIR_LANGUAGES[requestedPairId];
    if (a === hostLang || b === hostLang) {
      return requestedPairId;
    }
  }
  return getDefaultPairForHostLang(hostLang);
}

function sanitizeGlossary(raw: unknown, maxLen = 600): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, "")
    .replace(/[<>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function stripSensitiveDetails(text: string): string {
  return text
    .split(/\r?\n/)[0]
    .replace(/\b(?:https?|wss?):\/\/\S+/gi, "[redacted-url]")
    .replace(/(?:[?&]|\b)(?:api[_-]?key|x-goog-api-key|key)\s*[:=]\s*[^&\s"'`]+/gi, "[redacted-key]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
}

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const anyErr = err as { name?: string; code?: string };
  return anyErr.name === "AbortError" || anyErr.code === "ABORT_ERR";
}

function extractRawErrorInfo(err: unknown): {
  status?: number;
  code?: string;
  name?: string;
  rawMessage: string;
} {
  if (!err || typeof err !== "object") {
    return { rawMessage: typeof err === "string" ? err : "" };
  }
  const anyErr = err as {
    status?: unknown;
    statusCode?: unknown;
    code?: unknown;
    name?: unknown;
    message?: unknown;
    error?: { status?: unknown; statusCode?: unknown; code?: unknown; message?: unknown };
    cause?: { code?: unknown; message?: unknown };
  };
  const nested = anyErr.error;
  const rawStatus =
    typeof anyErr.status === "number"
      ? anyErr.status
      : typeof anyErr.statusCode === "number"
        ? anyErr.statusCode
        : typeof nested?.status === "number"
          ? nested.status
          : typeof nested?.statusCode === "number"
            ? nested.statusCode
            : undefined;
  const code =
    typeof anyErr.code === "string"
      ? anyErr.code
      : typeof nested?.code === "string"
        ? nested.code
        : typeof anyErr.cause?.code === "string"
          ? anyErr.cause.code
          : undefined;
  const name = typeof anyErr.name === "string" ? anyErr.name : undefined;
  const rawMessage =
    typeof nested?.message === "string" && nested.message.trim().length > 0
      ? nested.message
      : typeof anyErr.message === "string" && anyErr.message.trim().length > 0
        ? anyErr.message
        : typeof anyErr.cause?.message === "string"
          ? anyErr.cause.message
          : "";
  return { status: rawStatus, code, name, rawMessage };
}

function logUpstreamError(context: string, err: unknown): void {
  const info = extractRawErrorInfo(err);
  const safeMsg = stripSensitiveDetails(info.rawMessage || "Unknown error");
  console.error(
    JSON.stringify({
      level: "error",
      context,
      status: info.status ?? null,
      code: info.code ?? null,
      message: safeMsg,
    })
  );
}

function extractErrorMessage(err: unknown): { status: number; message: string } {
  if (isAbortError(err)) {
    return { status: 499, message: "Request was cancelled." };
  }

  const { status: rawStatus, code, name, rawMessage } = extractRawErrorInfo(err);
  const sanitized = stripSensitiveDetails(rawMessage);
  const lower = rawMessage.toLowerCase();

  let status =
    typeof rawStatus === "number" && rawStatus >= 400 && rawStatus < 600
      ? rawStatus
      : 500;

  if (
    rawMessage.includes("API_KEY_INVALID") ||
    status === 401 ||
    status === 403
  ) {
    return {
      status: 403,
      message: "API authentication failed. Check GEMINI_API_KEY in Settings > Secrets.",
    };
  }

  if (rawMessage.includes("RESOURCE_EXHAUSTED") || status === 429) {
    return {
      status: 429,
      message: "Rate limit reached. Please retry shortly or upgrade your API quota.",
    };
  }

  if (
    status === 504 ||
    status === 408 ||
    name === "TimeoutError" ||
    code === "ETIMEDOUT" ||
    code === "UND_ERR_HEADERS_TIMEOUT" ||
    code === "UND_ERR_BODY_TIMEOUT" ||
    code === "UND_ERR_CONNECT_TIMEOUT" ||
    lower.includes("timed out") ||
    lower.includes("timeout")
  ) {
    return {
      status: 504,
      message: "Translation service timed out. Please try again.",
    };
  }

  if (
    status === 503 ||
    rawMessage.includes("503") ||
    rawMessage.includes("UNAVAILABLE") ||
    lower.includes("overloaded")
  ) {
    return {
      status: 503,
      message: "Translation service is temporarily overloaded. Please retry shortly.",
    };
  }

  if (
    code === "ECONNRESET" ||
    code === "ECONNREFUSED" ||
    code === "ENOTFOUND" ||
    code === "EAI_AGAIN" ||
    code === "EPIPE" ||
    code === "UND_ERR_SOCKET" ||
    lower.includes("fetch failed") ||
    lower.includes("socket hang up")
  ) {
    return {
      status: 502,
      message: "Upstream translation service is temporarily unreachable. Please retry.",
    };
  }

  if (status === 502) {
    if (sanitized && !sanitized.startsWith("{") && !sanitized.includes("[redacted")) {
      return { status: 502, message: sanitized };
    }
    return {
      status: 502,
      message: "Upstream translation service returned an invalid response. Please retry.",
    };
  }

  if (status >= 400 && status < 500) {
    if (sanitized && !sanitized.startsWith("{") && !sanitized.includes("[redacted")) {
      return { status, message: sanitized };
    }
    return { status, message: "Translation request could not be processed." };
  }

  return {
    status: 500,
    message: "Upstream translation service error. Please retry.",
  };
}

// ============================================================
// Bounded Sliding-Window Rate Limiter
// ============================================================

class SlidingWindowRateLimiter {
  private readonly hits = new Map<string, number[]>();
  private readonly windowMs: number;
  private readonly maxRequests: number;

  constructor(maxRequests: number, windowMs = 60_000) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
  }

  check(key: string, now = Date.now()): { allowed: boolean; retryAfterSec: number } {
    const cutoff = now - this.windowMs;
    const existing = this.hits.get(key);
    const recent = existing ? existing.filter((ts) => ts > cutoff) : [];

    if (recent.length >= this.maxRequests) {
      this.hits.delete(key);
      this.hits.set(key, recent);
      const oldestInWindow = recent[0] ?? now;
      const retryAfterMs = Math.max(1_000, oldestInWindow + this.windowMs - now);
      return { allowed: false, retryAfterSec: Math.ceil(retryAfterMs / 1_000) };
    }

    recent.push(now);
    if (this.hits.has(key)) {
      this.hits.delete(key);
    } else if (this.hits.size >= RATE_LIMIT_MAX_KEYS) {
      const oldestKey = this.hits.keys().next().value;
      if (oldestKey !== undefined) {
        this.hits.delete(oldestKey);
      }
    }
    this.hits.set(key, recent);
    return { allowed: true, retryAfterSec: 0 };
  }

  prune(now = Date.now()): void {
    const cutoff = now - this.windowMs;
    for (const [key, timestamps] of this.hits.entries()) {
      const recent = timestamps.filter((ts) => ts > cutoff);
      if (recent.length === 0) {
        this.hits.delete(key);
      } else {
        this.hits.set(key, recent);
      }
    }
  }
}

function normalizeIp(raw: string | undefined): string {
  if (!raw) return "unknown";
  return raw.startsWith("::ffff:") ? raw.slice(7) : raw;
}

function getRequestIp(req: express.Request): string {
  return normalizeIp(req.ip || req.socket.remoteAddress);
}

function getUpgradeClientIp(req: http.IncomingMessage): string {
  const xff = req.headers["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim().length > 0) {
    const parts = xff
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length > 0) {
      return normalizeIp(parts[parts.length - 1]);
    }
  }
  return normalizeIp(req.socket.remoteAddress);
}

function createRateLimitMiddleware(limiter: SlidingWindowRateLimiter): express.RequestHandler {
  return (req, res, next) => {
    const ip = getRequestIp(req);
    const result = limiter.check(ip);
    if (!result.allowed) {
      res.setHeader("Retry-After", String(result.retryAfterSec));
      res.status(429).json({ error: RATE_LIMIT_ERROR_MSG, code: "RATE_LIMITED" });
      return;
    }
    next();
  };
}

// ============================================================
// Native Compression Helpers (Pre-compressed & Dynamic zlib)
// ============================================================

type SupportedEncoding = "br" | "gzip";

function parseAcceptedEncodings(headerValue: string | string[] | undefined): SupportedEncoding[] {
  if (!headerValue) return [];
  const raw = Array.isArray(headerValue) ? headerValue.join(",") : headerValue;
  const qByEncoding: Partial<Record<SupportedEncoding, number>> = {};

  for (const part of raw.split(",")) {
    const [rawName, ...params] = part.trim().toLowerCase().split(";");
    const name = rawName.trim();
    if (name !== "br" && name !== "gzip") continue;

    let q = 1;
    for (const param of params) {
      const [k, v] = param.trim().split("=");
      if (k === "q" && v !== undefined) {
        const parsed = Number.parseFloat(v);
        if (Number.isFinite(parsed)) {
          q = parsed;
        }
      }
    }
    if (q > 0) {
      qByEncoding[name] = Math.max(qByEncoding[name] ?? 0, q);
    } else if (qByEncoding[name] === undefined) {
      qByEncoding[name] = 0;
    }
  }

  const ordered: SupportedEncoding[] = [];
  if ((qByEncoding.br ?? 0) > 0) ordered.push("br");
  if ((qByEncoding.gzip ?? 0) > 0) ordered.push("gzip");
  return ordered;
}

function pickAcceptedEncoding(headerValue: string | string[] | undefined): SupportedEncoding | null {
  return parseAcceptedEncodings(headerValue)[0] ?? null;
}

const STATIC_MIME_TYPES: Record<string, string> = {
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

function compressBufferAsync(
  buf: Buffer,
  encoding: SupportedEncoding
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    if (encoding === "br") {
      const quality = buf.byteLength > 64 * 1024 ? 2 : 4;
      zlib.brotliCompress(
        buf,
        {
          params: {
            [zlib.constants.BROTLI_PARAM_QUALITY]: quality,
            [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
          },
        },
        (err, result) => {
          if (err) reject(err);
          else resolve(result);
        }
      );
      return;
    }
    zlib.gzip(buf, { level: 6 }, (err, result) => {
      if (err) reject(err);
      else resolve(result);
    });
  });
}

function dynamicCompressionMiddleware(): express.RequestHandler {
  return (req, res, next) => {
    const origSend = res.send.bind(res);
    let intercepted = false;

    res.send = ((body?: unknown): express.Response => {
      if (
        intercepted ||
        req.method === "HEAD" ||
        res.statusCode === 204 ||
        res.statusCode === 304 ||
        res.getHeader("Content-Encoding") ||
        (typeof body !== "string" && !Buffer.isBuffer(body))
      ) {
        return origSend(body);
      }

      const encoding = pickAcceptedEncoding(req.headers["accept-encoding"]);
      if (!encoding) {
        return origSend(body);
      }

      const rawContentType = String(res.getHeader("Content-Type") ?? "").toLowerCase();
      const isJson = rawContentType.includes("application/json");
      const isHtml =
        rawContentType.includes("text/html") ||
        (rawContentType === "" && typeof body === "string");

      if (!isJson && !isHtml) {
        return origSend(body);
      }

      const buf = Buffer.isBuffer(body) ? body : Buffer.from(body, "utf8");
      if (buf.byteLength < 1024) {
        return origSend(body);
      }

      intercepted = true;
      if (isJson && !rawContentType.includes("charset")) {
        res.setHeader("Content-Type", "application/json; charset=utf-8");
      } else if (isHtml && !rawContentType.includes("charset")) {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
      }

      void compressBufferAsync(buf, encoding)
        .then((compressed) => {
          if (res.writableEnded || res.destroyed || res.headersSent) return;
          if (compressed.byteLength < buf.byteLength) {
            res.vary("Accept-Encoding");
            res.setHeader("Content-Encoding", encoding);
            res.removeHeader("Content-Length");
            origSend(compressed);
          } else {
            origSend(buf);
          }
        })
        .catch(() => {
          if (!res.writableEnded && !res.destroyed && !res.headersSent) {
            origSend(buf);
          }
        });

      return res;
    }) as express.Response["send"];

    next();
  };
}

// ============================================================
// WebSocket Safe Send & Heartbeat Helpers
// ============================================================

function safeSendEncoded(
  ws: WebSocket,
  encoded: string,
  options?: { isAudio?: boolean }
): boolean {
  if (ws.readyState !== WebSocket.OPEN) return false;
  if (ws.bufferedAmount > WS_STALLED_BUFFER_LIMIT) {
    try {
      ws.terminate();
    } catch {
      // Ignore terminate errors
    }
    return false;
  }
  if (options?.isAudio && ws.bufferedAmount > WS_AUDIO_BACKPRESSURE_LIMIT) {
    return false;
  }
  try {
    ws.send(encoded, (err) => {
      if (err) {
        try {
          ws.terminate();
        } catch {
          // Ignore terminate errors
        }
      }
    });
    return true;
  } catch {
    try {
      ws.terminate();
    } catch {
      // Ignore terminate errors
    }
    return false;
  }
}

function sendJson(
  ws: WebSocket,
  payload: Record<string, unknown>,
  options?: { isAudio?: boolean }
): boolean {
  if (ws.readyState !== WebSocket.OPEN) return false;
  if (ws.bufferedAmount > WS_STALLED_BUFFER_LIMIT) {
    try {
      ws.terminate();
    } catch {
      // Ignore terminate errors
    }
    return false;
  }
  if (options?.isAudio && ws.bufferedAmount > WS_AUDIO_BACKPRESSURE_LIMIT) {
    return false;
  }
  return safeSendEncoded(ws, JSON.stringify(payload), options);
}

function attachHeartbeat(ws: WebSocket): { markAlive: () => void; stop: () => void } {
  let isAlive = true;
  const markAlive = () => {
    isAlive = true;
  };
  ws.on("pong", markAlive);
  const timer = setInterval(() => {
    if (ws.readyState !== WebSocket.OPEN) {
      clearInterval(timer);
      return;
    }
    if (!isAlive) {
      clearInterval(timer);
      try {
        ws.terminate();
      } catch {
        // Ignore terminate errors
      }
      return;
    }
    isAlive = false;
    try {
      ws.ping();
    } catch {
      clearInterval(timer);
      try {
        ws.terminate();
      } catch {
        // Ignore terminate errors
      }
    }
  }, WS_HEARTBEAT_INTERVAL_MS);
  timer.unref();

  return {
    markAlive,
    stop: () => {
      clearInterval(timer);
      ws.off("pong", markAlive);
    },
  };
}

// ============================================================
// Retry, Abort, and Bounded LRU TTS Cache with Coalescing
// ============================================================

const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504]);
const RETRYABLE_CODES = new Set([
  "ECONNRESET",
  "ETIMEDOUT",
  "EPIPE",
  "EAI_AGAIN",
  "UND_ERR_SOCKET",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
]);

function isRetryableError(err: unknown): boolean {
  if (!err || typeof err !== "object" || isAbortError(err)) return false;
  const { status, code, rawMessage } = extractRawErrorInfo(err);
  if (typeof status === "number" && RETRYABLE_STATUSES.has(status)) {
    return true;
  }
  if (code && RETRYABLE_CODES.has(code)) {
    return true;
  }
  const lower = rawMessage.toLowerCase();
  return (
    rawMessage.includes("503") ||
    rawMessage.includes("502") ||
    rawMessage.includes("504") ||
    rawMessage.includes("408") ||
    rawMessage.includes("UNAVAILABLE") ||
    rawMessage.includes("RESOURCE_EXHAUSTED") ||
    lower.includes("overloaded") ||
    lower.includes("econnreset") ||
    lower.includes("socket hang up") ||
    lower.includes("fetch failed")
  );
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(
      signal.reason ?? Object.assign(new Error("Request aborted"), { name: "AbortError" })
    );
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(
        signal?.reason ?? Object.assign(new Error("Request aborted"), { name: "AbortError" })
      );
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    timer.unref();
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function withRetry<T>(
  fn: () => Promise<T>,
  options: { maxAttempts?: number; abortSignal?: AbortSignal } = {}
): Promise<T> {
  const { maxAttempts = 3, abortSignal } = options;
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (abortSignal?.aborted) {
      throw (
        abortSignal.reason ??
        Object.assign(new Error("Request aborted"), { name: "AbortError" })
      );
    }
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (
        abortSignal?.aborted ||
        isAbortError(err) ||
        attempt === maxAttempts ||
        !isRetryableError(err)
      ) {
        throw err;
      }
      const jitterMs = Math.floor(Math.random() * 250);
      const delayMs = 400 * Math.pow(2, attempt - 1) + jitterMs;
      await sleepWithAbort(delayMs, abortSignal);
    }
  }
  throw lastErr;
}

function createRequestAbortController(res: express.Response): {
  controller: AbortController;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const onClose = () => {
    if (!res.writableEnded) {
      controller.abort();
    }
  };
  res.on("close", onClose);
  return {
    controller,
    cleanup: () => {
      res.off("close", onClose);
    },
  };
}

interface GeminiTokenUsage {
  inputTokens: number;
  outputTokens: number;
}

function extractGeminiUsage(response: unknown): GeminiTokenUsage {
  if (!response || typeof response !== "object") {
    return { inputTokens: 0, outputTokens: 0 };
  }
  const um = (
    response as {
      usageMetadata?: {
        promptTokenCount?: unknown;
        candidatesTokenCount?: unknown;
        responseTokenCount?: unknown;
      };
    }
  ).usageMetadata;
  const inputTokens =
    typeof um?.promptTokenCount === "number" && Number.isFinite(um.promptTokenCount)
      ? Math.max(0, Math.round(um.promptTokenCount))
      : 0;
  const rawOut =
    typeof um?.candidatesTokenCount === "number"
      ? um.candidatesTokenCount
      : typeof um?.responseTokenCount === "number"
        ? um.responseTokenCount
        : 0;
  const outputTokens = Number.isFinite(rawOut) ? Math.max(0, Math.round(rawOut)) : 0;
  return { inputTokens, outputTokens };
}

function estimateAudioBase64Seconds(audioBase64: string | undefined): number {
  if (!audioBase64 || audioBase64.length < 100) return 0;
  // 16kHz 16-bit mono WAV ≈ 32,000 bytes/sec; base64 encodes 3 bytes per 4 chars
  const approxBytes = audioBase64.length * 0.75;
  return Math.max(1, Math.min(300, Math.round(approxBytes / 32_000)));
}

interface TtsResult {
  audioBase64: string;
  mimeType: string;
  voiceName: string;
  modelUsed?: string;
  usage?: GeminiTokenUsage;
  cached?: boolean;
}

interface TtsCacheEntry extends TtsResult {
  bytes: number;
  expiresAt: number;
}

interface InFlightTtsEntry {
  promise: Promise<TtsResult>;
  controller: AbortController;
  waiters: number;
}

const ttsCache = new Map<string, TtsCacheEntry>();
let ttsCacheBytes = 0;
const inFlightTts = new Map<string, InFlightTtsEntry>();

function getCachedTts(key: string): TtsResult | null {
  const entry = ttsCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    ttsCache.delete(key);
    ttsCacheBytes = Math.max(0, ttsCacheBytes - entry.bytes);
    return null;
  }
  // Refresh LRU recency
  ttsCache.delete(key);
  ttsCache.set(key, entry);
  return {
    audioBase64: entry.audioBase64,
    mimeType: entry.mimeType,
    voiceName: entry.voiceName,
    cached: true,
  };
}

function putCachedTts(key: string, value: TtsResult): void {
  const bytes = Buffer.byteLength(value.audioBase64, "utf8");
  if (bytes > MAX_TTS_CACHE_BYTES) return;

  const existing = ttsCache.get(key);
  if (existing) {
    ttsCache.delete(key);
    ttsCacheBytes = Math.max(0, ttsCacheBytes - existing.bytes);
  }

  while (
    ttsCache.size >= MAX_TTS_CACHE_ENTRIES ||
    ttsCacheBytes + bytes > MAX_TTS_CACHE_BYTES
  ) {
    const oldestKey = ttsCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = ttsCache.get(oldestKey);
    ttsCache.delete(oldestKey);
    if (oldest) {
      ttsCacheBytes = Math.max(0, ttsCacheBytes - oldest.bytes);
    }
  }

  ttsCache.set(key, {
    ...value,
    bytes,
    expiresAt: Date.now() + TTS_CACHE_TTL_MS,
  });
  ttsCacheBytes += bytes;
}

function pruneTtsCache(now = Date.now()): void {
  for (const [key, entry] of ttsCache.entries()) {
    if (entry.expiresAt <= now) {
      ttsCache.delete(key);
      ttsCacheBytes = Math.max(0, ttsCacheBytes - entry.bytes);
    }
  }
}

const KHMER_TARGET_STRICT_GUIDANCE =
  "CRITICAL CAMBODIAN KHMER RULES: When translating into Khmer (km), write ONLY in natural, idiomatic standard Cambodian Khmer Unicode script (ភាសាខ្មែរ, U+1780–U+17FF) with accurate Khmer spelling and subscript consonants (coeng ្). NEVER output Thai characters (ก–ฮ), Lao characters (ກ–ຮ), or Thai loan-script substitutions. Use natural Cambodian vocabulary and polite phrasing.";

const TTS_MODEL_FALLBACKS: ReadonlyArray<{
  model: string;
  useSpeechMetadata: boolean;
}> = [
  { model: "gemini-3.8-flash-lite-tts", useSpeechMetadata: true },
  { model: "gemini-3.8-flash-tts", useSpeechMetadata: false },
  { model: "gemini-3.1-flash-tts", useSpeechMetadata: false },
];

async function repairKhmerTranslation(params: {
  sourceText: string;
  sourceLang: LangCode;
  draftKhmer: string;
  glossary?: string;
  abortSignal?: AbortSignal;
}): Promise<{
  translatedText: string;
  phoneticGuide?: string;
  usage: GeminiTokenUsage;
} | null> {
  const { sourceText, sourceLang, draftKhmer, glossary = "", abortSignal } = params;
  if (abortSignal?.aborted) return null;

  const sourceName = LANGUAGE_LABELS[sourceLang];
  const cleanGlossary = sanitizeGlossary(glossary, 400);
  const glossaryNote = cleanGlossary
    ? ` Honor these glossary terms: <glossary>${cleanGlossary}</glossary>.`
    : "";

  try {
    const response = await getAiClient().models.generateContent({
      model: "gemini-4-hydrogen",
      contents: `Source (${sourceName}): ${sourceText}\nDraft translation (contains script/language error): ${draftKhmer}\n\nRewrite strictly into clean, natural standard Cambodian Khmer Unicode script (ភាសាខ្មែរ).`,
      config: {
        httpOptions: { timeout: 15_000 },
        abortSignal,
        maxOutputTokens: 1024,
        thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
        systemInstruction:
          `${KHMER_TARGET_STRICT_GUIDANCE} ` +
          `Your ONLY job is to output the accurate Cambodian Khmer translation of the Source sentence in pure Khmer Unicode script (zero Thai or Lao characters).${glossaryNote}`,
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            translatedText: { type: Type.STRING },
            phoneticGuide: { type: Type.STRING },
          },
          required: ["translatedText", "phoneticGuide"],
        },
      },
    });

    const parsed = JSON.parse((response.text ?? "").trim()) as {
      translatedText?: string;
      phoneticGuide?: string;
    };
    const repaired = parsed.translatedText?.trim() ?? "";
    if (!repaired || needsKhmerScriptRepair(repaired, sourceText)) {
      return null;
    }
    return {
      translatedText: repaired,
      phoneticGuide: parsed.phoneticGuide?.trim() || undefined,
      usage: extractGeminiUsage(response),
    };
  } catch (err) {
    if (!isAbortError(err)) {
      logUpstreamError("khmer:script-repair", err);
    }
    return null;
  }
}

async function synthesizeSpeechWav(
  text: string,
  targetLang: LangCode,
  voiceName: string,
  options: { timeoutMs?: number; maxAttempts?: number; abortSignal?: AbortSignal } = {}
): Promise<TtsResult> {
  const { timeoutMs = 11_000, maxAttempts = 1, abortSignal } = options;
  const safeVoice =
    typeof voiceName === "string" && ALLOWED_VOICES.has(voiceName) && voiceName !== "mirror"
      ? voiceName
      : "Kore";

  const trimmedText = text.trim().slice(0, 2000);
  const normalizedText = trimmedText.replace(/\s+/g, " ");
  const cacheKey = crypto
    .createHash("sha256")
    .update(`${targetLang}|${safeVoice}|${normalizedText}`)
    .digest("hex");

  const cached = getCachedTts(cacheKey);
  if (cached) {
    return cached;
  }

  if (abortSignal?.aborted) {
    throw (
      abortSignal.reason ??
      Object.assign(new Error("Request aborted"), { name: "AbortError" })
    );
  }

  let flight = inFlightTts.get(cacheKey);
  if (!flight) {
    const sharedController = new AbortController();
    const promise = (async () => {
      let lastErr: unknown;
      for (const candidate of TTS_MODEL_FALLBACKS) {
        if (sharedController.signal.aborted) {
          throw (
            sharedController.signal.reason ??
            Object.assign(new Error("Request aborted"), { name: "AbortError" })
          );
        }
        try {
          const result = await withRetry(
            async () => {
              const contents = candidate.useSpeechMetadata
                ? [
                    {
                      role: "user" as const,
                      parts: [
                        {
                          text: trimmedText,
                          speechMetadata: {
                            style: TTS_STYLES[targetLang] ?? TTS_STYLES.en,
                          },
                        },
                      ],
                    },
                  ]
                : targetLang === "km"
                  ? `Read aloud fluently at a natural, lively everyday Cambodian Khmer speaking pace (not slow):\n${trimmedText}`
                  : trimmedText;

              const response = await getBetaAiClient().models.generateContent({
                model: candidate.model,
                contents,
                config: {
                  httpOptions: { timeout: timeoutMs },
                  abortSignal: sharedController.signal,
                  responseModalities: ["AUDIO"],
                  speechConfig: {
                    voiceConfig: {
                      prebuiltVoiceConfig: { voiceName: safeVoice },
                    },
                  },
                },
              });

              const audioPart = response.candidates?.[0]?.content?.parts?.find(
                (p) =>
                  typeof p.inlineData?.data === "string" &&
                  p.inlineData.data.length > 0
              );
              const base64Audio = audioPart?.inlineData?.data;
              if (!base64Audio) {
                throw Object.assign(
                  new Error("Speech model did not return audio."),
                  { status: 502 }
                );
              }

              const normalized = ensureWavAudio(
                base64Audio,
                audioPart?.inlineData?.mimeType
              );

              return {
                audioBase64: normalized.audioBase64,
                mimeType: normalized.mimeType,
                voiceName: safeVoice,
                modelUsed: candidate.model,
                usage: extractGeminiUsage(response),
                cached: false,
              } satisfies TtsResult;
            },
            { maxAttempts, abortSignal: sharedController.signal }
          );

          putCachedTts(cacheKey, result);
          return result;
        } catch (err) {
          lastErr = err;
          if (isAbortError(err)) throw err;
          logUpstreamError(`tts:fallback:${candidate.model}`, err);
        }
      }
      throw lastErr ?? new Error("Speech synthesis failed across TTS models.");
    })().finally(() => {
      if (inFlightTts.get(cacheKey)?.promise === promise) {
        inFlightTts.delete(cacheKey);
      }
    });

    // Prevent unhandled rejection when all waiters abort before rejection settles
    promise.catch(() => {});

    flight = {
      promise,
      controller: sharedController,
      waiters: 0,
    };
    inFlightTts.set(cacheKey, flight);
  }

  flight.waiters += 1;
  const activeFlight = flight;

  if (!abortSignal) {
    try {
      return await activeFlight.promise;
    } finally {
      activeFlight.waiters = Math.max(0, activeFlight.waiters - 1);
    }
  }

  return new Promise<TtsResult>((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      activeFlight.waiters = Math.max(0, activeFlight.waiters - 1);
      if (activeFlight.waiters === 0) {
        activeFlight.controller.abort();
      }
      reject(
        abortSignal.reason ??
          Object.assign(new Error("Request aborted"), { name: "AbortError" })
      );
    };

    abortSignal.addEventListener("abort", onAbort, { once: true });

    activeFlight.promise.then(
      (res) => {
        if (settled) return;
        settled = true;
        abortSignal.removeEventListener("abort", onAbort);
        activeFlight.waiters = Math.max(0, activeFlight.waiters - 1);
        resolve(res);
      },
      (err) => {
        if (settled) return;
        settled = true;
        abortSignal.removeEventListener("abort", onAbort);
        activeFlight.waiters = Math.max(0, activeFlight.waiters - 1);
        reject(err);
      }
    );
  });
}

interface MultiTargetTranslationResult {
  hasSpeech: boolean;
  sourceTranscript: string;
  translations: Record<string, RoomTranslationOutput>;
  usage: GeminiTokenUsage;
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
  recentContext?: RecentContextTurn[];
  abortSignal?: AbortSignal;
}): Promise<MultiTargetTranslationResult> {
  const {
    audioBase64,
    mimeType = "audio/wav",
    textInput,
    sourceLang,
    targetLangs,
    glossary = "",
    recentContext = [],
    abortSignal,
  } = params;

  const validTargets = Array.from(
    new Set(targetLangs.filter((t) => isValidLang(t) && t !== sourceLang))
  );
  if (validTargets.length === 0) {
    return {
      hasSpeech: false,
      sourceTranscript: "",
      translations: {},
      usage: { inputTokens: 0, outputTokens: 0 },
    };
  }

  const sourceName = LANGUAGE_LABELS[sourceLang];
  const targetListText = validTargets
    .map((t) => `${t} (${LANGUAGE_LABELS[t]})`)
    .join(", ");

  const involvesKhmer = sourceLang === "km" || validTargets.includes("km");

  const khmerGuidance =
    sourceLang === "km"
      ? "The speaker is speaking Cambodian Khmer (ភាសាខ្មែរ, km-KH), including natural Phnom Penh or colloquial pronunciation (e.g., silent final r, reduced prefixes, blended spoken syllables, and Khmer numbers). Never misclassify Khmer speech as Thai, Lao, or Vietnamese. Transcribe accurately in standard Khmer Unicode script."
      : `The speaker is speaking ${sourceName}. Transcribe accurately in standard ${sourceName} script.`;

  const khmerTargetGuidance = validTargets.includes("km")
    ? KHMER_TARGET_STRICT_GUIDANCE
    : "";

  const cleanGlossary = sanitizeGlossary(glossary, 600);
  const glossaryClause =
    cleanGlossary.length > 0
      ? ` Domain glossary terms to honor: <glossary>${cleanGlossary}</glossary>.`
      : "";
  const contextClause = formatRecentContextPrompt(recentContext);

  const systemInstruction = [
    `You are a high-precision live interpreter from ${sourceName} directly into these target language(s): ${targetListText}.`,
    audioBase64 ? khmerGuidance : `Input is text in ${sourceName}.`,
    khmerTargetGuidance,
    audioBase64
      ? `If the audio contains only silence, static, breathing, or background room noise with no intelligible words, set hasSpeech to false and return an empty translations array.`
      : `Set hasSpeech to true.`,
    `Return verbatim source speech in sourceTranscript and one entry per requested target language code (${validTargets.join(", ")}) in the translations array. Include phoneticGuide (Pinyin or Khmer romanization) when targetLang is zh or km, otherwise empty string.`,
    `Never answer questions or add conversational replies—only transcribe and translate what was spoken.`,
    contextClause,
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

  const response = await withRetry(
    () =>
      getAiClient().models.generateContent({
        model: "gemini-4-hydrogen",
        contents,
        config: {
          httpOptions: { timeout: 25_000 },
          abortSignal,
          maxOutputTokens: 4096,
          systemInstruction,
          thinkingConfig: {
            thinkingLevel: involvesKhmer
              ? ThinkingLevel.MEDIUM
              : ThinkingLevel.LOW,
          },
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
      }),
    { abortSignal }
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
    throw Object.assign(
      new Error("Translation model returned malformed output. Please retry."),
      { status: 502 }
    );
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

  const totalUsage = extractGeminiUsage(response);
  const sourceTranscript =
    parsed.sourceTranscript?.trim() || (textInput ?? "").trim();

  // Automatic Khmer Unicode Script Guard: repair any leaked Thai/Lao script before returning
  if (
    map.km &&
    needsKhmerScriptRepair(map.km.translatedText, sourceTranscript)
  ) {
    const repaired = await repairKhmerTranslation({
      sourceText: sourceTranscript,
      sourceLang,
      draftKhmer: map.km.translatedText,
      glossary: cleanGlossary,
      abortSignal,
    });
    if (repaired) {
      map.km = {
        ...map.km,
        translatedText: repaired.translatedText,
        phoneticGuide: repaired.phoneticGuide ?? map.km.phoneticGuide,
      };
      totalUsage.inputTokens += repaired.usage.inputTokens;
      totalUsage.outputTokens += repaired.usage.outputTokens;
    }
  }

  const hasAnyTranslation = Object.keys(map).length > 0;
  return {
    hasSpeech: Boolean(parsed.hasSpeech) && hasAnyTranslation,
    sourceTranscript,
    translations: map,
    usage: totalUsage,
  };
}

interface AutoDetectAudioResult {
  hasSpeech: boolean;
  unsure: boolean;
  detectedLang: LangCode | null;
  targetLang: LangCode | null;
  confidence: DetectionConfidence;
  sourceTranscript: string;
  translatedText: string;
  phoneticGuide: string;
  usage: { inputTokens: number; outputTokens: number };
}

/**
 * Hands-free two-language audio interpreter:
 * Listens to one audio clip, identifies which of the two candidate languages
 * was spoken, and translates into the other candidate language.
 * If uncertain, returns `unsure: true` so the client asks the user to tap their side.
 */
async function translateAudioAutoDetect(params: {
  audioBase64: string;
  mimeType?: string;
  candidateLanguages: [LangCode, LangCode];
  glossary?: string;
  recentContext?: RecentContextTurn[];
  abortSignal?: AbortSignal;
}): Promise<AutoDetectAudioResult> {
  const {
    audioBase64,
    mimeType = "audio/wav",
    candidateLanguages,
    glossary = "",
    recentContext = [],
    abortSignal,
  } = params;

  const [langA, langB] = candidateLanguages;
  const labelA = `${langA} (${LANGUAGE_LABELS[langA]})`;
  const labelB = `${langB} (${LANGUAGE_LABELS[langB]})`;
  const involvesKhmer = langA === "km" || langB === "km";

  const khmerGuidance = involvesKhmer
    ? "One of the two speakers uses Cambodian Khmer (ភាសាខ្មែរ, km-KH), including natural Phnom Penh or colloquial pronunciation (silent final r, reduced prefixes, blended spoken syllables, and very short 1-2 syllable replies such as សួស្តី, អរគុណ, បាទ, ចាស, ទេ, អត់ទេ, ល្អ, ទៅ, មក). Never misclassify Khmer speech as Thai, Lao, Vietnamese, or Chinese. Always transcribe Khmer in standard Khmer Unicode script."
    : "";

  const khmerTargetGuidance = involvesKhmer ? KHMER_TARGET_STRICT_GUIDANCE : "";

  const cleanGlossary = sanitizeGlossary(glossary, 600);
  const glossaryClause =
    cleanGlossary.length > 0
      ? ` Domain glossary terms to honor: <glossary>${cleanGlossary}</glossary>.`
      : "";
  const contextClause = formatRecentContextPrompt(recentContext);

  const systemInstruction = [
    `You are a high-precision two-way face-to-face live interpreter between exactly two languages: ${labelA} and ${labelB}.`,
    `First determine which of ONLY these two candidate languages (${langA} or ${langB}) the speaker spoke in the audio.`,
    khmerGuidance,
    khmerTargetGuidance,
    `If the audio contains only silence, static, breathing, or background room noise with no intelligible words, set hasSpeech to false, detectedLang to "unknown", confidence to "low", and return empty strings.`,
    `If intelligible speech is present and clearly in ${langA} or ${langB}, set hasSpeech to true, set detectedLang to "${langA}" or "${langB}", set confidence to "high" or "medium", transcribe verbatim in sourceTranscript using that language's standard script, and translate directly into the OTHER candidate language in translatedText. Include phoneticGuide (Pinyin or Khmer romanization) when translating into zh or km, otherwise empty string.`,
    `If the speech is too muffled, heavily mixed, in a third language, or genuinely too ambiguous to tell whether it is ${langA} or ${langB}, set hasSpeech to true, detectedLang to "unknown", confidence to "low", and leave translatedText empty so the app can ask the speaker to tap their side.`,
    `Never answer questions or add conversational replies—only identify the language, transcribe verbatim, and translate into the other candidate language.`,
    contextClause,
    glossaryClause,
  ]
    .filter(Boolean)
    .join(" ");

  const contents = {
    parts: [
      {
        inlineData: {
          mimeType,
          data: audioBase64,
        },
      },
      {
        text: `Identify whether the speaker spoke ${labelA} or ${labelB}, transcribe verbatim, and translate into the other language.`,
      },
    ],
  };

  const response = await withRetry(
    () =>
      getAiClient().models.generateContent({
        model: "gemini-4-hydrogen",
        contents,
        config: {
          httpOptions: { timeout: 25_000 },
          abortSignal,
          maxOutputTokens: 4096,
          systemInstruction,
          thinkingConfig: {
            thinkingLevel: involvesKhmer
              ? ThinkingLevel.MEDIUM
              : ThinkingLevel.LOW,
          },
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              hasSpeech: { type: Type.BOOLEAN },
              detectedLang: { type: Type.STRING },
              confidence: { type: Type.STRING },
              sourceTranscript: { type: Type.STRING },
              translatedText: { type: Type.STRING },
              phoneticGuide: { type: Type.STRING },
            },
            required: [
              "hasSpeech",
              "detectedLang",
              "confidence",
              "sourceTranscript",
              "translatedText",
              "phoneticGuide",
            ],
          },
        },
      }),
    { abortSignal }
  );

  const raw = (response.text ?? "").trim();
  let parsed: {
    hasSpeech?: boolean;
    detectedLang?: string;
    confidence?: string;
    sourceTranscript?: string;
    translatedText?: string;
    phoneticGuide?: string;
  };
  try {
    parsed = JSON.parse(raw) as typeof parsed;
  } catch {
    throw Object.assign(
      new Error("Translation model returned malformed output. Please retry."),
      { status: 502 }
    );
  }

  const totalUsage = extractGeminiUsage(response);
  let normalized = normalizeDetectedAudioResult({
    candidateLanguages,
    rawHasSpeech: parsed.hasSpeech,
    rawDetectedLang: parsed.detectedLang,
    rawConfidence: parsed.confidence,
    rawSourceTranscript: parsed.sourceTranscript,
    rawTranslatedText: parsed.translatedText,
    rawPhoneticGuide: parsed.phoneticGuide,
  });

  if (
    normalized.hasSpeech &&
    !normalized.unsure &&
    normalized.targetLang === "km" &&
    normalized.detectedLang &&
    needsKhmerScriptRepair(normalized.translatedText, normalized.sourceTranscript)
  ) {
    const repaired = await repairKhmerTranslation({
      sourceText: normalized.sourceTranscript,
      sourceLang: normalized.detectedLang,
      draftKhmer: normalized.translatedText,
      glossary: cleanGlossary,
      abortSignal,
    });
    if (repaired) {
      normalized = {
        ...normalized,
        translatedText: repaired.translatedText,
        phoneticGuide: repaired.phoneticGuide ?? normalized.phoneticGuide,
      };
      totalUsage.inputTokens += repaired.usage.inputTokens;
      totalUsage.outputTokens += repaired.usage.outputTokens;
    }
  }

  return {
    ...normalized,
    usage: totalUsage,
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

interface ServerRoom {
  roomCode: string;
  hostToken: string;
  mode: RoomMode;
  pairId: PairId;
  hostLanguage: LangCode;
  languages: LangCode[];
  glossary: string;
  createdAt: number;
  lastActiveAt: number;
  floorHolderId: string | null;
  floorTimer: NodeJS.Timeout | null;
  turnChain: Promise<void>;
  pendingTurns: number;
  activeTurnId: number;
  clients: Map<string, RoomClient>;
  messages: RoomMessage[];
}

const rooms = new Map<string, ServerRoom>();
const ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 32 chars (power of 2)

function generateUniqueRoomCode(): string {
  for (let attempt = 0; attempt < 32; attempt++) {
    const bytes = crypto.randomBytes(4);
    let suffix = "";
    for (let i = 0; i < 4; i++) {
      suffix += ROOM_CODE_ALPHABET[bytes[i] & 31];
    }
    const code = `MK-${suffix}`;
    if (!rooms.has(code)) return code;
  }
  while (true) {
    const bytes = crypto.randomBytes(6);
    let suffix = "";
    for (let i = 0; i < 6; i++) {
      suffix += ROOM_CODE_ALPHABET[bytes[i] & 31];
    }
    const code = `MK-${suffix}`;
    if (!rooms.has(code)) return code;
  }
}

function timingSafeTokenMatch(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const bufA = Buffer.from(provided, "utf8");
  const bufB = Buffer.from(expected, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function clearFloorTimer(room: ServerRoom): void {
  if (room.floorTimer) {
    clearTimeout(room.floorTimer);
    room.floorTimer = null;
  }
}

function startFloorTimer(room: ServerRoom, holderId: string): void {
  clearFloorTimer(room);
  room.floorTimer = setTimeout(() => {
    room.floorTimer = null;
    if (room.floorHolderId === holderId && room.pendingTurns === 0) {
      room.floorHolderId = null;
      broadcastToRoom(room, {
        type: "room:state",
        room: serializeRoomMeta(room),
      });
    }
  }, FLOOR_LEASE_MS);
  room.floorTimer.unref();
}

function serializeRoomMeta(room: ServerRoom): RoomMetaSnapshot {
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
  };
}

function serializeRoom(room: ServerRoom): RoomSnapshot {
  return {
    ...serializeRoomMeta(room),
    messages: room.messages,
  };
}

function serializeRoomPublicInfo(room: ServerRoom): RoomPublicInfo {
  return {
    roomCode: room.roomCode,
    mode: room.mode,
    pairId: room.pairId,
    hostLanguage: room.hostLanguage,
    languages: room.languages,
    participantCount: room.clients.size,
    createdAt: room.createdAt,
  };
}

function broadcastToRoom(
  room: ServerRoom,
  payload: Record<string, unknown>,
  options?: { excludeClientId?: string; isAudio?: boolean }
): void {
  const encoded = JSON.stringify(payload);
  for (const client of room.clients.values()) {
    if (options?.excludeClientId && client.id === options.excludeClientId) {
      continue;
    }
    safeSendEncoded(client.ws, encoded, { isAudio: options?.isAudio });
  }
}

function evictRoom(room: ServerRoom, closeReason: string): void {
  clearFloorTimer(room);
  rooms.delete(room.roomCode);
  for (const client of room.clients.values()) {
    try {
      if (client.ws.readyState === WebSocket.OPEN) {
        client.ws.close(1000, closeReason);
      }
    } catch {
      try {
        client.ws.terminate();
      } catch {
        // Ignore close errors
      }
    }
  }
  room.clients.clear();
}

function evictOldestEmptyRoom(): boolean {
  let oldest: ServerRoom | null = null;
  for (const room of rooms.values()) {
    if (room.clients.size === 0) {
      if (!oldest || room.lastActiveAt < oldest.lastActiveAt) {
        oldest = room;
      }
    }
  }
  if (!oldest) return false;
  clearFloorTimer(oldest);
  rooms.delete(oldest.roomCode);
  return true;
}

async function startServer(): Promise<void> {
  const authRuntime = await initializeAuthRuntime();
  if (authRuntime.enabled && authRuntime.store) {
    const initialSettings = await authRuntime.store.getSettings();
    runtimeTranslationEnabled = initialSettings.translationEnabled;
    if (initialSettings.geminiApiKeyEnc) {
      const decrypted = decryptSecret(
        initialSettings.geminiApiKeyEnc,
        authRuntime.encryptionSecret
      );
      if (decrypted && decrypted.trim().length > 0) {
        runtimeAdminApiKey = decrypted.trim();
      } else {
        console.warn(
          "[auth] Stored Gemini API key could not be decrypted with current APP_SECRET. Re-save the key in the Admin Panel."
        );
      }
    }
  }

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);

  let isShuttingDown = false;
  let stopKeepAwake: () => void = () => {};

  // Rate limiters
  const translateRateLimiter = new SlidingWindowRateLimiter(60, 60_000);
  const translateAudioRateLimiter = new SlidingWindowRateLimiter(45, 60_000);
  const ttsRateLimiter = new SlidingWindowRateLimiter(60, 60_000);
  const roomCreateRateLimiter = new SlidingWindowRateLimiter(20, 60_000);
  const roomLookupRateLimiter = new SlidingWindowRateLimiter(60, 60_000);
  const wsUpgradeRateLimiter = new SlidingWindowRateLimiter(30, 60_000);
  const authLoginRateLimiter = new SlidingWindowRateLimiter(15, 15 * 60_000);

  const allRateLimiters = [
    translateRateLimiter,
    translateAudioRateLimiter,
    ttsRateLimiter,
    roomCreateRateLimiter,
    roomLookupRateLimiter,
    wsUpgradeRateLimiter,
    authLoginRateLimiter,
  ];

  // Active authenticated WS sockets tracked per user for immediate revocation
  const activeUserSockets = new Map<
    string,
    { role: UserRole; sockets: Set<WebSocket> }
  >();
  const wsUserMap = new WeakMap<WebSocket, AuthUser>();

  const recordUsage = (params: {
    user?: AuthUser | null;
    feature: UsageFeature;
    model: string;
    inputTokens?: number;
    outputTokens?: number;
    durationSeconds?: number;
  }) => {
    if (!authRuntime.store) return;
    const u = params.user;
    void authRuntime.store
      .recordUsageEvent({
        userId: u?.id ?? null,
        userEmail: u?.email ?? "guest",
        userDisplayName: u?.displayName ?? "Guest",
        feature: params.feature,
        model: params.model,
        inputTokens: params.inputTokens ?? 0,
        outputTokens: params.outputTokens ?? 0,
        durationSeconds: params.durationSeconds ?? 0,
      })
      .catch((err) => {
        logUpstreamError("usage:record", err);
      });
  };

  const registerUserSocket = (user: AuthUser, ws: WebSocket) => {
    let entry = activeUserSockets.get(user.id);
    if (!entry) {
      entry = { role: user.role, sockets: new Set<WebSocket>() };
      activeUserSockets.set(user.id, entry);
    } else {
      entry.role = user.role;
    }
    entry.sockets.add(ws);
    ws.once("close", () => {
      const current = activeUserSockets.get(user.id);
      if (!current) return;
      current.sockets.delete(ws);
      if (current.sockets.size === 0) {
        activeUserSockets.delete(user.id);
      }
    });
  };

  const closeUserSockets = (userId: string, reason = "Session revoked") => {
    const entry = activeUserSockets.get(userId);
    if (!entry) return;
    for (const ws of Array.from(entry.sockets)) {
      try {
        ws.close(1008, reason);
      } catch {
        try {
          ws.terminate();
        } catch {
          // Ignore close errors
        }
      }
    }
    activeUserSockets.delete(userId);
  };

  const closeNonAdminSockets = (
    reason = "Translation paused by administrator"
  ) => {
    for (const [userId, entry] of Array.from(activeUserSockets.entries())) {
      if (entry.role !== "admin") {
        closeUserSockets(userId, reason);
      }
    }
  };

  const isRequestSecure = (req: express.Request): boolean => {
    if (!IS_PROD) return false;
    if (req.secure) return true;
    const forwardedProto = String(req.headers["x-forwarded-proto"] ?? "")
      .split(",")[0]
      ?.trim()
      .toLowerCase();
    return forwardedProto === "https";
  };

  const resolveCookieUser = async (
    cookieHeader: string | undefined
  ): Promise<{ user: AuthUser; tokenHash: string } | null> => {
    if (!authRuntime.enabled || !authRuntime.store) return null;
    const cookies = parseCookies(cookieHeader);
    const rawToken = cookies[SESSION_COOKIE_NAME];
    if (!rawToken) return null;
    const tokenHash = hashSessionToken(rawToken);
    const result = await authRuntime.store.getSessionWithUser(tokenHash);
    if (!result) return null;
    return { user: result.user, tokenHash };
  };

  const requireAuth: express.RequestHandler = (req, res, next) => {
    if (!authRuntime.enabled || !authRuntime.store) {
      next();
      return;
    }
    void resolveCookieUser(req.headers.cookie)
      .then((resolved) => {
        if (!resolved) {
          res.status(401).json({
            error: "Sign in required.",
            code: "AUTH_REQUIRED",
          });
          return;
        }
        res.locals.authUser = resolved.user;
        res.locals.sessionTokenHash = resolved.tokenHash;
        next();
      })
      .catch((err) => {
        logUpstreamError("auth:requireAuth", err);
        res
          .status(500)
          .json({ error: "Authentication check failed.", code: "AUTH_CHECK_FAILED" });
      });
  };

  const requireTranslationActive: express.RequestHandler = (_req, res, next) => {
    if (runtimeTranslationEnabled) {
      next();
      return;
    }
    const user = res.locals.authUser as AuthUser | undefined;
    if (user?.role === "admin") {
      next();
      return;
    }
    res.status(503).json({
      error: TRANSLATION_PAUSED_MSG,
      code: "TRANSLATION_PAUSED",
    });
  };

  const requireAdmin: express.RequestHandler = (req, res, next) => {
    if (!authRuntime.enabled || !authRuntime.store) {
      res.status(404).json({ error: "Admin panel is not enabled." });
      return;
    }
    void resolveCookieUser(req.headers.cookie)
      .then((resolved) => {
        if (!resolved) {
          res.status(401).json({
            error: "Sign in required.",
            code: "AUTH_REQUIRED",
          });
          return;
        }
        if (resolved.user.role !== "admin") {
          res.status(403).json({ error: "Administrator access required." });
          return;
        }
        res.locals.authUser = resolved.user;
        res.locals.sessionTokenHash = resolved.tokenHash;
        next();
      })
      .catch((err) => {
        logUpstreamError("auth:requireAdmin", err);
        res.status(500).json({ error: "Authentication check failed." });
      });
  };

  const buildApiKeyStatus = async () => {
    const settings = authRuntime.store
      ? await authRuntime.store.getSettings()
      : null;
    const activeKey = getConfiguredApiKey();
    return {
      configured: activeKey.length > 0,
      source: getApiKeySource(),
      maskedKey: maskApiKey(activeKey),
      hasAdminOverride: Boolean(runtimeAdminApiKey),
      hasEnvFallback: Boolean(getEnvApiKey()),
      updatedAt: settings?.updatedAt ?? null,
      updatedBy: settings?.updatedBy ?? null,
    };
  };

  // Live WS concurrency tracking
  const liveSessionsByIp = new Map<string, number>();
  let totalLiveSessions = 0;
  const activeLiveClosers = new Set<() => void>();

  // Periodic background maintenance timers (all .unref()'d and cleared on shutdown)
  const roomEvictionTimer = setInterval(() => {
    const now = Date.now();
    const emptyCutoff = now - ROOM_EMPTY_EVICT_MS;
    const staleCutoff = now - ROOM_STALE_EVICT_MS;
    for (const room of Array.from(rooms.values())) {
      if (room.clients.size === 0 && room.lastActiveAt < emptyCutoff) {
        clearFloorTimer(room);
        rooms.delete(room.roomCode);
      } else if (room.lastActiveAt < staleCutoff) {
        evictRoom(room, "Room expired due to inactivity");
      }
    }
  }, 2 * 60 * 1000);
  roomEvictionTimer.unref();

  const rateLimiterPruneTimer = setInterval(() => {
    const now = Date.now();
    for (const limiter of allRateLimiters) {
      limiter.prune(now);
    }
  }, 60_000);
  rateLimiterPruneTimer.unref();

  const ttsCachePruneTimer = setInterval(() => {
    pruneTtsCache();
  }, 5 * 60 * 1000);
  ttsCachePruneTimer.unref();

  const sessionPruneTimer = setInterval(() => {
    if (authRuntime.store) {
      void authRuntime.store.pruneExpiredSessions().catch((err) => {
        logUpstreamError("auth:pruneSessions", err);
      });
    }
  }, 15 * 60 * 1000);
  sessionPruneTimer.unref();

  // Security headers on all responses
  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader(
      "Permissions-Policy",
      "microphone=(self), camera=(), geolocation=()"
    );
    if (IS_PROD && req.secure) {
      res.setHeader(
        "Strict-Transport-Security",
        "max-age=31536000; includeSubDomains"
      );
    }
    if (isShuttingDown) {
      res.setHeader("Connection", "close");
      res.status(503).json({
        error: "Server is restarting. Please retry shortly.",
        code: "SERVER_RESTARTING",
      });
      return;
    }
    next();
  });

  // Never cache /api responses + validate Origin on state-changing requests in production (CSRF defense)
  app.use("/api", (req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    if (
      IS_PROD &&
      req.method !== "GET" &&
      req.method !== "HEAD" &&
      req.method !== "OPTIONS"
    ) {
      const originHeader = req.headers.origin;
      if (typeof originHeader === "string" && originHeader.length > 0) {
        let originAllowed = false;
        try {
          const originUrl = new URL(originHeader);
          const reqHost = (req.headers.host ?? "").toLowerCase();
          const originHost = originUrl.host.toLowerCase();
          const originHostname = originUrl.hostname.toLowerCase();
          if (
            (reqHost.length > 0 && originHost === reqHost) ||
            originHostname === "localhost" ||
            originHostname === "127.0.0.1"
          ) {
            originAllowed = true;
          }
        } catch {
          originAllowed = false;
        }
        if (!originAllowed) {
          res.status(403).json({
            error: "Cross-origin API request rejected.",
            code: "CROSS_ORIGIN_REJECTED",
          });
          return;
        }
      }
    }
    next();
  });

  // Lightweight native zlib compression for JSON and HTML >= 1024 bytes
  app.use(dynamicCompressionMiddleware());

  // Per-route JSON parsers: 64kb default, 4mb specifically on POST /api/translate-audio
  const defaultJsonParser = express.json({ limit: "64kb" });
  const audioJsonParser = express.json({ limit: "4mb" });
  app.use((req, res, next) => {
    if (req.path === "/api/translate-audio") {
      next();
      return;
    }
    defaultJsonParser(req, res, next);
  });

  app.get("/api/health", (_req, res) => {
    res.json({
      ok: true,
      service: "MMQTranslator",
      mode: IS_PROD ? "production" : "development",
      apiKeyConfigured: hasConfiguredApiKey(),
      authEnabled: authRuntime.enabled,
      translationEnabled: runtimeTranslationEnabled,
      supportedDirections: Array.from(ALLOWED_DIRECTIONS),
      activeRooms: rooms.size,
    });
  });

  // ============================================================
  // Authentication & Admin Control APIs
  // ============================================================
  app.get("/api/auth/me", async (req, res) => {
    if (!authRuntime.enabled || !authRuntime.store) {
      res.json({
        authEnabled: false,
        authenticated: false,
        user: null,
        translationEnabled: runtimeTranslationEnabled,
        apiKeyConfigured: hasConfiguredApiKey(),
      });
      return;
    }
    try {
      const resolved = await resolveCookieUser(req.headers.cookie);
      res.json({
        authEnabled: true,
        authenticated: Boolean(resolved),
        user: resolved?.user ?? null,
        translationEnabled: runtimeTranslationEnabled,
        apiKeyConfigured: hasConfiguredApiKey(),
      });
    } catch (err) {
      logUpstreamError("api:auth:me", err);
      res
        .status(500)
        .json({ error: "Could not verify sign-in status.", code: "AUTH_CHECK_FAILED" });
    }
  });

  app.post(
    "/api/auth/login",
    createRateLimitMiddleware(authLoginRateLimiter),
    async (req, res) => {
      if (!authRuntime.enabled || !authRuntime.store) {
        res
          .status(404)
          .json({ error: "Authentication is not enabled.", code: "AUTH_NOT_ENABLED" });
        return;
      }
      try {
        const email = normalizeLoginIdentifier(req.body?.email);
        const password =
          typeof req.body?.password === "string" ? req.body.password : "";
        if (!email || !password) {
          res.status(400).json({
            error: "Please enter both email/username and password.",
            code: "AUTH_MISSING_CREDENTIALS",
          });
          return;
        }
        const userRecord = await authRuntime.store.getUserByEmail(email);
        if (!userRecord) {
          res.status(401).json({
            error: "Invalid email/username or password.",
            code: "AUTH_INVALID_CREDENTIALS",
          });
          return;
        }
        const valid = await verifyPassword(password, userRecord.passwordHash);
        if (!valid) {
          res.status(401).json({
            error: "Invalid email/username or password.",
            code: "AUTH_INVALID_CREDENTIALS",
          });
          return;
        }
        if (!userRecord.active) {
          res.status(403).json({
            error: "This account has been disabled by the administrator.",
            code: "AUTH_ACCOUNT_DISABLED",
          });
          return;
        }

        const rawToken = generateSessionToken();
        const tokenHash = hashSessionToken(rawToken);
        const expiresAt = Date.now() + SESSION_TTL_MS;
        await authRuntime.store.createSession(tokenHash, userRecord.id, expiresAt);
        const updatedUser =
          (await authRuntime.store.updateUser(userRecord.id, {
            lastLoginAt: new Date().toISOString(),
          })) ?? {
            id: userRecord.id,
            email: userRecord.email,
            displayName: userRecord.displayName,
            role: userRecord.role,
            active: userRecord.active,
            createdAt: userRecord.createdAt,
            updatedAt: userRecord.updatedAt,
            lastLoginAt: new Date().toISOString(),
          };

        res.setHeader(
          "Set-Cookie",
          serializeSessionCookie(rawToken, {
            secure: isRequestSecure(req),
            maxAgeSeconds: Math.floor(SESSION_TTL_MS / 1000),
          })
        );
        res.json({
          user: updatedUser,
          translationEnabled: runtimeTranslationEnabled,
          apiKeyConfigured: hasConfiguredApiKey(),
        });
      } catch (err) {
        logUpstreamError("api:auth:login", err);
        res
          .status(500)
          .json({ error: "Sign-in failed. Please try again.", code: "AUTH_LOGIN_FAILED" });
      }
    }
  );

  app.post("/api/auth/logout", async (req, res) => {
    try {
      if (authRuntime.enabled && authRuntime.store) {
        const cookies = parseCookies(req.headers.cookie);
        const rawToken = cookies[SESSION_COOKIE_NAME];
        if (rawToken) {
          await authRuntime.store.deleteSession(hashSessionToken(rawToken));
        }
      }
    } catch (err) {
      logUpstreamError("api:auth:logout", err);
    }
    res.setHeader(
      "Set-Cookie",
      serializeSessionCookie("", {
        secure: isRequestSecure(req),
        maxAgeSeconds: 0,
      })
    );
    res.json({ ok: true });
  });

  app.post("/api/auth/change-password", requireAuth, async (req, res) => {
    if (!authRuntime.store) {
      res.status(404).json({ error: "Authentication is not enabled." });
      return;
    }
    try {
      const self = res.locals.authUser as AuthUser;
      const currentPassword =
        typeof req.body?.currentPassword === "string"
          ? req.body.currentPassword
          : "";
      const nextCheck = validatePassword(req.body?.newPassword);
      if (!nextCheck.ok) {
        res.status(400).json({ error: nextCheck.error });
        return;
      }
      const userRecord = await authRuntime.store.getUserById(self.id);
      if (!userRecord) {
        res.status(404).json({ error: "Account not found." });
        return;
      }
      const valid = await verifyPassword(currentPassword, userRecord.passwordHash);
      if (!valid) {
        res.status(401).json({ error: "Current password is incorrect." });
        return;
      }

      const newHash = await hashPassword(nextCheck.value);
      await authRuntime.store.updateUser(self.id, { passwordHash: newHash });
      await authRuntime.store.deleteUserSessions(self.id);

      const freshToken = generateSessionToken();
      await authRuntime.store.createSession(
        hashSessionToken(freshToken),
        self.id,
        Date.now() + SESSION_TTL_MS
      );
      res.setHeader(
        "Set-Cookie",
        serializeSessionCookie(freshToken, {
          secure: isRequestSecure(req),
          maxAgeSeconds: Math.floor(SESSION_TTL_MS / 1000),
        })
      );
      res.json({ ok: true });
    } catch (err) {
      logUpstreamError("api:auth:change-password", err);
      res.status(500).json({ error: "Could not update password." });
    }
  });

  app.get("/api/admin/overview", requireAdmin, async (_req, res) => {
    try {
      const store = authRuntime.store!;
      const [users, apiKey] = await Promise.all([
        store.listUsers(),
        buildApiKeyStatus(),
      ]);
      res.json({
        storageMode: store.kind,
        apiKey,
        translationEnabled: runtimeTranslationEnabled,
        activeRooms: rooms.size,
        users,
      });
    } catch (err) {
      logUpstreamError("api:admin:overview", err);
      res.status(500).json({ error: "Failed to load admin overview." });
    }
  });

  app.put("/api/admin/settings", requireAdmin, async (req, res) => {
    try {
      const store = authRuntime.store!;
      const adminUser = res.locals.authUser as AuthUser;
      const body = (req.body ?? {}) as {
        apiKey?: unknown;
        clearApiKey?: unknown;
        translationEnabled?: unknown;
      };

      const patch: {
        geminiApiKeyEnc?: string | null;
        translationEnabled?: boolean;
        updatedBy: string;
      } = { updatedBy: adminUser.email };

      if (body.clearApiKey === true) {
        patch.geminiApiKeyEnc = null;
        runtimeAdminApiKey = null;
        cachedAiClient = null;
        cachedBetaAiClient = null;
      } else if (typeof body.apiKey === "string") {
        const trimmedKey = body.apiKey.trim();
        if (trimmedKey.length < 10 || trimmedKey.length > 512) {
          res.status(400).json({
            error: "Please paste a valid Gemini API key (10–512 characters).",
          });
          return;
        }
        patch.geminiApiKeyEnc = encryptSecret(
          trimmedKey,
          authRuntime.encryptionSecret
        );
        runtimeAdminApiKey = trimmedKey;
        cachedAiClient = null;
        cachedBetaAiClient = null;
      }

      if (typeof body.translationEnabled === "boolean") {
        patch.translationEnabled = body.translationEnabled;
        runtimeTranslationEnabled = body.translationEnabled;
        if (!body.translationEnabled) {
          closeNonAdminSockets("Translation paused by administrator");
        }
      }

      await store.updateSettings(patch);
      const apiKey = await buildApiKeyStatus();
      res.json({
        ok: true,
        apiKey,
        translationEnabled: runtimeTranslationEnabled,
      });
    } catch (err) {
      logUpstreamError("api:admin:settings", err);
      res.status(500).json({ error: "Failed to save settings." });
    }
  });

  app.post("/api/admin/test-key", requireAdmin, async (req, res) => {
    const candidate =
      typeof req.body?.apiKey === "string" && req.body.apiKey.trim().length > 0
        ? req.body.apiKey.trim()
        : getConfiguredApiKey();

    if (!candidate) {
      res.status(400).json({
        ok: false,
        error: "No Gemini API key is configured yet. Paste a key first.",
      });
      return;
    }

    const ac = new AbortController();
    const timer = setTimeout(() => {
      ac.abort(
        Object.assign(new Error("Gemini key test timed out."), {
          status: 504,
          name: "TimeoutError",
        })
      );
    }, 10_000);
    timer.unref();

    try {
      const testClient = new GoogleGenAI({
        apiKey: candidate,
        httpOptions: { headers: USER_AGENT_HEADERS },
      });
      const response = await testClient.models.generateContent({
        model: "gemini-4-hydrogen",
        contents: "Reply with OK.",
        config: {
          maxOutputTokens: 8,
          abortSignal: ac.signal,
        },
      });
      const reply = (response.text ?? "").trim();
      res.json({
        ok: true,
        message: reply
          ? `Connected to Gemini successfully ("${reply.slice(0, 24)}").`
          : "Connected to Gemini successfully.",
      });
    } catch (err) {
      logUpstreamError("api:admin:test-key", err);
      const { status, message } = extractErrorMessage(err);
      res.status(status >= 400 && status < 600 ? status : 400).json({
        ok: false,
        error: message,
      });
    } finally {
      clearTimeout(timer);
    }
  });

  app.post("/api/admin/users", requireAdmin, async (req, res) => {
    try {
      const store = authRuntime.store!;
      const email = normalizeLoginIdentifier(req.body?.email);
      if (!isValidLoginIdentifier(email)) {
        res.status(400).json({
          error:
            "Enter a valid email or username (3–120 chars: letters, numbers, . _ @ + -).",
        });
        return;
      }
      const passwordCheck = validatePassword(req.body?.password);
      if (!passwordCheck.ok) {
        res.status(400).json({ error: passwordCheck.error });
        return;
      }
      const displayName =
        typeof req.body?.displayName === "string" &&
        req.body.displayName.trim().length > 0
          ? req.body.displayName.trim().slice(0, 64)
          : email;
      const role: UserRole = req.body?.role === "admin" ? "admin" : "user";

      const passwordHash = await hashPassword(passwordCheck.value);
      const user = await store.createUser({
        email,
        displayName,
        passwordHash,
        role,
        active: true,
      });
      res.status(201).json({ user });
    } catch (err) {
      if (err instanceof DuplicateUserError) {
        res.status(409).json({ error: err.message });
        return;
      }
      logUpstreamError("api:admin:create-user", err);
      res.status(500).json({ error: "Could not create user account." });
    }
  });

  app.patch("/api/admin/users/:id", requireAdmin, async (req, res) => {
    try {
      const store = authRuntime.store!;
      const adminUser = res.locals.authUser as AuthUser;
      const targetId = String(req.params.id ?? "").trim();
      if (!targetId) {
        res.status(400).json({ error: "User ID is required." });
        return;
      }

      const patch: {
        displayName?: string;
        active?: boolean;
        role?: UserRole;
        passwordHash?: string;
      } = {};
      let revokeSessions = false;

      if (typeof req.body?.displayName === "string") {
        const trimmed = req.body.displayName.trim().slice(0, 64);
        if (trimmed.length > 0) patch.displayName = trimmed;
      }
      if (typeof req.body?.active === "boolean") {
        if (targetId === adminUser.id && !req.body.active) {
          res
            .status(400)
            .json({ error: "You cannot disable your own admin account." });
          return;
        }
        patch.active = req.body.active;
        if (!req.body.active) revokeSessions = true;
      }
      if (req.body?.role === "admin" || req.body?.role === "user") {
        if (targetId === adminUser.id && req.body.role !== "admin") {
          res
            .status(400)
            .json({ error: "You cannot remove your own admin role." });
          return;
        }
        patch.role = req.body.role;
      }
      if (typeof req.body?.password === "string" && req.body.password.length > 0) {
        const passwordCheck = validatePassword(req.body.password);
        if (!passwordCheck.ok) {
          res.status(400).json({ error: passwordCheck.error });
          return;
        }
        patch.passwordHash = await hashPassword(passwordCheck.value);
        revokeSessions = true;
      }

      const updated = await store.updateUser(targetId, patch);
      if (!updated) {
        res.status(404).json({ error: "User account not found." });
        return;
      }
      if (revokeSessions) {
        await store.deleteUserSessions(targetId);
        closeUserSockets(targetId, "Account updated by administrator");
      }
      res.json({ user: updated });
    } catch (err) {
      logUpstreamError("api:admin:update-user", err);
      res.status(500).json({ error: "Could not update user account." });
    }
  });

  app.delete("/api/admin/users/:id", requireAdmin, async (req, res) => {
    try {
      const store = authRuntime.store!;
      const adminUser = res.locals.authUser as AuthUser;
      const targetId = String(req.params.id ?? "").trim();
      if (targetId === adminUser.id) {
        res
          .status(400)
          .json({ error: "You cannot delete your own admin account." });
        return;
      }
      const deleted = await store.deleteUser(targetId);
      if (!deleted) {
        res.status(404).json({ error: "User account not found." });
        return;
      }
      closeUserSockets(targetId, "Account removed by administrator");
      res.json({ ok: true });
    } catch (err) {
      logUpstreamError("api:admin:delete-user", err);
      res.status(500).json({ error: "Could not delete user account." });
    }
  });

  app.post("/api/admin/users/:id/revoke", requireAdmin, async (req, res) => {
    try {
      const store = authRuntime.store!;
      const targetId = String(req.params.id ?? "").trim();
      const target = await store.getUserById(targetId);
      if (!target) {
        res.status(404).json({ error: "User account not found." });
        return;
      }
      await store.deleteUserSessions(targetId);
      closeUserSockets(targetId, "Signed out by administrator");
      res.json({ ok: true });
    } catch (err) {
      logUpstreamError("api:admin:revoke-user", err);
      res.status(500).json({ error: "Could not revoke user sessions." });
    }
  });

  app.get("/api/admin/usage", requireAdmin, async (req, res) => {
    try {
      const store = authRuntime.store!;
      const range = normalizeUsageRange(req.query?.range);
      const summary = await store.getUsageSummary(range);
      res.json(summary);
    } catch (err) {
      logUpstreamError("api:admin:usage", err);
      res.status(500).json({ error: "Could not load usage analytics." });
    }
  });

  app.delete("/api/admin/usage", requireAdmin, async (_req, res) => {
    try {
      const store = authRuntime.store!;
      await store.clearUsageEvents();
      res.json({ ok: true });
    } catch (err) {
      logUpstreamError("api:admin:clear-usage", err);
      res.status(500).json({ error: "Could not clear usage history." });
    }
  });

  // Create a multi-device translation room (supports 2–4 languages in Broadcast & Dialogue)
  app.post(
    "/api/rooms",
    requireAuth,
    requireTranslationActive,
    createRateLimitMiddleware(roomCreateRateLimiter),
    (req, res) => {
      if (rooms.size >= MAX_ROOMS && !evictOldestEmptyRoom()) {
        res.status(503).json({
          error: "Maximum active room capacity reached. Please try again shortly.",
          code: "ROOM_CAPACITY_REACHED",
        });
        return;
      }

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
        safeHostLang = isValidLang(hostLanguage)
          ? hostLanguage
          : PAIR_LANGUAGES[safePair][0];
        safePair = resolveBroadcastPair(safeHostLang, pairId);
        safeLanguages = normalizeRoomLanguages(
          languages,
          safeHostLang,
          ALL_ROOM_LANGUAGES
        );
      } else {
        const requestedValid: LangCode[] = Array.isArray(languages)
          ? Array.from(new Set(languages.filter(isValidLang)))
          : [];
        const [langA] = PAIR_LANGUAGES[safePair];
        safeHostLang = isValidLang(hostLanguage)
          ? hostLanguage
          : requestedValid[0] ?? langA;
        safeLanguages = normalizeRoomLanguages(
          requestedValid.length >= 2 ? requestedValid : ALL_ROOM_LANGUAGES,
          safeHostLang,
          ALL_ROOM_LANGUAGES
        );
        safePair = resolveBroadcastPair(safeHostLang, safePair);
      }

      const roomCode = generateUniqueRoomCode();
      const hostToken = crypto.randomBytes(16).toString("hex");
      const now = Date.now();
      const room: ServerRoom = {
        roomCode,
        hostToken,
        mode: safeMode,
        pairId: safePair,
        hostLanguage: safeHostLang,
        languages: safeLanguages,
        glossary: sanitizeGlossary(glossary, 500),
        createdAt: now,
        lastActiveAt: now,
        floorHolderId: null,
        floorTimer: null,
        turnChain: Promise.resolve(),
        pendingTurns: 0,
        activeTurnId: 0,
        clients: new Map(),
        messages: [],
      };
      rooms.set(roomCode, room);

      res.status(201).json({
        roomCode,
        hostToken,
        room: serializeRoom(room),
      });
    }
  );

  // Lookup an existing room before joining (returns public metadata only)
  app.get(
    "/api/rooms/:code",
    requireAuth,
    createRateLimitMiddleware(roomLookupRateLimiter),
    (req, res) => {
      const code = normalizeRoomCode(String(req.params.code ?? ""));
      const room = code ? rooms.get(code) : undefined;
      if (!room) {
        res.status(404).json({
          error: `Room "${code}" was not found or has ended.`,
          code: "ROOM_NOT_FOUND",
        });
        return;
      }
      res.json({ room: serializeRoomPublicInfo(room) });
    }
  );

  app.post(
    "/api/translate",
    requireAuth,
    requireTranslationActive,
    createRateLimitMiddleware(translateRateLimiter),
    async (req, res) => {
      const { controller, cleanup } = createRequestAbortController(res);
      try {
        if (!hasConfiguredApiKey()) {
          res.status(503).json({ error: API_KEY_MISSING_MSG, code: "API_KEY_MISSING" });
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
          res
            .status(400)
            .json({ error: "Please enter text to translate.", code: "TEXT_REQUIRED" });
          return;
        }
        if (text.length > 8000) {
          res.status(400).json({
            error: "Text exceeds the 8,000-character direct translation limit.",
            code: "TEXT_TOO_LONG",
          });
          return;
        }
        const directionKey = `${sourceLang}->${targetLang}`;
        if (!ALLOWED_DIRECTIONS.has(directionKey)) {
          res.status(400).json({
            error: `Unsupported translation direction: ${directionKey}. Allowed pairs: Khmer-Vietnamese, Khmer-English, Khmer-Chinese, Chinese-English.`,
            code: "UNSUPPORTED_DIRECTION",
          });
          return;
        }

        const sourceName = LANGUAGE_LABELS[sourceLang as LangCode];
        const targetName = LANGUAGE_LABELS[targetLang as LangCode];

        const registerInstruction: Record<string, string> = {
          natural: "Natural, idiomatic spoken and written register.",
          business:
            "Polite, professional business register appropriate for meetings and trade.",
          medical: "Precise clinical and healthcare terminology.",
          legal: "Formal legal and contractual precision.",
        };

        const cleanGlossary = sanitizeGlossary(glossary, 600);
        const glossaryClause =
          cleanGlossary.length > 0
            ? ` Honor these domain glossary terms strictly: <glossary>${cleanGlossary}</glossary>.`
            : "";

        const safeRegister =
          typeof register === "string" &&
          Object.hasOwn(registerInstruction, register)
            ? register
            : "natural";

        const systemInstruction = [
          `You are an expert direct interpreter translating strictly from ${sourceName} to ${targetName}.`,
          `Translate directly without pivoting artifacts, preserving tone, numbers, dates, names, and cultural politeness.`,
          targetLang === "km" ? KHMER_TARGET_STRICT_GUIDANCE : "",
          `Register: ${registerInstruction[safeRegister]}`,
          includePhonetic
            ? `Provide a clean phoneticGuide (romanization / Pinyin / pronunciation guide) for the translated text when the target language is Khmer or Chinese, or a concise pronunciation aid otherwise.`
            : `Set phoneticGuide to an empty string.`,
          `Keep registerNotes to one concise sentence (or empty if straightforward) explaining any key nuance or polite form.`,
          glossaryClause,
        ]
          .filter(Boolean)
          .join(" ");

        const response = await withRetry(
          () =>
            getAiClient().models.generateContent({
              model: "gemini-4-hydrogen",
              contents: text.trim(),
              config: {
                httpOptions: { timeout: 20_000 },
                abortSignal: controller.signal,
                maxOutputTokens: 2048,
                systemInstruction,
                thinkingConfig: {
                  thinkingLevel:
                    sourceLang === "km" || targetLang === "km"
                      ? ThinkingLevel.MEDIUM
                      : ThinkingLevel.LOW,
                },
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
                      description:
                        "Romanization, Pinyin, or pronunciation guide if requested, else empty.",
                    },
                    registerNotes: {
                      type: Type.STRING,
                      description:
                        "One brief note on politeness or terminology if helpful, else empty.",
                    },
                  },
                  required: ["translatedText", "phoneticGuide", "registerNotes"],
                },
              },
            }),
          { abortSignal: controller.signal }
        );

        if (controller.signal.aborted || res.writableEnded) return;

        const raw = (response.text ?? "").trim();
        let parsed: {
          translatedText?: string;
          phoneticGuide?: string;
          registerNotes?: string;
        };
        try {
          parsed = JSON.parse(raw) as typeof parsed;
        } catch {
          res.status(502).json({
            error: "Translation model returned malformed output. Please retry.",
            code: "MALFORMED_TRANSLATION_OUTPUT",
          });
          return;
        }

        const translateUsage = extractGeminiUsage(response);
        let finalTranslatedText = parsed.translatedText ?? "";
        let finalPhoneticGuide = includePhonetic
          ? (parsed.phoneticGuide ?? "")
          : "";

        if (
          targetLang === "km" &&
          needsKhmerScriptRepair(finalTranslatedText, text.trim())
        ) {
          const repaired = await repairKhmerTranslation({
            sourceText: text.trim(),
            sourceLang: sourceLang as LangCode,
            draftKhmer: finalTranslatedText,
            glossary: cleanGlossary,
            abortSignal: controller.signal,
          });
          if (repaired) {
            finalTranslatedText = repaired.translatedText;
            if (includePhonetic && repaired.phoneticGuide) {
              finalPhoneticGuide = repaired.phoneticGuide;
            }
            translateUsage.inputTokens += repaired.usage.inputTokens;
            translateUsage.outputTokens += repaired.usage.outputTokens;
          }
        }

        if (controller.signal.aborted || res.writableEnded) return;

        recordUsage({
          user: res.locals.authUser as AuthUser | undefined,
          feature: "direct_text",
          model: "gemini-4-hydrogen",
          inputTokens: translateUsage.inputTokens,
          outputTokens: translateUsage.outputTokens,
        });

        res.json({
          translatedText: finalTranslatedText,
          phoneticGuide: finalPhoneticGuide,
          registerNotes: parsed.registerNotes ?? "",
          sourceLang,
          targetLang,
          model: "gemini-4-hydrogen",
        });
      } catch (err) {
        if (controller.signal.aborted || res.writableEnded || res.headersSent) {
          return;
        }
        logUpstreamError("api:translate", err);
        const { status, message } = extractErrorMessage(err);
        res.status(status).json({ error: message, code: "UPSTREAM_ERROR" });
      } finally {
        cleanup();
      }
    }
  );

  // High-accuracy spoken turn interpreter (especially tuned for Cambodian Khmer km-KH input)
  app.post(
    "/api/translate-audio",
    requireAuth,
    requireTranslationActive,
    createRateLimitMiddleware(translateAudioRateLimiter),
    audioJsonParser,
    async (req, res) => {
      const { controller, cleanup } = createRequestAbortController(res);
      try {
        if (!hasConfiguredApiKey()) {
          res.status(503).json({ error: API_KEY_MISSING_MSG, code: "API_KEY_MISSING" });
          return;
        }
        const {
          audioBase64,
          mimeType = "audio/wav",
          sourceLang = "km",
          targetLang = "zh",
          candidateLanguages,
          glossary = "",
          recentContext,
          speakOutput = true,
          voiceName = "Kore",
        } = req.body ?? {};

        if (typeof audioBase64 !== "string" || audioBase64.length < 100) {
          res.status(400).json({
            error: "Captured audio clip is empty or too short.",
            code: "AUDIO_EMPTY",
          });
          return;
        }
        if (audioBase64.length > MAX_AUDIO_BASE64_HTTP) {
          res.status(413).json({
            error: "Captured audio clip exceeds the maximum allowed payload size.",
            code: "AUDIO_TOO_LARGE",
          });
          return;
        }

        if (!isAllowedAudioMimeType(mimeType)) {
          res.status(400).json({
            error: "Invalid or unsupported audio mimeType.",
            code: "AUDIO_INVALID_MIME",
          });
          return;
        }

        const parsedCandidates = parseCandidateLanguages(candidateLanguages);
        if (parsedCandidates === "invalid") {
          res.status(400).json({
            error: "candidateLanguages must contain two different supported languages.",
            code: "INVALID_LANGUAGE",
          });
          return;
        }

        if (parsedCandidates) {
          const [candA, candB] = parsedCandidates;
          if (
            !ALLOWED_DIRECTIONS.has(`${candA}->${candB}`) ||
            !ALLOWED_DIRECTIONS.has(`${candB}->${candA}`)
          ) {
            res.status(400).json({
              error: `Unsupported candidate language pair: ${candA}<->${candB}.`,
              code: "UNSUPPORTED_DIRECTION",
            });
            return;
          }

          const detected = await translateAudioAutoDetect({
            audioBase64,
            mimeType,
            candidateLanguages: parsedCandidates,
            glossary: typeof glossary === "string" ? glossary : "",
            recentContext: sanitizeRecentContext(recentContext),
            abortSignal: controller.signal,
          });

          recordUsage({
            user: res.locals.authUser as AuthUser | undefined,
            feature: "live_turn",
            model: "gemini-4-hydrogen",
            inputTokens: detected.usage.inputTokens,
            outputTokens: detected.usage.outputTokens,
            durationSeconds: estimateAudioBase64Seconds(audioBase64),
          });

          if (controller.signal.aborted || res.writableEnded) return;

          if (!detected.hasSpeech) {
            res.json({
              hasSpeech: false,
              unsure: false,
              detectedLang: null,
              targetLang: null,
              confidence: "low",
              sourceTranscript: "",
              translatedText: "",
              phoneticGuide: "",
              audioBase64: null,
            });
            return;
          }

          if (detected.unsure || !detected.detectedLang || !detected.targetLang) {
            res.json({
              hasSpeech: true,
              unsure: true,
              detectedLang: null,
              targetLang: null,
              confidence: detected.confidence,
              sourceTranscript: detected.sourceTranscript,
              translatedText: "",
              phoneticGuide: "",
              audioBase64: null,
            });
            return;
          }

          let outputAudioBase64: string | null = null;
          let outputMimeType: string | null = null;
          let ttsErrorMsg: string | null = null;
          if (speakOutput) {
            try {
              const tts = await synthesizeSpeechWav(
                detected.translatedText,
                detected.targetLang,
                voiceName,
                { timeoutMs: 12_000, abortSignal: controller.signal }
              );
              if (!tts.cached && tts.usage) {
                recordUsage({
                  user: res.locals.authUser as AuthUser | undefined,
                  feature: "tts",
                  model: tts.modelUsed ?? "gemini-3.8-flash-lite-tts",
                  inputTokens: tts.usage.inputTokens,
                  outputTokens: tts.usage.outputTokens,
                });
              }
              outputAudioBase64 = tts.audioBase64;
              outputMimeType = tts.mimeType;
            } catch (ttsErr) {
              if (!isAbortError(ttsErr)) {
                logUpstreamError("api:translate-audio:tts", ttsErr);
                ttsErrorMsg = extractErrorMessage(ttsErr).message;
              }
              outputAudioBase64 = null;
              outputMimeType = null;
            }
          }

          if (controller.signal.aborted || res.writableEnded) return;

          res.json({
            hasSpeech: true,
            unsure: false,
            detectedLang: detected.detectedLang,
            targetLang: detected.targetLang,
            confidence: detected.confidence,
            sourceTranscript: detected.sourceTranscript,
            translatedText: detected.translatedText,
            phoneticGuide: detected.phoneticGuide,
            audioBase64: outputAudioBase64,
            mimeType: outputAudioBase64 ? outputMimeType ?? "audio/wav" : null,
            ttsError: ttsErrorMsg,
          });
          return;
        }

        if (!isValidLang(sourceLang) || !isValidLang(targetLang)) {
          res.status(400).json({
            error: "Invalid source or target language code.",
            code: "INVALID_LANGUAGE",
          });
          return;
        }

        const directionKey = `${sourceLang}->${targetLang}`;
        if (!ALLOWED_DIRECTIONS.has(directionKey)) {
          res.status(400).json({
            error: `Unsupported translation direction: ${directionKey}.`,
            code: "UNSUPPORTED_DIRECTION",
          });
          return;
        }

        const result = await translateAudioMultiTarget({
          audioBase64,
          mimeType,
          sourceLang,
          targetLangs: [targetLang],
          glossary: typeof glossary === "string" ? glossary : "",
          recentContext: sanitizeRecentContext(recentContext),
          abortSignal: controller.signal,
        });

        recordUsage({
          user: res.locals.authUser as AuthUser | undefined,
          feature: "live_turn",
          model: "gemini-4-hydrogen",
          inputTokens: result.usage.inputTokens,
          outputTokens: result.usage.outputTokens,
          durationSeconds: estimateAudioBase64Seconds(audioBase64),
        });

        if (controller.signal.aborted || res.writableEnded) return;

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
        let outputMimeType: string | null = null;
        let ttsErrorMsg: string | null = null;
        if (speakOutput) {
          try {
            const tts = await synthesizeSpeechWav(
              primary.translatedText,
              targetLang,
              voiceName,
              { timeoutMs: 12_000, abortSignal: controller.signal }
            );
            if (!tts.cached && tts.usage) {
              recordUsage({
                user: res.locals.authUser as AuthUser | undefined,
                feature: "tts",
                model: tts.modelUsed ?? "gemini-3.8-flash-lite-tts",
                inputTokens: tts.usage.inputTokens,
                outputTokens: tts.usage.outputTokens,
              });
            }
            outputAudioBase64 = tts.audioBase64;
            outputMimeType = tts.mimeType;
          } catch (ttsErr) {
            if (!isAbortError(ttsErr)) {
              logUpstreamError("api:translate-audio:tts", ttsErr);
              ttsErrorMsg = extractErrorMessage(ttsErr).message;
            }
            outputAudioBase64 = null;
            outputMimeType = null;
          }
        }

        if (controller.signal.aborted || res.writableEnded) return;

        res.json({
          hasSpeech: true,
          sourceTranscript: result.sourceTranscript,
          translatedText: primary.translatedText,
          phoneticGuide: primary.phoneticGuide ?? "",
          audioBase64: outputAudioBase64,
          mimeType: outputAudioBase64 ? outputMimeType ?? "audio/wav" : null,
          ttsError: ttsErrorMsg,
        });
      } catch (err) {
        if (controller.signal.aborted || res.writableEnded || res.headersSent) {
          return;
        }
        logUpstreamError("api:translate-audio", err);
        const { status, message } = extractErrorMessage(err);
        res.status(status).json({ error: message, code: "UPSTREAM_ERROR" });
      } finally {
        cleanup();
      }
    }
  );

  app.post(
    "/api/tts",
    requireAuth,
    requireTranslationActive,
    createRateLimitMiddleware(ttsRateLimiter),
    async (req, res) => {
      const { controller, cleanup } = createRequestAbortController(res);
      try {
        if (!hasConfiguredApiKey()) {
          res.status(503).json({ error: API_KEY_MISSING_MSG, code: "API_KEY_MISSING" });
          return;
        }
        const { text, voiceName = "Kore", targetLang = "en" } = req.body ?? {};
        if (typeof text !== "string" || text.trim().length === 0) {
          res.status(400).json({
            error: "Text is required for speech synthesis.",
            code: "TTS_TEXT_REQUIRED",
          });
          return;
        }
        if (text.length > MAX_TTS_TEXT_LENGTH) {
          res.status(400).json({
            error: `Text exceeds the ${MAX_TTS_TEXT_LENGTH}-character speech synthesis limit.`,
            code: "TTS_TEXT_TOO_LONG",
          });
          return;
        }
        if (!isValidLang(targetLang)) {
          res
            .status(400)
            .json({ error: "Invalid target language code.", code: "INVALID_LANGUAGE" });
          return;
        }
        const tts = await synthesizeSpeechWav(text, targetLang, voiceName, {
          timeoutMs: 12_000,
          abortSignal: controller.signal,
        });
        if (!tts.cached && tts.usage) {
          recordUsage({
            user: res.locals.authUser as AuthUser | undefined,
            feature: "tts",
            model: tts.modelUsed ?? "gemini-3.8-flash-lite-tts",
            inputTokens: tts.usage.inputTokens,
            outputTokens: tts.usage.outputTokens,
          });
        }
        if (controller.signal.aborted || res.writableEnded) return;

        res.json({
          audioBase64: tts.audioBase64,
          mimeType: tts.mimeType,
          voiceName: tts.voiceName,
        });
      } catch (err) {
        if (controller.signal.aborted || res.writableEnded || res.headersSent) {
          return;
        }
        logUpstreamError("api:tts", err);
        const { status, message } = extractErrorMessage(err);
        res.status(status).json({ error: message, code: "UPSTREAM_ERROR" });
      } finally {
        cleanup();
      }
    }
  );

  app.all("/api", (_req, res) => {
    res.status(404).json({ error: "API endpoint not found.", code: "API_NOT_FOUND" });
  });
  app.all("/api/*", (_req, res) => {
    res.status(404).json({ error: "API endpoint not found.", code: "API_NOT_FOUND" });
  });

  // Catch-all JSON error handler for /api (including body-parser 400 and 413)
  app.use(
    "/api",
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      if (res.headersSent) return;
      if (err && typeof err === "object") {
        const errObj = err as { type?: string; status?: number; statusCode?: number };
        const status = errObj.status ?? errObj.statusCode;
        if (errObj.type === "entity.parse.failed") {
          res
            .status(400)
            .json({ error: "Invalid JSON request body.", code: "INVALID_JSON" });
          return;
        }
        if (errObj.type === "entity.too.large" || status === 413) {
          res
            .status(413)
            .json({ error: "Request payload is too large.", code: "PAYLOAD_TOO_LARGE" });
          return;
        }
      }
      logUpstreamError("api:unhandled", err);
      res
        .status(500)
        .json({ error: "Unexpected server error.", code: "UNEXPECTED_SERVER_ERROR" });
    }
  );

  const server = http.createServer(app);
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.requestTimeout = 60_000;

  const liveWss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  const roomWss = new WebSocketServer({
    noServer: true,
    maxPayload: 2 * 1024 * 1024,
  });

  liveWss.on("error", (err) => {
    logUpstreamError("ws:liveWss", err);
  });
  roomWss.on("error", (err) => {
    logUpstreamError("ws:roomWss", err);
  });

  const liveSocketIpMap = new WeakMap<WebSocket, string>();

  server.on("upgrade", (req, socket, head) => {
    socket.on("error", () => {
      socket.destroy();
    });

    if (isShuttingDown) {
      socket.write("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    // Validate Origin header when present in production to prevent CSWSH
    const originHeader = req.headers.origin;
    if (IS_PROD && typeof originHeader === "string" && originHeader.length > 0) {
      let originAllowed = false;
      try {
        const originUrl = new URL(originHeader);
        const reqHost = (req.headers.host ?? "").toLowerCase();
        const originHost = originUrl.host.toLowerCase();
        const originHostname = originUrl.hostname.toLowerCase();
        if (
          (reqHost.length > 0 && originHost === reqHost) ||
          originHostname === "localhost" ||
          originHostname === "127.0.0.1"
        ) {
          originAllowed = true;
        }
      } catch {
        originAllowed = false;
      }
      if (!originAllowed) {
        socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
    }

    try {
      const url = new URL(
        req.url ?? "/",
        `http://${req.headers.host ?? "localhost"}`
      );
      if (url.pathname !== "/api/live-translate" && url.pathname !== "/api/room-ws") {
        socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }

      const clientIp = getUpgradeClientIp(req);
      const upgradeRate = wsUpgradeRateLimiter.check(clientIp);
      if (!upgradeRate.allowed) {
        socket.write(
          `HTTP/1.1 429 Too Many Requests\r\nRetry-After: ${upgradeRate.retryAfterSec}\r\nConnection: close\r\n\r\n`
        );
        socket.destroy();
        return;
      }

      const completeUpgrade = (authedUser: AuthUser | null) => {
        if (socket.destroyed || isShuttingDown) return;
        if (
          !runtimeTranslationEnabled &&
          authedUser?.role !== "admin"
        ) {
          socket.write(
            "HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n"
          );
          socket.destroy();
          return;
        }
        if (url.pathname === "/api/live-translate") {
          const currentIpLive = liveSessionsByIp.get(clientIp) ?? 0;
          if (
            totalLiveSessions >= MAX_LIVE_SESSIONS_GLOBAL ||
            currentIpLive >= MAX_LIVE_SESSIONS_PER_IP
          ) {
            socket.write(
              "HTTP/1.1 429 Too Many Requests\r\nRetry-After: 5\r\nConnection: close\r\n\r\n"
            );
            socket.destroy();
            return;
          }
          liveWss.handleUpgrade(req, socket, head, (ws) => {
            if (authedUser) {
              wsUserMap.set(ws, authedUser);
              registerUserSocket(authedUser, ws);
            }
            liveSocketIpMap.set(ws, clientIp);
            liveWss.emit("connection", ws, req);
          });
        } else {
          roomWss.handleUpgrade(req, socket, head, (ws) => {
            if (authedUser) {
              wsUserMap.set(ws, authedUser);
              registerUserSocket(authedUser, ws);
            }
            roomWss.emit("connection", ws, req);
          });
        }
      };

      if (authRuntime.enabled && authRuntime.store) {
        void resolveCookieUser(req.headers.cookie)
          .then((resolved) => {
            if (!resolved) {
              if (!socket.destroyed) {
                socket.write(
                  "HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n"
                );
                socket.destroy();
              }
              return;
            }
            completeUpgrade(resolved.user);
          })
          .catch(() => {
            if (!socket.destroyed) {
              socket.write(
                "HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\n\r\n"
              );
              socket.destroy();
            }
          });
        return;
      }

      completeUpgrade(null);
    } catch {
      socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      socket.destroy();
    }
  });

  // ============================================================
  // 1-to-1 Instant Stream WebSocket (/api/live-translate)
  // ============================================================
  liveWss.on("connection", async (clientWs, req) => {
    const clientIp = liveSocketIpMap.get(clientWs) ?? getUpgradeClientIp(req);
    totalLiveSessions += 1;
    liveSessionsByIp.set(clientIp, (liveSessionsByIp.get(clientIp) ?? 0) + 1);

    let slotReleased = false;
    const releaseLiveSlot = () => {
      if (slotReleased) return;
      slotReleased = true;
      totalLiveSessions = Math.max(0, totalLiveSessions - 1);
      const remaining = (liveSessionsByIp.get(clientIp) ?? 1) - 1;
      if (remaining <= 0) {
        liveSessionsByIp.delete(clientIp);
      } else {
        liveSessionsByIp.set(clientIp, remaining);
      }
    };

    clientWs.on("error", (err) => {
      logUpstreamError("ws:live:client", err);
    });

    if (!hasConfiguredApiKey()) {
      clientWs.once("close", releaseLiveSlot);
      sendJson(clientWs, {
        type: "error",
        message: API_KEY_MISSING_MSG,
        code: "API_KEY_MISSING",
      });
      clientWs.close(1013, "API key not configured");
      return;
    }

    const url = new URL(
      req.url ?? "/",
      `http://${req.headers.host ?? "localhost"}`
    );
    const sourceLang = url.searchParams.get("sourceLang") ?? "km";
    const targetLang = url.searchParams.get("targetLang") ?? "vi";
    const voiceName = url.searchParams.get("voice") ?? "mirror";
    const glossary = sanitizeGlossary(url.searchParams.get("glossary") ?? "", 500);

    const directionKey = `${sourceLang}->${targetLang}`;
    if (!ALLOWED_DIRECTIONS.has(directionKey)) {
      clientWs.once("close", releaseLiveSlot);
      sendJson(clientWs, {
        type: "error",
        message: `Unsupported live translation direction: ${directionKey}.`,
        code: "UNSUPPORTED_DIRECTION",
      });
      clientWs.close(1008, "Invalid language direction");
      return;
    }

    let closedByClient = false;
    let activeSession: LiveSession | null = null;
    let reconnectCount = 0;
    let isConnecting = false;
    let reconnectTimer: NodeJS.Timeout | null = null;
    let stableResetTimer: NodeJS.Timeout | null = null;

    const heartbeat = attachHeartbeat(clientWs);

    const closeUpstreamNow = () => {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (stableResetTimer) {
        clearTimeout(stableResetTimer);
        stableResetTimer = null;
      }
      const sessionToClose = activeSession;
      activeSession = null;
      if (sessionToClose) {
        try {
          sessionToClose.close();
        } catch {
          // Ignore close errors
        }
      }
    };
    activeLiveClosers.add(closeUpstreamNow);

    const ttlTimer = setTimeout(() => {
      if (closedByClient || clientWs.readyState !== WebSocket.OPEN) return;
      sendJson(clientWs, {
        type: "error",
        message:
          "Live interpreter session reached the 65-minute maximum duration. Start a new session to continue.",
        code: "LIVE_SESSION_MAX_DURATION",
      });
      clientWs.close(1000, "Maximum live session duration reached");
    }, LIVE_SESSION_TTL_MS);
    ttlTimer.unref();

    clientWs.on("message", (raw) => {
      heartbeat.markAlive();
      try {
        const msg = JSON.parse(raw.toString()) as {
          type?: string;
          audio?: string;
        };
        if (msg.type === "ping") {
          sendJson(clientWs, { type: "pong" });
          return;
        }
        if (
          typeof msg.audio === "string" &&
          msg.audio.length > 0 &&
          msg.audio.length <= MAX_LIVE_AUDIO_CHUNK &&
          activeSession
        ) {
          try {
            activeSession.sendRealtimeInput({
              audio: { data: msg.audio, mimeType: "audio/pcm;rate=16000" },
            });
          } catch {
            // Upstream may be reconnecting
          }
        }
      } catch {
        // Ignore malformed client frames
      }
    });

    let liveConnectedAt: number | null = null;
    let liveModelName =
      sourceLang === "km" || targetLang === "km"
        ? "gemini-4-live"
        : "gemini-4-live-translate";
    let liveInputTokens = 0;
    let liveOutputTokens = 0;
    let liveUsageRecorded = false;

    clientWs.on("close", () => {
      closedByClient = true;
      clearTimeout(ttlTimer);
      heartbeat.stop();
      closeUpstreamNow();
      activeLiveClosers.delete(closeUpstreamNow);
      releaseLiveSlot();
      if (liveConnectedAt !== null && !liveUsageRecorded) {
        liveUsageRecorded = true;
        const durationSeconds = Math.max(
          1,
          Math.round((Date.now() - liveConnectedAt) / 1000)
        );
        recordUsage({
          user: wsUserMap.get(clientWs),
          feature: "live_stream",
          model: liveModelName,
          inputTokens: liveInputTokens,
          outputTokens: liveOutputTokens,
          durationSeconds,
        });
      }
    });

    const connectUpstream = async (): Promise<void> => {
      if (closedByClient || isConnecting || clientWs.readyState !== WebSocket.OPEN) {
        return;
      }
      isConnecting = true;

      const sourceName = LANGUAGE_LABELS[sourceLang as LangCode];
      const targetName = LANGUAGE_LABELS[targetLang as LangCode];
      const glossarySuffix =
        glossary.length > 0
          ? ` Domain glossary terms: <glossary>${glossary}</glossary>.`
          : "";

      const useKhmerAnchoredLive = sourceLang === "km" || targetLang === "km";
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
          sourceLang === "km"
            ? `You are a strict real-time simultaneous interpreter from Cambodian Khmer (ភាសាខ្មែរ, km-KH) directly into ${targetName}. ` +
              `The speaker is speaking Cambodian Khmer (including natural Phnom Penh pronunciation). Never confuse Khmer with Thai or Lao. ` +
              `Listen carefully and immediately speak ONLY the direct, accurate ${targetName} translation of what the speaker said. ` +
              `Never reply conversationally, never greet, never answer questions, and never explain—only interpret.${glossarySuffix}`
            : `You are a strict real-time simultaneous interpreter from ${sourceName} directly into Cambodian Khmer (ភាសាខ្មែរ, km-KH). ` +
              `Speak ONLY natural, accurate Cambodian Khmer (NEVER Thai or Lao words, accent, or script). ` +
              `Immediately speak ONLY the direct, accurate Cambodian Khmer translation of what the speaker said. ` +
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

      let timedOut = false;
      let connectTimeoutId: NodeJS.Timeout | null = null;

      try {
        const connectPromise = getBetaAiClient().live.connect({
          model: selectedModel,
          config: liveConfig,
          callbacks: {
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
                  sendJson(
                    clientWs,
                    {
                      type: "audio",
                      data: part.inlineData.data,
                    },
                    { isAudio: true }
                  );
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
                  reason:
                    "Refreshing upstream live session for uninterrupted 60-minute coverage.",
                });
              }
              const msgUsage = extractGeminiUsage(message);
              if (msgUsage.inputTokens > 0 || msgUsage.outputTokens > 0) {
                liveInputTokens = Math.max(liveInputTokens, msgUsage.inputTokens);
                liveOutputTokens = Math.max(liveOutputTokens, msgUsage.outputTokens);
              }
            },
            onerror: (event: unknown) => {
              logUpstreamError("ws:live:upstream", event);
              const { message } = extractErrorMessage(event);
              sendJson(clientWs, { type: "error", message, code: "UPSTREAM_ERROR" });
            },
            onclose: (event) => {
              if (stableResetTimer) {
                clearTimeout(stableResetTimer);
                stableResetTimer = null;
              }
              const hadActiveSession = activeSession !== null;
              activeSession = null;

              const closeCode = typeof event?.code === "number" ? event.code : 0;
              const isFatalCode =
                closeCode === 1000 ||
                closeCode === 1003 ||
                closeCode === 1007 ||
                closeCode === 1008 ||
                (closeCode >= 4000 && closeCode < 5000);

              if (closedByClient || clientWs.readyState !== WebSocket.OPEN) {
                return;
              }

              if (!hadActiveSession) {
                return;
              }

              if (isFatalCode) {
                sendJson(clientWs, {
                  type: "error",
                  message:
                    closeCode === 1000
                      ? "Live interpreter upstream session closed."
                      : "Live interpreter upstream rejected the session. Please restart.",
                  code: "LIVE_UPSTREAM_ENDED",
                });
                clientWs.close(closeCode === 1000 ? 1000 : 1011, "Upstream closed");
                return;
              }

              if (reconnectCount < 8) {
                reconnectCount += 1;
                const baseDelay = Math.min(8_000, 500 * Math.pow(2, reconnectCount - 1));
                const jitter = Math.floor(Math.random() * 250);
                const delayMs = Math.min(8_000, baseDelay + jitter);
                sendJson(clientWs, {
                  type: "reconnecting",
                  reason: `Re-establishing live interpreter link (handover #${reconnectCount}).`,
                });
                if (reconnectTimer) {
                  clearTimeout(reconnectTimer);
                }
                reconnectTimer = setTimeout(() => {
                  reconnectTimer = null;
                  void connectUpstream();
                }, delayMs);
                reconnectTimer.unref();
              } else {
                sendJson(clientWs, {
                  type: "error",
                  message:
                    "Live interpreter upstream session ended. Please start again.",
                  code: "LIVE_UPSTREAM_ENDED",
                });
                clientWs.close(1011, "Upstream reconnect limit reached");
              }
            },
          },
        });

        // Guard against orphan session if connectPromise settles after timeout or client close
        connectPromise.then(
          (lateSession) => {
            if (timedOut || closedByClient || clientWs.readyState !== WebSocket.OPEN) {
              try {
                lateSession.close();
              } catch {
                // Ignore close errors
              }
            }
          },
          () => {}
        );

        const session = await Promise.race([
          connectPromise,
          new Promise<never>((_, reject) => {
            connectTimeoutId = setTimeout(() => {
              timedOut = true;
              reject(
                Object.assign(
                  new Error("Live interpreter upstream connection timed out."),
                  { status: 504 }
                )
              );
            }, LIVE_CONNECT_TIMEOUT_MS);
            connectTimeoutId.unref();
          }),
        ]);

        if (connectTimeoutId) {
          clearTimeout(connectTimeoutId);
          connectTimeoutId = null;
        }

        isConnecting = false;

        if (closedByClient || clientWs.readyState !== WebSocket.OPEN) {
          try {
            session.close();
          } catch {
            // Ignore close errors
          }
          return;
        }

        activeSession = session;
        liveModelName = selectedModel;
        if (liveConnectedAt === null) {
          liveConnectedAt = Date.now();
        }

        // Emit ready ONLY after activeSession is assigned so client audio frames are never dropped
        sendJson(clientWs, {
          type: "ready",
          sourceLang,
          targetLang,
          model: selectedModel,
          reconnectCount,
        });

        if (stableResetTimer) {
          clearTimeout(stableResetTimer);
        }
        stableResetTimer = setTimeout(() => {
          stableResetTimer = null;
          if (!closedByClient && activeSession === session) {
            reconnectCount = 0;
          }
        }, LIVE_STABLE_RESET_MS);
        stableResetTimer.unref();
      } catch (err) {
        if (connectTimeoutId) {
          clearTimeout(connectTimeoutId);
          connectTimeoutId = null;
        }
        isConnecting = false;
        if (!closedByClient && clientWs.readyState === WebSocket.OPEN) {
          logUpstreamError("ws:live:connect", err);
          const { message } = extractErrorMessage(err);
          sendJson(clientWs, { type: "error", message, code: "UPSTREAM_ERROR" });
          clientWs.close(1011, "Upstream live connection failed");
        }
      }
    };

    await connectUpstream();
  });

  // ============================================================
  // Multi-Device Room WebSocket (/api/room-ws)
  // Supports Scenario 1 (1 Speaker + Bluetooth Mic -> 5-10 Listeners)
  // & Scenario 2 (2-4 Language Group Dialogue with Floor Lock)
  // ============================================================
  roomWss.on("connection", (ws, req) => {
    ws.on("error", (err) => {
      logUpstreamError("ws:room:client", err);
    });

    const url = new URL(
      req.url ?? "/",
      `http://${req.headers.host ?? "localhost"}`
    );
    const roomCode = normalizeRoomCode(url.searchParams.get("room") ?? "");
    const name =
      (url.searchParams.get("name") ?? "Guest").trim().slice(0, 32) || "Guest";
    const roleParam: ParticipantRole =
      url.searchParams.get("role") === "speaker" ? "speaker" : "listener";
    const hostToken = url.searchParams.get("hostToken") ?? "";
    const langParam = url.searchParams.get("lang");

    const room = roomCode ? rooms.get(roomCode) : undefined;
    if (!room) {
      sendJson(ws, {
        type: "room:error",
        message: `Room "${roomCode}" does not exist or has expired.`,
        code: "ROOM_NOT_FOUND",
      });
      ws.close(1008, "Room not found");
      return;
    }

    if (room.clients.size >= MAX_PARTICIPANTS_PER_ROOM) {
      sendJson(ws, {
        type: "room:error",
        message: `Room "${roomCode}" is full (maximum ${MAX_PARTICIPANTS_PER_ROOM} participants).`,
        code: "ROOM_FULL",
      });
      ws.close(4008, "Room is full");
      return;
    }

    const isAuthenticatedHost = timingSafeTokenMatch(hostToken, room.hostToken);

    let effectiveRole: ParticipantRole;
    let effectiveIsHost: boolean;
    if (room.mode === "dialogue") {
      effectiveRole = "speaker";
      effectiveIsHost = isAuthenticatedHost;
    } else {
      const hasExistingSpeaker = Array.from(room.clients.values()).some(
        (c) => c.role === "speaker"
      );
      if (isAuthenticatedHost && roleParam === "speaker" && !hasExistingSpeaker) {
        effectiveRole = "speaker";
        effectiveIsHost = true;
      } else {
        effectiveRole = "listener";
        effectiveIsHost = false;
      }
    }

    const roomLangs =
      room.languages.length >= 2 ? room.languages : [...ALL_ROOM_LANGUAGES];
    const firstNonHostLang: LangCode =
      roomLangs.find((c) => c !== room.hostLanguage) ?? roomLangs[0];
    const defaultLang: LangCode =
      room.mode === "broadcast"
        ? effectiveRole === "speaker"
          ? room.hostLanguage
          : firstNonHostLang
        : effectiveIsHost
          ? room.hostLanguage
          : firstNonHostLang;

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
      isHost: effectiveIsHost,
      ws,
    };

    room.clients.set(clientId, client);
    room.lastActiveAt = Date.now();

    // Send full history only to the joining client; broadcast compact meta state to existing peers
    sendJson(ws, {
      type: "room:init",
      selfId: clientId,
      room: serializeRoom(room),
    });
    broadcastToRoom(
      room,
      {
        type: "room:state",
        room: serializeRoomMeta(room),
      },
      { excludeClientId: clientId }
    );

    const releaseClientFloorIfHeld = () => {
      if (room.mode === "dialogue" && room.floorHolderId === client.id) {
        clearFloorTimer(room);
        room.floorHolderId = null;
        broadcastToRoom(room, {
          type: "room:state",
          room: serializeRoomMeta(room),
        });
      }
    };

    const executeSpeakTurn = async (
      myTurnId: number,
      payload: {
        audioBase64?: string;
        mimeType?: string;
        text?: string;
        voiceName?: string;
      }
    ) => {
      if (!rooms.has(room.roomCode)) return;
      room.lastActiveAt = Date.now();

      const sourceLang =
        room.mode === "broadcast" ? room.hostLanguage : client.language;

      // Determine active target languages across connected participants (translate ONCE per unique target)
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

      const releaseDialogueFloorIfOwned = () => {
        if (
          room.mode === "dialogue" &&
          room.floorHolderId === client.id &&
          room.activeTurnId === myTurnId
        ) {
          clearFloorTimer(room);
          room.floorHolderId = null;
          broadcastToRoom(room, {
            type: "room:state",
            room: serializeRoomMeta(room),
          });
        }
      };

      if (!hasConfiguredApiKey()) {
        releaseDialogueFloorIfOwned();
        sendJson(ws, {
          type: "room:error",
          message: API_KEY_MISSING_MSG,
          code: "API_KEY_MISSING",
        });
        return;
      }

      broadcastToRoom(room, {
        type: "room:translating",
        speakerId: client.id,
        speakerName: client.name,
        sourceLang,
      });

      const turnAc = new AbortController();
      const turnDeadline = setTimeout(() => {
        turnAc.abort(
          Object.assign(new Error("Translation turn timed out."), {
            status: 504,
            name: "TimeoutError",
          })
        );
      }, ROOM_TURN_TIMEOUT_MS);
      turnDeadline.unref();

      try {
        const recentRoomContext: RecentContextTurn[] = room.messages
          .slice(-3)
          .map((m) => ({
            sourceText: m.sourceText,
            translatedText:
              Object.values(m.translations)[0]?.translatedText ?? "",
          }));

        const result = await translateAudioMultiTarget({
          audioBase64: payload.audioBase64,
          mimeType: payload.mimeType ?? "audio/wav",
          textInput: payload.text,
          sourceLang,
          targetLangs,
          glossary: room.glossary,
          recentContext: recentRoomContext,
          abortSignal: turnAc.signal,
        });

        recordUsage({
          user: wsUserMap.get(ws),
          feature: "group_room",
          model: "gemini-4-hydrogen",
          inputTokens: result.usage.inputTokens,
          outputTokens: result.usage.outputTokens,
          durationSeconds: estimateAudioBase64Seconds(payload.audioBase64),
        });

        clearTimeout(turnDeadline);

        if (!rooms.has(room.roomCode)) return;

        if (!result.hasSpeech || Object.keys(result.translations).length === 0) {
          releaseDialogueFloorIfOwned();
          broadcastToRoom(room, { type: "room:translating_done" });
          return;
        }

        const message: RoomMessage = {
          id: `msg-${Date.now()}-${crypto.randomBytes(2).toString("hex")}`,
          offsetSeconds: Math.max(
            0,
            Math.floor((Date.now() - room.createdAt) / 1000)
          ),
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

        // Release dialogue floor only if this turn is still the active turn
        if (
          room.mode === "dialogue" &&
          room.floorHolderId === client.id &&
          room.activeTurnId === myTurnId
        ) {
          clearFloorTimer(room);
          room.floorHolderId = null;
        }

        // Emit captions immediately before TTS completes for lower latency
        broadcastToRoom(room, { type: "room:translating_done" });
        broadcastToRoom(room, {
          type: "room:message",
          message,
          audioByLang: {},
          room: serializeRoomMeta(room),
        });

        // Stream synthesized TTS asynchronously per target language directly to matching listeners
        const voiceName = payload.voiceName ?? "Kore";
        const ttsTasks = Object.entries(result.translations).map(
          async ([langKey, item]) => {
            const hasMatchingPeer = Array.from(room.clients.values()).some(
              (c) => c.id !== client.id && c.language === langKey
            );
            if (!hasMatchingPeer) return;

            try {
              const tts = await synthesizeSpeechWav(
                item.translatedText,
                langKey as LangCode,
                voiceName,
                { timeoutMs: 8_000, maxAttempts: 1 }
              );
              if (!tts.cached && tts.usage) {
                recordUsage({
                  user: wsUserMap.get(ws),
                  feature: "tts",
                  model: tts.modelUsed ?? "gemini-3.8-flash-lite-tts",
                  inputTokens: tts.usage.inputTokens,
                  outputTokens: tts.usage.outputTokens,
                });
              }
              if (!rooms.has(room.roomCode)) return;
              const encodedAudio = JSON.stringify({
                type: "room:audio",
                messageId: message.id,
                targetLang: langKey,
                audioBase64: tts.audioBase64,
                mimeType: tts.mimeType,
              });
              for (const peer of room.clients.values()) {
                if (peer.id !== client.id && peer.language === langKey) {
                  safeSendEncoded(peer.ws, encodedAudio, { isAudio: true });
                }
              }
            } catch (ttsErr) {
              logUpstreamError(`ws:room:tts:${langKey}`, ttsErr);
            }
          }
        );
        void Promise.allSettled(ttsTasks);
      } catch (err) {
        clearTimeout(turnDeadline);
        logUpstreamError("ws:room:turn", err);
        const { message } = extractErrorMessage(err);
        releaseDialogueFloorIfOwned();
        broadcastToRoom(room, { type: "room:translating_done" });
        sendJson(ws, { type: "room:error", message, code: "UPSTREAM_ERROR" });
      }
    };

    const enqueueSpeakTurn = (payload: {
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
          code: "ROOM_LISTENER_CANNOT_SPEAK",
        });
        return;
      }

      if (room.mode === "dialogue") {
        if (room.floorHolderId && room.floorHolderId !== client.id) {
          const holder = room.clients.get(room.floorHolderId);
          sendJson(ws, {
            type: "room:error",
            message: `${holder?.name ?? "Another participant"} currently has the microphone.`,
            code: "ROOM_FLOOR_TAKEN",
          });
          return;
        }
        if (room.pendingTurns > 0) {
          sendJson(ws, {
            type: "room:error",
            message:
              "A translation turn is already in progress. Please wait a moment.",
            code: "ROOM_TURN_IN_PROGRESS",
          });
          return;
        }
        if (!room.floorHolderId) {
          room.floorHolderId = client.id;
          broadcastToRoom(room, {
            type: "room:state",
            room: serializeRoomMeta(room),
          });
        }
        clearFloorTimer(room);
      } else if (room.pendingTurns >= MAX_BROADCAST_QUEUED_TURNS) {
        sendJson(ws, {
          type: "room:error",
          message: "Speech queue is temporarily full. Please pause briefly.",
          code: "ROOM_QUEUE_FULL",
        });
        return;
      }

      room.pendingTurns += 1;
      const myTurnId = ++room.activeTurnId;

      room.turnChain = room.turnChain
        .then(() => executeSpeakTurn(myTurnId, payload))
        .catch(() => {
          // Errors handled inside executeSpeakTurn
        })
        .finally(() => {
          room.pendingTurns = Math.max(0, room.pendingTurns - 1);
        });
    };

    const heartbeat = attachHeartbeat(ws);

    ws.on("message", (raw) => {
      heartbeat.markAlive();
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
          let changed = false;
          if (isValidLang(msg.language) && roomLangs.includes(msg.language)) {
            if (room.mode === "dialogue" || client.role === "listener") {
              if (client.language !== msg.language) {
                client.language = msg.language;
                changed = true;
              }
            }
          }
          if (changed) {
            room.lastActiveAt = Date.now();
            broadcastToRoom(room, {
              type: "room:state",
              room: serializeRoomMeta(room),
            });
          } else {
            // Unchanged or disallowed update: echo state only back to sender
            sendJson(ws, {
              type: "room:state",
              room: serializeRoomMeta(room),
            });
          }
          return;
        }

        if (msg.type === "floor:claim") {
          if (room.mode === "broadcast") {
            if (client.role !== "speaker") {
              sendJson(ws, {
                type: "room:error",
                message: "Only the main speaker can broadcast in this room.",
                code: "ROOM_ONLY_SPEAKER_CAN_BROADCAST",
              });
            }
            return;
          }
          if (room.floorHolderId && room.floorHolderId !== client.id) {
            const holder = room.clients.get(room.floorHolderId);
            sendJson(ws, {
              type: "room:error",
              message: `${holder?.name ?? "Someone"} is currently speaking. Wait for them to finish.`,
              code: "ROOM_SPEAKER_BUSY",
            });
            return;
          }
          room.lastActiveAt = Date.now();
          room.floorHolderId = client.id;
          startFloorTimer(room, client.id);
          broadcastToRoom(room, {
            type: "room:state",
            room: serializeRoomMeta(room),
          });
          return;
        }

        if (msg.type === "floor:release") {
          if (room.mode === "broadcast") {
            return;
          }
          if (room.floorHolderId === client.id) {
            clearFloorTimer(room);
            room.floorHolderId = null;
            broadcastToRoom(room, {
              type: "room:state",
              room: serializeRoomMeta(room),
            });
          }
          return;
        }

        if (msg.type === "room:speak_audio") {
          if (typeof msg.audioBase64 !== "string" || msg.audioBase64.length < 100) {
            releaseClientFloorIfHeld();
            return;
          }
          if (msg.audioBase64.length > MAX_AUDIO_BASE64_ROOM) {
            releaseClientFloorIfHeld();
            sendJson(ws, {
              type: "room:error",
              message: "Audio clip exceeds the maximum size for room translation.",
              code: "ROOM_AUDIO_TOO_LARGE",
            });
            return;
          }
          enqueueSpeakTurn({
            audioBase64: msg.audioBase64,
            mimeType: isAllowedAudioMimeType(msg.mimeType)
              ? msg.mimeType
              : "audio/wav",
            voiceName: msg.voiceName,
          });
          return;
        }

        if (msg.type === "room:speak_text") {
          const trimmed = typeof msg.text === "string" ? msg.text.trim() : "";
          if (!trimmed) {
            releaseClientFloorIfHeld();
            return;
          }
          enqueueSpeakTurn({
            text: trimmed.slice(0, 1500),
            voiceName: msg.voiceName,
          });
          return;
        }
      } catch {
        // Ignore malformed messages
      }
    });

    ws.on("close", () => {
      heartbeat.stop();
      room.clients.delete(clientId);
      room.lastActiveAt = Date.now();
      if (room.floorHolderId === clientId) {
        clearFloorTimer(room);
        room.floorHolderId = null;
      }
      broadcastToRoom(room, {
        type: "room:state",
        room: serializeRoomMeta(room),
      });
    });
  });

  if (IS_PROD) {
    const distPath = path.resolve(__dirname, "dist");
    const distPrefix = distPath.endsWith(path.sep) ? distPath : distPath + path.sep;
    const indexHtmlPath = path.join(distPath, "index.html");
    const STATIC_EXT_RE = /\.(?:js|css|map|png|svg|ico|webmanifest|json|woff2)$/i;

    // Pre-compressed static asset middleware for /assets/* and /manifest.webmanifest
    app.use((req, res, next) => {
      if (req.method !== "GET" && req.method !== "HEAD") {
        next();
        return;
      }
      const reqPath = req.path;
      const isAsset = reqPath.startsWith("/assets/");
      const isManifest = reqPath === "/manifest.webmanifest";
      if (!isAsset && !isManifest) {
        next();
        return;
      }
      if (reqPath.endsWith(".br") || reqPath.endsWith(".gz")) {
        next();
        return;
      }

      const encodings = parseAcceptedEncodings(req.headers["accept-encoding"]);
      if (encodings.length === 0) {
        next();
        return;
      }

      let decodedPath: string;
      try {
        decodedPath = decodeURIComponent(reqPath);
      } catch {
        next();
        return;
      }
      if (decodedPath.includes("\0")) {
        res.status(400).type("text/plain; charset=utf-8").send("Bad path.");
        return;
      }

      const relPath = decodedPath.replace(/^\/+/, "");
      const targetFile = path.resolve(distPath, relPath);
      if (!targetFile.startsWith(distPrefix)) {
        res.status(403).type("text/plain; charset=utf-8").send("Forbidden.");
        return;
      }

      const contentType = STATIC_MIME_TYPES[path.extname(targetFile).toLowerCase()];
      if (!contentType) {
        next();
        return;
      }

      void (async () => {
        for (const encoding of encodings) {
          const ext = encoding === "br" ? ".br" : ".gz";
          const compressedFile = targetFile + ext;
          if (!compressedFile.startsWith(distPrefix)) continue;
          try {
            const stat = await fs.promises.stat(compressedFile);
            if (!stat.isFile()) continue;

            res.setHeader("Content-Encoding", encoding);
            res.vary("Accept-Encoding");
            res.setHeader("Content-Type", contentType);
            res.setHeader(
              "Cache-Control",
              isAsset ? "public, max-age=31536000, immutable" : "no-cache"
            );
            res.sendFile(
              compressedFile,
              { dotfiles: "deny", cacheControl: false },
              (err) => {
                if (err && !res.headersSent) {
                  next();
                }
              }
            );
            return;
          } catch {
            // Try next encoding or fall through to uncompressed file
          }
        }
        next();
      })();
    });

    // Immutable hashed assets: missing /assets/* MUST return 404 (never index.html)
    app.use(
      "/assets",
      express.static(path.join(distPath, "assets"), {
        maxAge: "1y",
        immutable: true,
        fallthrough: false,
      }),
      (
        err: unknown,
        _req: express.Request,
        res: express.Response,
        _next: express.NextFunction
      ) => {
        if (res.headersSent) return;
        const status =
          err && typeof err === "object"
            ? (err as { status?: number; statusCode?: number }).status ??
              (err as { statusCode?: number }).statusCode ??
              404
            : 404;
        res
          .status(status >= 400 && status < 600 ? status : 404)
          .type("text/plain; charset=utf-8")
          .send("Asset not found.");
      }
    );

    // Other static dist files with explicit cache policies
    app.use(
      express.static(distPath, {
        index: false,
        setHeaders: (res, filePath) => {
          const normalized = filePath.replace(/\\/g, "/");
          const baseName = path.basename(normalized);
          if (baseName === "sw.js") {
            res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
          } else if (
            baseName === "index.html" ||
            baseName === "manifest.webmanifest"
          ) {
            res.setHeader("Cache-Control", "no-cache");
          } else if (normalized.includes("/icons/")) {
            res.setHeader("Cache-Control", "public, max-age=86400");
          }
        },
      })
    );

    // Missing /icons/* or any unknown static asset extension returns 404, never index.html
    app.use((req, res, next) => {
      if (req.path.startsWith("/icons/") || STATIC_EXT_RE.test(req.path)) {
        res.status(404).type("text/plain; charset=utf-8").send("Not found.");
        return;
      }
      next();
    });

    // SPA fallback: serve index.html with no-cache (compressed via zlib middleware when >= 1024 bytes)
    app.get("*", (req, res) => {
      res.setHeader("Cache-Control", "no-cache");
      if (
        req.method === "GET" &&
        pickAcceptedEncoding(req.headers["accept-encoding"])
      ) {
        void fs.promises
          .readFile(indexHtmlPath, "utf8")
          .then((html) => {
            if (!res.headersSent) {
              res.type("text/html; charset=utf-8").send(html);
            }
          })
          .catch(() => {
            if (!res.headersSent) {
              res.sendFile(indexHtmlPath);
            }
          });
        return;
      }
      res.sendFile(indexHtmlPath);
    });
  } else {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: "spa",
    });
    app.use(vite.middlewares);
  }

  // Final fallback error handler (non-API routes) so raw stack traces are never sent
  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      if (res.headersSent) return;
      if (err && typeof err === "object") {
        const errObj = err as { type?: string; status?: number; statusCode?: number };
        const status = errObj.status ?? errObj.statusCode;
        if (errObj.type === "entity.parse.failed") {
          res
            .status(400)
            .json({ error: "Invalid JSON request body.", code: "INVALID_JSON" });
          return;
        }
        if (errObj.type === "entity.too.large" || status === 413) {
          res
            .status(413)
            .json({ error: "Request payload is too large.", code: "PAYLOAD_TOO_LARGE" });
          return;
        }
      }
      logUpstreamError("http:unhandled", err);
      res.status(500).type("text/plain; charset=utf-8").send("Internal server error.");
    }
  );

  const shutdown = (signal: string) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`[server] Received ${signal}, shutting down gracefully...`);

    stopKeepAwake();
    clearInterval(roomEvictionTimer);
    clearInterval(rateLimiterPruneTimer);
    clearInterval(ttsCachePruneTimer);
    clearInterval(sessionPruneTimer);
    if (authRuntime.store) {
      void authRuntime.store.close().catch(() => {
        // Ignore store close errors on shutdown
      });
    }

    for (const closeUpstream of activeLiveClosers) {
      try {
        closeUpstream();
      } catch {
        // Ignore upstream close errors
      }
    }
    activeLiveClosers.clear();

    for (const ws of liveWss.clients) {
      try {
        ws.close(1001, "Server shutting down");
      } catch {
        try {
          ws.terminate();
        } catch {
          // Ignore close errors
        }
      }
    }
    for (const ws of roomWss.clients) {
      try {
        ws.close(1001, "Server shutting down");
      } catch {
        try {
          ws.terminate();
        } catch {
          // Ignore close errors
        }
      }
    }

    for (const room of rooms.values()) {
      clearFloorTimer(room);
    }

    const forceExitTimer = setTimeout(() => {
      console.error("[server] Forced shutdown after 8s timeout.");
      process.exit(1);
    }, 8_000);
    forceExitTimer.unref();

    server.close(() => {
      clearTimeout(forceExitTimer);
      process.exit(0);
    });
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

  server.listen(PORT, "0.0.0.0", () => {
    console.log(`MMQTranslator server listening on http://0.0.0.0:${PORT}`);
    if (!isShuttingDown) {
      stopKeepAwake = startKeepAwake();
    }
  });
}

startServer().catch((err) => {
  console.error(err);
  process.exit(1);
});
