import { LANGUAGE_PAIRS, type LangCode, type PairId } from "./languagePairs";

export const ALL_ROOM_LANGUAGES: readonly LangCode[] = ["km", "vi", "zh", "en"];

export type RoomMode = "broadcast" | "dialogue";
export type ParticipantRole = "speaker" | "listener";

export interface RoomParticipant {
  id: string;
  name: string;
  role: ParticipantRole;
  language: LangCode;
  isHost: boolean;
}

export interface RoomTranslationOutput {
  targetLang: LangCode;
  translatedText: string;
  phoneticGuide?: string;
}

export type RoomTranslation = RoomTranslationOutput;

export interface RoomMessage {
  id: string;
  offsetSeconds: number;
  speakerId: string;
  speakerName: string;
  sourceLang: LangCode;
  sourceText: string;
  translations: Record<string, RoomTranslationOutput>;
}

export interface RoomSnapshot {
  roomCode: string;
  mode: RoomMode;
  pairId: PairId;
  hostLanguage: LangCode;
  languages?: LangCode[];
  glossary: string;
  createdAt: number;
  floorHolderId: string | null;
  floorHolderName: string | null;
  participants: RoomParticipant[];
  messages: RoomMessage[];
}

export type RoomMetaSnapshot = Omit<RoomSnapshot, "messages"> & {
  messages?: RoomMessage[];
};

export interface RoomPublicInfo {
  roomCode: string;
  mode: RoomMode;
  pairId: PairId;
  hostLanguage: LangCode;
  languages: LangCode[];
  participantCount: number;
  createdAt: number;
}

export function normalizeRoomCode(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, "")
    .slice(0, 10);
}

export function generateRoomCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let suffix = "";
  for (let i = 0; i < 4; i++) {
    suffix += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return `MK-${suffix}`;
}

export function getAllowedTargetLanguages(
  sourceLang: LangCode,
  roomLanguages?: readonly LangCode[]
): LangCode[] {
  const pool =
    roomLanguages && roomLanguages.length > 0
      ? roomLanguages
      : ALL_ROOM_LANGUAGES;
  const targets = new Set<LangCode>();
  for (const code of pool) {
    if (code !== sourceLang) targets.add(code);
  }
  return Array.from(targets);
}

export function getDialogueLanguages(pairId: PairId): [LangCode, LangCode] {
  const pair = LANGUAGE_PAIRS.find((p) => p.id === pairId) ?? LANGUAGE_PAIRS[0];
  return [pair.langA, pair.langB];
}

export function getRoomLanguages(
  room: Pick<RoomSnapshot, "mode" | "pairId" | "languages">
): LangCode[] {
  if (Array.isArray(room.languages)) {
    const valid = new Set<LangCode>();
    for (const code of room.languages) {
      if (ALL_ROOM_LANGUAGES.includes(code)) {
        valid.add(code);
      }
    }
    if (valid.size >= 2) {
      return Array.from(valid);
    }
  }
  return [...ALL_ROOM_LANGUAGES];
}

/**
 * Resolves the two-sided Language Field colours for an active Group Room on
 * this participant's device: Left (`source`) = active speaker's language,
 * Right (`target`) = this participant's own language.
 */
export function resolveRoomFieldDirection(params: {
  room: RoomSnapshot;
  selfId: string | null;
  myLanguage: LangCode;
}): { source: LangCode; target: LangCode } {
  const { room, selfId, myLanguage } = params;
  const roomLangs = getRoomLanguages(room);
  const firstOtherFrom = (lang: LangCode): LangCode => {
    const peerOther = room.participants.find(
      (p) => p.id !== selfId && p.language !== lang
    )?.language;
    if (peerOther) return peerOther;
    return roomLangs.find((c) => c !== lang) ?? (lang === "km" ? "vi" : "km");
  };

  if (room.mode === "broadcast") {
    const source = room.hostLanguage;
    const target = myLanguage !== source ? myLanguage : firstOtherFrom(source);
    return { source, target };
  }

  const floorHolder = room.floorHolderId
    ? room.participants.find((p) => p.id === room.floorHolderId)
    : undefined;
  const lastMsg = room.messages[room.messages.length - 1];
  const otherPeer = room.participants.find(
    (p) => p.id !== selfId && p.language !== myLanguage
  );

  const source =
    floorHolder?.language ??
    lastMsg?.sourceLang ??
    otherPeer?.language ??
    (room.hostLanguage !== myLanguage ? room.hostLanguage : firstOtherFrom(myLanguage));
  const target = myLanguage !== source ? myLanguage : firstOtherFrom(source);

  return { source, target };
}

export type RoomJoinLanguageCheck =
  | { ok: true; language: LangCode }
  | { ok: false; allowedLanguages: LangCode[] };

/**
 * Validates a joining participant's chosen language without silently replacing
 * it. In Broadcast rooms, listeners may choose any room language — including
 * the speaker's own language — to read large-print captions.
 */
export function validateRoomJoinLanguage(
  room: Pick<RoomSnapshot, "mode" | "pairId" | "languages">,
  chosenLang: LangCode
): RoomJoinLanguageCheck {
  const roomLangs = getRoomLanguages(room);
  if (roomLangs.includes(chosenLang)) {
    return { ok: true, language: chosenLang };
  }
  return { ok: false, allowedLanguages: roomLangs };
}

/**
 * Idempotently appends a room message by ID so reconnect state syncs never duplicate entries.
 */
export function mergeRoomMessages(
  existing: RoomMessage[],
  incoming: RoomMessage
): RoomMessage[] {
  if (existing.some((m) => m.id === incoming.id)) {
    return existing;
  }
  return [...existing, incoming];
}
