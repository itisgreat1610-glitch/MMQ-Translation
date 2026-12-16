import type { LangCode } from "../utils/languagePairs";
import type { CaptureHealthIssueCode } from "../utils/captureHealth";
import { EN_MESSAGES } from "./en";
import { KM_MESSAGES } from "./km";
import { VI_MESSAGES } from "./vi";
import { ZH_MESSAGES } from "./zh";
import {
  UI_LANGUAGES,
  type MessageKey,
  type ServerErrorCode,
  type UiLang,
  type UiMessages,
} from "./types";

export { UI_LANGUAGES };
export type { MessageKey, ServerErrorCode, UiLang, UiMessages };

export const UI_LANG_STORAGE_KEY = "mmq_ui_lang_v1";

export const DICTIONARIES: Record<UiLang, UiMessages> = {
  en: EN_MESSAGES,
  km: KM_MESSAGES,
  vi: VI_MESSAGES,
  zh: ZH_MESSAGES,
};

export function isValidUiLang(value: unknown): value is UiLang {
  return value === "km" || value === "vi" || value === "zh" || value === "en";
}

export function parseUiLangParam(search: string): UiLang | null {
  try {
    const params = new URLSearchParams(search);
    const raw = params.get("ui")?.trim().toLowerCase();
    return isValidUiLang(raw) ? raw : null;
  } catch {
    return null;
  }
}

export function detectBrowserUiLang(
  languages?: readonly string[] | null
): UiLang {
  if (!languages || languages.length === 0) return "en";
  for (const tag of languages) {
    const normalized = String(tag || "").trim().toLowerCase();
    if (!normalized) continue;
    if (normalized === "km" || normalized.startsWith("km-")) return "km";
    if (normalized === "vi" || normalized.startsWith("vi-")) return "vi";
    if (normalized === "zh" || normalized.startsWith("zh-")) return "zh";
    if (normalized === "en" || normalized.startsWith("en-")) return "en";
  }
  return "en";
}

export interface InitialUiState {
  uiLang: UiLang;
  needsFirstVisitPicker: boolean;
  shouldPersist: boolean;
}

/**
 * Resolves the initial UI language and whether to show the full-screen first-visit picker.
 * Precedence:
 * 1. `?ui=km|vi|zh|en` query param (sets & persists choice, skips first-visit picker).
 * 2. Stored device preference (`localStorage`).
 * 3. Browser language default (shows first-visit picker so user confirms or switches).
 */
export function resolveInitialUiState(input: {
  search: string;
  stored: string | null;
  browserLanguages?: readonly string[] | null;
}): InitialUiState {
  const fromQuery = parseUiLangParam(input.search);
  if (fromQuery) {
    return {
      uiLang: fromQuery,
      needsFirstVisitPicker: false,
      shouldPersist: true,
    };
  }

  const normalizedStored = input.stored?.trim().toLowerCase();
  if (isValidUiLang(normalizedStored)) {
    return {
      uiLang: normalizedStored,
      needsFirstVisitPicker: false,
      shouldPersist: false,
    };
  }

  return {
    uiLang: detectBrowserUiLang(input.browserLanguages),
    needsFirstVisitPicker: true,
    shouldPersist: false,
  };
}

export function formatTemplate(
  template: string,
  vars?: Record<string, string | number>
): string {
  if (!vars) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : match
  );
}

export function translateMessage(
  uiLang: UiLang,
  key: MessageKey,
  vars?: Record<string, string | number>
): string {
  const dict = DICTIONARIES[uiLang] ?? EN_MESSAGES;
  return formatTemplate(dict[key], vars);
}

export function translateLanguageName(uiLang: UiLang, lang: LangCode): string {
  const key: MessageKey =
    lang === "km"
      ? "lang.km"
      : lang === "vi"
        ? "lang.vi"
        : lang === "zh"
          ? "lang.zh"
          : "lang.en";
  return translateMessage(uiLang, key);
}

const SERVER_ERROR_KEYS: Record<ServerErrorCode, MessageKey> = {
  AUTH_REQUIRED: "err.AUTH_REQUIRED",
  AUTH_CHECK_FAILED: "err.AUTH_CHECK_FAILED",
  AUTH_NOT_ENABLED: "err.AUTH_NOT_ENABLED",
  AUTH_MISSING_CREDENTIALS: "err.AUTH_MISSING_CREDENTIALS",
  AUTH_INVALID_CREDENTIALS: "err.AUTH_INVALID_CREDENTIALS",
  AUTH_ACCOUNT_DISABLED: "err.AUTH_ACCOUNT_DISABLED",
  AUTH_LOGIN_FAILED: "err.AUTH_LOGIN_FAILED",
  TRANSLATION_PAUSED: "err.TRANSLATION_PAUSED",
  API_KEY_MISSING: "err.API_KEY_MISSING",
  RATE_LIMITED: "err.RATE_LIMITED",
  SERVER_RESTARTING: "err.SERVER_RESTARTING",
  CROSS_ORIGIN_REJECTED: "err.CROSS_ORIGIN_REJECTED",
  INVALID_JSON: "err.INVALID_JSON",
  PAYLOAD_TOO_LARGE: "err.PAYLOAD_TOO_LARGE",
  UNEXPECTED_SERVER_ERROR: "err.UNEXPECTED_SERVER_ERROR",
  API_NOT_FOUND: "err.API_NOT_FOUND",
  TEXT_REQUIRED: "err.TEXT_REQUIRED",
  TEXT_TOO_LONG: "err.TEXT_TOO_LONG",
  UNSUPPORTED_DIRECTION: "err.UNSUPPORTED_DIRECTION",
  INVALID_LANGUAGE: "err.INVALID_LANGUAGE",
  MALFORMED_TRANSLATION_OUTPUT: "err.MALFORMED_TRANSLATION_OUTPUT",
  AUDIO_EMPTY: "err.AUDIO_EMPTY",
  AUDIO_TOO_LARGE: "err.AUDIO_TOO_LARGE",
  AUDIO_INVALID_MIME: "err.AUDIO_INVALID_MIME",
  TTS_TEXT_REQUIRED: "err.TTS_TEXT_REQUIRED",
  TTS_TEXT_TOO_LONG: "err.TTS_TEXT_TOO_LONG",
  ROOM_CAPACITY_REACHED: "err.ROOM_CAPACITY_REACHED",
  ROOM_NOT_FOUND: "err.ROOM_NOT_FOUND",
  ROOM_FULL: "err.ROOM_FULL",
  ROOM_LISTENER_CANNOT_SPEAK: "err.ROOM_LISTENER_CANNOT_SPEAK",
  ROOM_FLOOR_TAKEN: "err.ROOM_FLOOR_TAKEN",
  ROOM_TURN_IN_PROGRESS: "err.ROOM_TURN_IN_PROGRESS",
  ROOM_QUEUE_FULL: "err.ROOM_QUEUE_FULL",
  ROOM_ONLY_SPEAKER_CAN_BROADCAST: "err.ROOM_ONLY_SPEAKER_CAN_BROADCAST",
  ROOM_SPEAKER_BUSY: "err.ROOM_SPEAKER_BUSY",
  ROOM_AUDIO_TOO_LARGE: "err.ROOM_AUDIO_TOO_LARGE",
  LIVE_SESSION_MAX_DURATION: "err.LIVE_SESSION_MAX_DURATION",
  LIVE_UPSTREAM_ENDED: "err.LIVE_UPSTREAM_ENDED",
  UPSTREAM_ERROR: "err.UPSTREAM_ERROR",
};

export function translateServerError(
  uiLang: UiLang,
  code?: string | null,
  fallbackMessage?: string | null,
  defaultKey: MessageKey = "err.UNEXPECTED_SERVER_ERROR"
): string {
  if (code && Object.prototype.hasOwnProperty.call(SERVER_ERROR_KEYS, code)) {
    return translateMessage(uiLang, SERVER_ERROR_KEYS[code as ServerErrorCode]);
  }
  if (fallbackMessage && fallbackMessage.trim()) {
    return fallbackMessage.trim();
  }
  return translateMessage(uiLang, defaultKey);
}

const CAPTURE_HEALTH_KEYS: Record<CaptureHealthIssueCode, MessageKey> = {
  no_frames: "mic.err.noFrames",
  silent_zeros: "mic.err.silentZeros",
  track_muted: "mic.err.trackMuted",
  track_ended: "mic.err.trackEnded",
  context_interrupted: "mic.err.contextInterrupted",
  context_suspended: "mic.err.contextSuspended",
  context_not_running: "mic.err.contextNotRunning",
};

export function translateCaptureHealthCode(
  uiLang: UiLang,
  code: CaptureHealthIssueCode
): string {
  return translateMessage(uiLang, CAPTURE_HEALTH_KEYS[code]);
}

export function translateMicStartError(uiLang: UiLang, err: unknown): string {
  const errName =
    err && typeof err === "object" && "name" in err
      ? String((err as { name?: unknown }).name)
      : "";
  const errMsg = err instanceof Error ? err.message : "";

  if (errName === "NotAllowedError" || errName === "PermissionDeniedError") {
    return translateMessage(uiLang, "mic.err.permissionDenied");
  }
  if (errName === "NotFoundError" || errName === "DevicesNotFoundError") {
    return translateMessage(uiLang, "mic.err.notFound");
  }
  if (errName === "NotReadableError" || errName === "TrackStartError") {
    return translateMessage(uiLang, "mic.err.notReadable");
  }
  if (errMsg.includes("HTTPS") || errMsg.includes("AudioContext")) {
    return translateMessage(uiLang, "mic.err.unavailable");
  }
  return translateMessage(uiLang, "mic.err.genericStart");
}

export function getUiLocaleTag(uiLang: UiLang): string {
  switch (uiLang) {
    case "km":
      return "km-KH";
    case "vi":
      return "vi-VN";
    case "zh":
      return "zh-CN";
    default:
      return "en-US";
  }
}
