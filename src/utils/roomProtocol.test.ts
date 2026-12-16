import test from "node:test";
import assert from "node:assert/strict";
import type { LangCode } from "./languagePairs";
import {
  ALL_ROOM_LANGUAGES,
  getAllowedTargetLanguages,
  getRoomLanguages,
  resolveRoomFieldDirection,
  validateRoomJoinLanguage,
  type RoomMessage,
  type RoomParticipant,
  type RoomSnapshot,
} from "./roomProtocol";

function makeRoom(overrides: Partial<RoomSnapshot> = {}): RoomSnapshot {
  return {
    roomCode: "MK-TEST",
    mode: "dialogue",
    pairId: "km-vi",
    hostLanguage: "km",
    languages: ["km", "vi", "zh", "en"],
    glossary: "",
    createdAt: 1_700_000_000_000,
    floorHolderId: null,
    floorHolderName: null,
    participants: [],
    messages: [],
    ...overrides,
  };
}

function makeParticipant(
  overrides: Partial<RoomParticipant> & Pick<RoomParticipant, "id" | "language">
): RoomParticipant {
  return {
    name: overrides.id,
    role: "speaker",
    isHost: false,
    ...overrides,
  };
}

function makeMessage(
  overrides: Partial<RoomMessage> & Pick<RoomMessage, "id" | "sourceLang">
): RoomMessage {
  return {
    offsetSeconds: 10,
    speakerId: "u-speaker",
    speakerName: "Speaker",
    sourceText: "hello",
    translations: {},
    ...overrides,
  };
}

test("ALL_ROOM_LANGUAGES contains km, vi, zh, and en", () => {
  assert.deepEqual([...ALL_ROOM_LANGUAGES], ["km", "vi", "zh", "en"]);
});

test("getAllowedTargetLanguages returns all 3 other languages and respects restricted room subsets", () => {
  for (const lang of ALL_ROOM_LANGUAGES) {
    const targets = getAllowedTargetLanguages(lang);
    assert.equal(targets.length, 3);
    assert.ok(!targets.includes(lang));
    assert.deepEqual(
      [...targets].sort(),
      ALL_ROOM_LANGUAGES.filter((code) => code !== lang).sort()
    );
  }

  // Restricted 3-language subset excludes "en"
  const threeLangs: LangCode[] = ["km", "vi", "zh"];
  assert.deepEqual(getAllowedTargetLanguages("km", threeLangs), ["vi", "zh"]);
  assert.deepEqual(getAllowedTargetLanguages("vi", threeLangs), ["km", "zh"]);
  assert.deepEqual(getAllowedTargetLanguages("zh", threeLangs), ["km", "vi"]);
  for (const lang of threeLangs) {
    assert.ok(!getAllowedTargetLanguages(lang, threeLangs).includes("en"));
  }

  // Restricted 2-language subset and deduplication
  assert.deepEqual(getAllowedTargetLanguages("km", ["km", "en"]), ["en"]);
  assert.deepEqual(getAllowedTargetLanguages("km", ["km", "vi", "vi", "zh"]), ["vi", "zh"]);

  // Empty roomLanguages falls back to all 4
  assert.deepEqual(getAllowedTargetLanguages("km", []), ["vi", "zh", "en"]);
});

test("getRoomLanguages deduplicates valid languages, returns custom 2-4 subsets, and falls back to all 4", () => {
  // Custom 2, 3, and 4 language rooms
  assert.deepEqual(
    getRoomLanguages({ mode: "dialogue", pairId: "km-en", languages: ["km", "en"] }),
    ["km", "en"]
  );
  assert.deepEqual(
    getRoomLanguages({ mode: "broadcast", pairId: "km-vi", languages: ["km", "vi", "zh"] }),
    ["km", "vi", "zh"]
  );
  assert.deepEqual(
    getRoomLanguages({ mode: "dialogue", pairId: "km-vi", languages: ["en", "zh", "vi", "km"] }),
    ["en", "zh", "vi", "km"]
  );

  // Deduplicates valid entries and ignores invalid language codes
  assert.deepEqual(
    getRoomLanguages({
      mode: "dialogue",
      pairId: "km-vi",
      languages: ["km", "vi", "km", "fr" as unknown as LangCode, "vi", "zh"],
    }),
    ["km", "vi", "zh"]
  );

  // Falls back to all 4 when languages is missing or has fewer than 2 valid entries
  assert.deepEqual(
    getRoomLanguages({ mode: "broadcast", pairId: "km-vi" }),
    ["km", "vi", "zh", "en"]
  );
  assert.deepEqual(
    getRoomLanguages({ mode: "dialogue", pairId: "km-en", languages: [] }),
    ["km", "vi", "zh", "en"]
  );
  assert.deepEqual(
    getRoomLanguages({ mode: "dialogue", pairId: "km-en", languages: ["km"] }),
    ["km", "vi", "zh", "en"]
  );
  assert.deepEqual(
    getRoomLanguages({ mode: "dialogue", pairId: "km-en", languages: ["km", "km"] }),
    ["km", "vi", "zh", "en"]
  );
  assert.deepEqual(
    getRoomLanguages({
      mode: "broadcast",
      pairId: "km-vi",
      languages: ["vi", "fr" as unknown as LangCode, "es" as unknown as LangCode],
    }),
    ["km", "vi", "zh", "en"]
  );
});

test("resolveRoomFieldDirection resolves Broadcast listener and host directions", () => {
  // Broadcast listener (host=vi, myLanguage=zh) -> { source: "vi", target: "zh" }
  const broadcastForListener = makeRoom({
    mode: "broadcast",
    pairId: "km-vi",
    hostLanguage: "vi",
    participants: [
      makeParticipant({ id: "u-host", role: "speaker", language: "vi", isHost: true }),
      makeParticipant({ id: "u-listener", role: "listener", language: "zh" }),
    ],
  });
  assert.deepEqual(
    resolveRoomFieldDirection({
      room: broadcastForListener,
      selfId: "u-listener",
      myLanguage: "zh",
    }),
    { source: "vi", target: "zh" }
  );

  // Broadcast host (host=vi, myLanguage=vi, listener in en) -> { source: "vi", target: "en" }
  const broadcastForHost = makeRoom({
    mode: "broadcast",
    pairId: "km-vi",
    hostLanguage: "vi",
    participants: [
      makeParticipant({ id: "u-host", role: "speaker", language: "vi", isHost: true }),
      makeParticipant({ id: "u-listener-en", role: "listener", language: "en" }),
    ],
  });
  assert.deepEqual(
    resolveRoomFieldDirection({
      room: broadcastForHost,
      selfId: "u-host",
      myLanguage: "vi",
    }),
    { source: "vi", target: "en" }
  );
});

test("resolveRoomFieldDirection resolves Dialogue floor holder and last message directions", () => {
  // Dialogue with active floor holder in zh, myLanguage=km -> { source: "zh", target: "km" }
  const dialogueWithFloor = makeRoom({
    mode: "dialogue",
    hostLanguage: "km",
    floorHolderId: "u-zh",
    floorHolderName: "Wei",
    participants: [
      makeParticipant({ id: "u-km", language: "km", isHost: true }),
      makeParticipant({ id: "u-zh", language: "zh" }),
      makeParticipant({ id: "u-vi", language: "vi" }),
    ],
    messages: [makeMessage({ id: "m1", sourceLang: "vi" })],
  });
  assert.deepEqual(
    resolveRoomFieldDirection({
      room: dialogueWithFloor,
      selfId: "u-km",
      myLanguage: "km",
    }),
    { source: "zh", target: "km" }
  );

  // Dialogue with no floor holder, last message from vi, myLanguage=en -> { source: "vi", target: "en" }
  const dialogueFromLastMessage = makeRoom({
    mode: "dialogue",
    hostLanguage: "km",
    floorHolderId: null,
    participants: [
      makeParticipant({ id: "u-km", language: "km", isHost: true }),
      makeParticipant({ id: "u-vi", language: "vi" }),
      makeParticipant({ id: "u-en", language: "en" }),
    ],
    messages: [
      makeMessage({ id: "m1", sourceLang: "km" }),
      makeMessage({ id: "m2", sourceLang: "vi" }),
    ],
  });
  assert.deepEqual(
    resolveRoomFieldDirection({
      room: dialogueFromLastMessage,
      selfId: "u-en",
      myLanguage: "en",
    }),
    { source: "vi", target: "en" }
  );
});

test("resolveRoomFieldDirection never returns source === target", () => {
  const languageSubsets: LangCode[][] = [
    ["km", "vi", "zh", "en"],
    ["km", "vi", "zh"],
    ["km", "en"],
  ];

  for (const languages of languageSubsets) {
    for (const myLanguage of languages) {
      // Broadcast solo host (myLanguage === hostLanguage, no listeners)
      const soloBroadcast = makeRoom({
        mode: "broadcast",
        hostLanguage: myLanguage,
        languages,
        participants: [
          makeParticipant({ id: "u-self", role: "speaker", language: myLanguage, isHost: true }),
        ],
      });
      const dirSoloBroadcast = resolveRoomFieldDirection({
        room: soloBroadcast,
        selfId: "u-self",
        myLanguage,
      });
      assert.notEqual(dirSoloBroadcast.source, dirSoloBroadcast.target);

      // Broadcast listener with same language as host
      const sameLangListener = makeRoom({
        mode: "broadcast",
        hostLanguage: myLanguage,
        languages,
        participants: [
          makeParticipant({ id: "u-host", role: "speaker", language: myLanguage, isHost: true }),
          makeParticipant({ id: "u-self", role: "listener", language: myLanguage }),
        ],
      });
      const dirSameLangListener = resolveRoomFieldDirection({
        room: sameLangListener,
        selfId: "u-self",
        myLanguage,
      });
      assert.notEqual(dirSameLangListener.source, dirSameLangListener.target);

      // Dialogue where self holds the floor (with no other peers)
      const selfFloorSolo = makeRoom({
        mode: "dialogue",
        hostLanguage: myLanguage,
        languages,
        floorHolderId: "u-self",
        floorHolderName: "Self",
        participants: [
          makeParticipant({ id: "u-self", language: myLanguage, isHost: true }),
        ],
      });
      const dirSelfFloorSolo = resolveRoomFieldDirection({
        room: selfFloorSolo,
        selfId: "u-self",
        myLanguage,
      });
      assert.notEqual(dirSelfFloorSolo.source, dirSelfFloorSolo.target);

      // Dialogue where last message is in myLanguage and no floor holder
      const sameLangLastMsg = makeRoom({
        mode: "dialogue",
        hostLanguage: myLanguage,
        languages,
        floorHolderId: null,
        participants: [
          makeParticipant({ id: "u-self", language: myLanguage, isHost: true }),
        ],
        messages: [makeMessage({ id: "m-self", sourceLang: myLanguage })],
      });
      const dirSameLangLastMsg = resolveRoomFieldDirection({
        room: sameLangLastMsg,
        selfId: "u-self",
        myLanguage,
      });
      assert.notEqual(dirSameLangLastMsg.source, dirSameLangLastMsg.target);

      // Dialogue with no floor holder, no messages, and no peers
      const emptyDialogue = makeRoom({
        mode: "dialogue",
        hostLanguage: myLanguage,
        languages,
        participants: [],
        messages: [],
      });
      const dirEmptyDialogue = resolveRoomFieldDirection({
        room: emptyDialogue,
        selfId: "u-self",
        myLanguage,
      });
      assert.notEqual(dirEmptyDialogue.source, dirEmptyDialogue.target);
    }
  }
});

test("validateRoomJoinLanguage allows speaker language in Broadcast rooms and never silently swaps disallowed languages", () => {
  // Broadcast room with English host -> English listener is allowed directly!
  const enBroadcast = makeRoom({
    mode: "broadcast",
    pairId: "km-en",
    hostLanguage: "en",
    languages: ["km", "vi", "zh", "en"],
  });
  for (const lang of ALL_ROOM_LANGUAGES) {
    assert.deepEqual(validateRoomJoinLanguage(enBroadcast, lang), {
      ok: true,
      language: lang,
    });
  }

  // Restricted Dialogue room (km + vi) rejects "en" explicitly instead of silently swapping
  const kmViDialogue = makeRoom({
    mode: "dialogue",
    pairId: "km-vi",
    hostLanguage: "km",
    languages: ["km", "vi"],
  });
  assert.deepEqual(validateRoomJoinLanguage(kmViDialogue, "vi"), {
    ok: true,
    language: "vi",
  });
  assert.deepEqual(validateRoomJoinLanguage(kmViDialogue, "en"), {
    ok: false,
    allowedLanguages: ["km", "vi"],
  });
});
