import { LANGUAGE_PAIRS, type LangCode, type PairId } from "./languagePairs";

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
  glossary: string;
  createdAt: number;
  floorHolderId: string | null;
  floorHolderName: string | null;
  participants: RoomParticipant[];
  messages: RoomMessage[];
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

export function getAllowedTargetLanguages(sourceLang: LangCode): LangCode[] {
  const targets = new Set<LangCode>();
  for (const pair of LANGUAGE_PAIRS) {
    if (pair.langA === sourceLang) targets.add(pair.langB);
    if (pair.langB === sourceLang) targets.add(pair.langA);
  }
  return Array.from(targets);
}

export function getDialogueLanguages(pairId: PairId): [LangCode, LangCode] {
  const pair = LANGUAGE_PAIRS.find((p) => p.id === pairId) ?? LANGUAGE_PAIRS[0];
  return [pair.langA, pair.langB];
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
