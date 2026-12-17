import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import { WebSocket } from "ws";

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (addr && typeof addr === "object") {
        const port = addr.port;
        srv.close(() => resolve(port));
      } else {
        srv.close(() => reject(new Error("Could not determine free port")));
      }
    });
    srv.on("error", reject);
  });
}

function nextWsMessage(ws: WebSocket, predicate?: (msg: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("Timed out waiting for WebSocket message"));
    }, 5000);
    const onMessage = (raw: WebSocket.RawData) => {
      try {
        const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
        if (!predicate || predicate(msg)) {
          cleanup();
          resolve(msg);
        }
      } catch {
        // Ignore parse failures in test listener
      }
    };
    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };
    const cleanup = () => {
      clearTimeout(timer);
      ws.off("message", onMessage);
      ws.off("error", onError);
    };
    ws.on("message", onMessage);
    ws.on("error", onError);
  });
}

let serverProc: ChildProcess | null = null;
let baseUrl = "";
let wsBaseUrl = "";

before(async () => {
  const port = await getFreePort();
  baseUrl = `http://127.0.0.1:${port}`;
  wsBaseUrl = `ws://127.0.0.1:${port}`;

  serverProc = spawn(process.execPath, ["server.js"], {
    env: { ...process.env, PORT: String(port), GEMINI_API_KEY: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });

  await new Promise<void>((resolve, reject) => {
    let logs = "";
    const timer = setTimeout(() => reject(new Error(`Server start timeout: ${logs}`)), 8000);
    serverProc?.stdout?.on("data", (chunk) => {
      logs += chunk.toString();
      if (logs.includes("listening")) {
        clearTimeout(timer);
        resolve();
      }
    });
    serverProc?.stderr?.on("data", (chunk) => {
      logs += chunk.toString();
    });
    serverProc?.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exited early (${code}): ${logs}`));
    });
  });
});

after(() => {
  serverProc?.kill();
  serverProc = null;
});

test("GET /api/health and static SPA routes respond cleanly without API key", async () => {
  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthRes.status, 200);
  const health = (await healthRes.json()) as Record<string, unknown>;
  assert.equal(health.ok, true);
  assert.equal(health.service, "MMQTranslator");
  assert.equal(health.mode, "production");
  assert.equal(health.apiKeyConfigured, false);
  const dirs = health.supportedDirections as string[];
  assert.equal(dirs.length, 12);
  for (const d of ["vi->en", "en->vi", "vi->zh", "zh->vi"]) {
    assert.ok(dirs.includes(d), `Expected /api/health supportedDirections to include ${d}`);
  }

  const rootRes = await fetch(`${baseUrl}/`);
  assert.equal(rootRes.status, 200);
  const html = await rootRes.text();
  assert.ok(html.includes("<title>MMQTranslator"));
  assert.ok(html.includes("data:image/svg+xml"));

  const spaRes = await fetch(`${baseUrl}/?room=MK-1234`);
  assert.equal(spaRes.status, 200);
});

test("Unknown /api paths and malformed JSON return structured JSON errors", async () => {
  const apiRoot = await fetch(`${baseUrl}/api`);
  assert.equal(apiRoot.status, 404);
  const apiRootJson = (await apiRoot.json()) as { error?: string };
  assert.ok(apiRootJson.error);

  const apiUnknown = await fetch(`${baseUrl}/api/does-not-exist`);
  assert.equal(apiUnknown.status, 404);

  const badJson = await fetch(`${baseUrl}/api/translate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{bad",
  });
  assert.equal(badJson.status, 400);
  const badJsonBody = (await badJson.json()) as { error?: string };
  assert.match(badJsonBody.error ?? "", /JSON/i);
});

test("Translation & TTS endpoints enforce API key guard (503) and clean status codes", async () => {
  const tr = await fetch(`${baseUrl}/api/translate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: "hello", sourceLang: "en", targetLang: "zh" }),
  });
  assert.equal(tr.status, 503);

  const aud = await fetch(`${baseUrl}/api/translate-audio`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ audioBase64: "short", sourceLang: "km", targetLang: "vi" }),
  });
  assert.equal(aud.status, 503);

  const tts = await fetch(`${baseUrl}/api/tts`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: "hello", targetLang: "en" }),
  });
  assert.equal(tts.status, 503);
});

test("Broadcast rooms align pairId for vi/en/zh hosts, support 4 languages, enforce roles, and handle listener language updates", async () => {
  // Missing room returns 404
  const notFound = await fetch(`${baseUrl}/api/rooms/MK-NONE`);
  assert.equal(notFound.status, 404);

  // Create Vietnamese broadcast room even if mismatched pairId was passed
  const createRes = await fetch(`${baseUrl}/api/rooms`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      mode: "broadcast",
      pairId: "zh-en",
      hostLanguage: "vi",
      glossary: "Bavet",
    }),
  });
  assert.equal(createRes.status, 201);
  const created = (await createRes.json()) as {
    roomCode: string;
    hostToken: string;
    room: { pairId: string; hostLanguage: string; languages: string[] };
  };
  assert.equal(created.room.hostLanguage, "vi");
  assert.equal(created.room.pairId, "km-vi");
  assert.deepEqual(created.room.languages, ["km", "vi", "zh", "en"]);
  assert.ok(typeof created.hostToken === "string" && created.hostToken.length >= 16);

  // Public lookup returns join metadata only (no messages, participants, or glossary leaked)
  const lookupRes = await fetch(`${baseUrl}/api/rooms/${created.roomCode}`);
  assert.equal(lookupRes.status, 200);
  const lookupBody = (await lookupRes.json()) as { room: Record<string, unknown> };
  assert.equal(lookupBody.room.roomCode, created.roomCode);
  assert.equal(lookupBody.room.mode, "broadcast");
  assert.deepEqual(lookupBody.room.languages, ["km", "vi", "zh", "en"]);
  assert.equal("messages" in lookupBody.room, false);
  assert.equal("participants" in lookupBody.room, false);
  assert.equal("glossary" in lookupBody.room, false);

  // Legitimate host joins with hostToken -> granted speaker & isHost
  const hostWs = new WebSocket(
    `${wsBaseUrl}/api/room-ws?room=${created.roomCode}&name=Host&role=speaker&host=1&hostToken=${encodeURIComponent(created.hostToken)}&lang=vi`
  );
  const hostInit = await nextWsMessage(hostWs, (m) => m.type === "room:init");
  assert.equal((hostInit.room as { roomCode: string }).roomCode, created.roomCode);
  const hostId = hostInit.selfId as string;
  const hostEntry = (
    hostInit.room as { participants: Array<{ id: string; role: string; isHost: boolean }> }
  ).participants.find((p) => p.id === hostId);
  assert.equal(hostEntry?.role, "speaker");
  assert.equal(hostEntry?.isHost, true);

  // Spoofed speaker without hostToken -> downgraded to listener and cannot broadcast
  const spoofWs = new WebSocket(
    `${wsBaseUrl}/api/room-ws?room=${created.roomCode}&name=Spoofer&role=speaker&host=1&lang=vi`
  );
  const spoofInit = await nextWsMessage(spoofWs, (m) => m.type === "room:init");
  const spoofId = spoofInit.selfId as string;
  const spoofEntry = (
    spoofInit.room as { participants: Array<{ id: string; role: string; isHost: boolean }> }
  ).participants.find((p) => p.id === spoofId);
  assert.equal(spoofEntry?.role, "listener");
  assert.equal(spoofEntry?.isHost, false);
  spoofWs.send(JSON.stringify({ type: "room:speak_text", text: "Hijack attempt" }));
  const spoofErr = await nextWsMessage(spoofWs, (m) => m.type === "room:error");
  assert.match(String(spoofErr.message ?? ""), /Listeners cannot broadcast/i);
  spoofWs.close();

  // Chinese listener joins (?lang=zh) -> accepted as "zh"
  const listenerZhWs = new WebSocket(
    `${wsBaseUrl}/api/room-ws?room=${created.roomCode}&name=GuestZh&role=listener&host=0&lang=zh`
  );
  const listenerZhInit = await nextWsMessage(listenerZhWs, (m) => m.type === "room:init");
  const listenerZhId = listenerZhInit.selfId as string;
  const listenerZhEntry = (
    listenerZhInit.room as { participants: Array<{ id: string; language: string; role: string }> }
  ).participants.find((p) => p.id === listenerZhId);
  assert.equal(listenerZhEntry?.role, "listener");
  assert.equal(listenerZhEntry?.language, "zh");

  // English listener joins (?lang=en) -> accepted as "en"
  const listenerEnWs = new WebSocket(
    `${wsBaseUrl}/api/room-ws?room=${created.roomCode}&name=GuestEn&role=listener&host=0&lang=en`
  );
  const listenerEnInit = await nextWsMessage(listenerEnWs, (m) => m.type === "room:init");
  const listenerEnId = listenerEnInit.selfId as string;
  const listenerEnEntry = (
    listenerEnInit.room as { participants: Array<{ id: string; language: string; role: string }> }
  ).participants.find((p) => p.id === listenerEnId);
  assert.equal(listenerEnEntry?.role, "listener");
  assert.equal(listenerEnEntry?.language, "en");

  // Listener switches language via participant:update to "km"
  const switchStatePromise = nextWsMessage(
    listenerZhWs,
    (m) =>
      m.type === "room:state" &&
      (m.room as { participants: Array<{ id: string; language: string }> }).participants.some(
        (p) => p.id === listenerZhId && p.language === "km"
      )
  );
  listenerZhWs.send(JSON.stringify({ type: "participant:update", language: "km" }));
  const switchedState = await switchStatePromise;
  const switchedParticipants = (
    switchedState.room as { participants: Array<{ id: string; language: string }> }
  ).participants;
  assert.equal(switchedParticipants.find((p) => p.id === listenerZhId)?.language, "km");
  assert.equal(switchedParticipants.find((p) => p.id === listenerEnId)?.language, "en");

  // Listener joins with invalid language (?lang=fr) -> server normalizes to "km"
  const listenerInvalidWs = new WebSocket(
    `${wsBaseUrl}/api/room-ws?room=${created.roomCode}&name=GuestInvalid&role=listener&host=0&lang=fr`
  );
  const listenerInvalidInit = await nextWsMessage(listenerInvalidWs, (m) => m.type === "room:init");
  const listenerInvalidId = listenerInvalidInit.selfId as string;
  const listenerInvalidEntry = (
    listenerInvalidInit.room as {
      participants: Array<{ id: string; language: string; role: string }>;
    }
  ).participants.find((p) => p.id === listenerInvalidId);
  assert.equal(listenerInvalidEntry?.role, "listener");
  assert.equal(listenerInvalidEntry?.language, "km");

  // Listener cannot claim floor or broadcast text (both English message and stable code returned)
  listenerZhWs.send(JSON.stringify({ type: "floor:claim" }));
  const floorErr = await nextWsMessage(listenerZhWs, (m) => m.type === "room:error");
  assert.match(String(floorErr.message ?? ""), /Only the main speaker/i);
  assert.equal(floorErr.code, "ROOM_ONLY_SPEAKER_CAN_BROADCAST");

  listenerZhWs.send(JSON.stringify({ type: "room:speak_text", text: "Hello" }));
  const speakErr = await nextWsMessage(listenerZhWs, (m) => m.type === "room:error");
  assert.match(String(speakErr.message ?? ""), /Listeners cannot broadcast/i);
  assert.equal(speakErr.code, "ROOM_LISTENER_CANNOT_SPEAK");

  // Missing room lookup returns stable ROOM_NOT_FOUND code alongside English error
  const missingRoomRes = await fetch(`${baseUrl}/api/rooms/ZZ-9999`);
  assert.equal(missingRoomRes.status, 404);
  const missingRoomJson = (await missingRoomRes.json()) as { error?: string; code?: string };
  assert.equal(missingRoomJson.code, "ROOM_NOT_FOUND");
  assert.match(String(missingRoomJson.error ?? ""), /not found/i);

  // Ping / pong heartbeat works
  hostWs.send(JSON.stringify({ type: "ping" }));
  const pong = await nextWsMessage(hostWs, (m) => m.type === "pong");
  assert.equal(pong.type, "pong");

  // Same-language Broadcast listener: English speaker room joined in English stays role="listener", language="en"
  const enRoomRes = await fetch(`${baseUrl}/api/rooms`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      mode: "broadcast",
      pairId: "vi-en",
      hostLanguage: "en",
    }),
  });
  assert.equal(enRoomRes.status, 201);
  const enRoomCreated = (await enRoomRes.json()) as {
    roomCode: string;
    room: { pairId: string; hostLanguage: string };
  };
  assert.equal(enRoomCreated.room.pairId, "vi-en");
  assert.equal(enRoomCreated.room.hostLanguage, "en");

  const sameLangListenerWs = new WebSocket(
    `${wsBaseUrl}/api/room-ws?room=${enRoomCreated.roomCode}&name=SameLangEn&role=listener&host=0&lang=en`
  );
  const sameLangInit = await nextWsMessage(sameLangListenerWs, (m) => m.type === "room:init");
  const sameLangId = sameLangInit.selfId as string;
  const sameLangEntry = (
    sameLangInit.room as { participants: Array<{ id: string; language: string; role: string }> }
  ).participants.find((p) => p.id === sameLangId);
  assert.equal(sameLangEntry?.role, "listener");
  assert.equal(sameLangEntry?.language, "en");
  sameLangListenerWs.close();

  hostWs.close();
  listenerZhWs.close();
  listenerEnWs.close();
  listenerInvalidWs.close();
});

test("Dialogue rooms enforce floor lock, release cleanly on missing API key, and release on abrupt disconnect", async () => {
  const createRes = await fetch(`${baseUrl}/api/rooms`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode: "dialogue", pairId: "km-en" }),
  });
  assert.equal(createRes.status, 201);
  const { roomCode } = (await createRes.json()) as { roomCode: string };

  const wsA = new WebSocket(
    `${wsBaseUrl}/api/room-ws?room=${roomCode}&name=Alice&role=speaker&host=1&lang=km`
  );
  const initA = await nextWsMessage(wsA, (m) => m.type === "room:init");
  const idA = initA.selfId as string;

  const wsB = new WebSocket(
    `${wsBaseUrl}/api/room-ws?room=${roomCode}&name=Bob&role=speaker&host=0&lang=en`
  );
  await nextWsMessage(wsB, (m) => m.type === "room:init");

  // Alice claims floor
  const claimStatePromise = nextWsMessage(
    wsB,
    (m) => m.type === "room:state" && (m.room as { floorHolderId: string | null }).floorHolderId === idA
  );
  wsA.send(JSON.stringify({ type: "floor:claim" }));
  const stateClaimed = await claimStatePromise;
  assert.equal((stateClaimed.room as { floorHolderId: string }).floorHolderId, idA);

  // Bob gets rejected while Alice holds floor
  const bobErrPromise = nextWsMessage(wsB, (m) => m.type === "room:error");
  wsB.send(JSON.stringify({ type: "floor:claim" }));
  const errB = await bobErrPromise;
  assert.match(String(errB.message ?? ""), /Alice/i);

  // Alice tries speaking without API key -> receives error AND floor releases cleanly
  const errSpeakPromise = nextWsMessage(wsA, (m) => m.type === "room:error");
  const releasedPromise = nextWsMessage(
    wsB,
    (m) => m.type === "room:state" && (m.room as { floorHolderId: string | null }).floorHolderId === null
  );
  wsA.send(JSON.stringify({ type: "room:speak_text", text: "សួស្តី" }));
  const [errSpeak, stateReleased] = await Promise.all([errSpeakPromise, releasedPromise]);
  assert.match(String(errSpeak.message ?? ""), /GEMINI_API_KEY/i);
  assert.equal((stateReleased.room as { floorHolderId: string | null }).floorHolderId, null);

  // Bob claims floor and disconnects abruptly -> floor releases automatically
  const bobClaimPromise = nextWsMessage(
    wsA,
    (m) => m.type === "room:state" && (m.room as { floorHolderId: string | null }).floorHolderId !== null
  );
  wsB.send(JSON.stringify({ type: "floor:claim" }));
  await bobClaimPromise;
  const dropReleasePromise = nextWsMessage(
    wsA,
    (m) => m.type === "room:state" && (m.room as { floorHolderId: string | null }).floorHolderId === null
  );
  wsB.close();
  const stateAfterDrop = await dropReleasePromise;
  assert.equal((stateAfterDrop.room as { floorHolderId: string | null }).floorHolderId, null);

  wsA.close();
});

test("Multi-language Dialogue rooms support 3–4 languages simultaneously and enforce custom room language subsets", async () => {
  type RoomSnap = {
    roomCode: string;
    mode: string;
    hostLanguage: string;
    languages: string[];
    floorHolderId: string | null;
    participants: Array<{ id: string; name: string; role: string; language: string }>;
  };

  // 1. Default 4-language Dialogue room
  const create4Res = await fetch(`${baseUrl}/api/rooms`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      mode: "dialogue",
      languages: ["km", "vi", "zh", "en"],
      hostLanguage: "km",
    }),
  });
  assert.equal(create4Res.status, 201);
  const created4 = (await create4Res.json()) as { roomCode: string; room: RoomSnap };
  assert.equal(created4.room.mode, "dialogue");
  assert.equal(created4.room.hostLanguage, "km");
  assert.deepEqual(created4.room.languages, ["km", "vi", "zh", "en"]);

  const wsKm = new WebSocket(
    `${wsBaseUrl}/api/room-ws?room=${created4.roomCode}&name=Sokha&role=speaker&host=1&lang=km`
  );
  const initKm = await nextWsMessage(wsKm, (m) => m.type === "room:init");
  const idKm = initKm.selfId as string;

  const wsVi = new WebSocket(
    `${wsBaseUrl}/api/room-ws?room=${created4.roomCode}&name=Linh&role=speaker&host=0&lang=vi`
  );
  const initVi = await nextWsMessage(wsVi, (m) => m.type === "room:init");
  const idVi = initVi.selfId as string;

  const wsZh = new WebSocket(
    `${wsBaseUrl}/api/room-ws?room=${created4.roomCode}&name=Wei&role=speaker&host=0&lang=zh`
  );
  const initZh = await nextWsMessage(wsZh, (m) => m.type === "room:init");
  const idZh = initZh.selfId as string;

  const wsEn = new WebSocket(
    `${wsBaseUrl}/api/room-ws?room=${created4.roomCode}&name=Alex&role=speaker&host=0&lang=en`
  );
  const initEn = await nextWsMessage(wsEn, (m) => m.type === "room:init");
  const idEn = initEn.selfId as string;

  const participants4 = (initEn.room as RoomSnap).participants;
  assert.equal(participants4.length, 4);
  assert.equal(participants4.find((p) => p.id === idKm)?.language, "km");
  assert.equal(participants4.find((p) => p.id === idVi)?.language, "vi");
  assert.equal(participants4.find((p) => p.id === idZh)?.language, "zh");
  assert.equal(participants4.find((p) => p.id === idEn)?.language, "en");

  // Participant switches language (en -> vi) via participant:update
  const switchPromise = nextWsMessage(
    wsKm,
    (m) =>
      m.type === "room:state" &&
      (m.room as RoomSnap).participants.some((p) => p.id === idEn && p.language === "vi")
  );
  wsEn.send(JSON.stringify({ type: "participant:update", language: "vi" }));
  const switchedState = await switchPromise;
  assert.equal(
    (switchedState.room as RoomSnap).participants.find((p) => p.id === idEn)?.language,
    "vi"
  );

  // Verify floor lock across 3+ participants
  const zhClaimKm = nextWsMessage(
    wsKm,
    (m) => m.type === "room:state" && (m.room as RoomSnap).floorHolderId === idZh
  );
  const zhClaimVi = nextWsMessage(
    wsVi,
    (m) => m.type === "room:state" && (m.room as RoomSnap).floorHolderId === idZh
  );
  const zhClaimEn = nextWsMessage(
    wsEn,
    (m) => m.type === "room:state" && (m.room as RoomSnap).floorHolderId === idZh
  );
  wsZh.send(JSON.stringify({ type: "floor:claim" }));
  await Promise.all([zhClaimKm, zhClaimVi, zhClaimEn]);

  const viRejected = nextWsMessage(wsVi, (m) => m.type === "room:error");
  const enRejected = nextWsMessage(wsEn, (m) => m.type === "room:error");
  wsVi.send(JSON.stringify({ type: "floor:claim" }));
  wsEn.send(JSON.stringify({ type: "floor:claim" }));
  const [errVi, errEn] = await Promise.all([viRejected, enRejected]);
  assert.match(String(errVi.message ?? ""), /Wei/i);
  assert.match(String(errEn.message ?? ""), /Wei/i);

  const zhReleased = nextWsMessage(
    wsVi,
    (m) => m.type === "room:state" && (m.room as RoomSnap).floorHolderId === null
  );
  wsZh.send(JSON.stringify({ type: "floor:release" }));
  await zhReleased;

  const viClaimed = nextWsMessage(
    wsKm,
    (m) => m.type === "room:state" && (m.room as RoomSnap).floorHolderId === idVi
  );
  wsVi.send(JSON.stringify({ type: "floor:claim" }));
  const stateViClaim = await viClaimed;
  assert.equal((stateViClaim.room as RoomSnap).floorHolderId, idVi);

  wsKm.close();
  wsVi.close();
  wsZh.close();
  wsEn.close();

  // 2. Custom 3-language Dialogue room (excludes "en")
  const create3Res = await fetch(`${baseUrl}/api/rooms`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      mode: "dialogue",
      languages: ["km", "vi", "zh"],
      hostLanguage: "km",
    }),
  });
  assert.equal(create3Res.status, 201);
  const created3 = (await create3Res.json()) as { roomCode: string; room: RoomSnap };
  assert.deepEqual(created3.room.languages, ["km", "vi", "zh"]);

  const ws3Km = new WebSocket(
    `${wsBaseUrl}/api/room-ws?room=${created3.roomCode}&name=Host3&role=speaker&host=1&lang=km`
  );
  const init3Km = await nextWsMessage(ws3Km, (m) => m.type === "room:init");
  const id3Km = init3Km.selfId as string;
  assert.equal(
    (init3Km.room as RoomSnap).participants.find((p) => p.id === id3Km)?.language,
    "km"
  );

  const ws3Zh = new WebSocket(
    `${wsBaseUrl}/api/room-ws?room=${created3.roomCode}&name=GuestZh3&role=speaker&host=0&lang=zh`
  );
  const init3Zh = await nextWsMessage(ws3Zh, (m) => m.type === "room:init");
  const id3Zh = init3Zh.selfId as string;
  assert.equal(
    (init3Zh.room as RoomSnap).participants.find((p) => p.id === id3Zh)?.language,
    "zh"
  );

  // Wait for ws3Zh to observe the 3rd participant joining before testing participant:update
  const zhSeesThird = nextWsMessage(
    ws3Zh,
    (m) => m.type === "room:state" && (m.room as RoomSnap).participants.length === 3
  );

  // ?lang=en is not in room -> normalized to an allowed room language ("vi" or "km")
  const ws3En = new WebSocket(
    `${wsBaseUrl}/api/room-ws?room=${created3.roomCode}&name=GuestEn3&role=speaker&host=0&lang=en`
  );
  const init3En = await nextWsMessage(ws3En, (m) => m.type === "room:init");
  const id3En = init3En.selfId as string;
  const en3Entry = (init3En.room as RoomSnap).participants.find((p) => p.id === id3En);
  assert.ok(
    en3Entry && (en3Entry.language === "vi" || en3Entry.language === "km"),
    `Expected normalized room language ("vi" or "km"), got ${en3Entry?.language}`
  );
  assert.notEqual(en3Entry.language, "en");
  await zhSeesThird;

  // participant:update with "en" (disallowed in this 3-language room) is ignored
  const afterDisallowedUpdate = nextWsMessage(ws3Zh, (m) => m.type === "room:state");
  ws3Zh.send(JSON.stringify({ type: "participant:update", language: "en" }));
  const stateAfterIgnored = await afterDisallowedUpdate;
  const participants3 = (stateAfterIgnored.room as RoomSnap).participants;
  assert.equal(participants3.find((p) => p.id === id3Zh)?.language, "zh");
  assert.ok(participants3.every((p) => p.language !== "en"));

  ws3Km.close();
  ws3Zh.close();
  ws3En.close();
});

test("Live Translate WebSocket rejects missing API key and unknown WS upgrade paths fail cleanly", async () => {
  const liveWs = new WebSocket(
    `${wsBaseUrl}/api/live-translate?sourceLang=km&targetLang=vi`
  );
  const errMsg = await nextWsMessage(liveWs, (m) => m.type === "error");
  assert.match(String(errMsg.message ?? ""), /GEMINI_API_KEY/i);

  // Unknown upgrade path rejects instead of hanging
  await assert.rejects(
    () =>
      new Promise<void>((resolve, reject) => {
        const badWs = new WebSocket(`${wsBaseUrl}/api/unknown-ws`);
        badWs.on("open", () => {
          badWs.close();
          resolve();
        });
        badWs.on("error", reject);
      })
  );
});

test("Production HTTP security headers, Brotli pre-compression, immutable assets, 404 missing assets, and JSON 413", async () => {
  const rootRes = await fetch(`${baseUrl}/`, { headers: { "Accept-Encoding": "br, gzip" } });
  assert.equal(rootRes.status, 200);
  assert.equal(rootRes.headers.get("x-powered-by"), null);
  assert.equal(rootRes.headers.get("x-content-type-options"), "nosniff");
  assert.equal(rootRes.headers.get("x-frame-options"), "DENY");
  assert.equal(rootRes.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
  assert.equal(rootRes.headers.get("cache-control"), "no-cache");

  const html = await rootRes.text();
  const jsMatch = html.match(/\/assets\/[^"']+\.js/);
  assert.ok(jsMatch, "Expected hashed JS asset link in index.html");

  const assetRes = await fetch(`${baseUrl}${jsMatch[0]}`, {
    headers: { "Accept-Encoding": "br, gzip" },
  });
  assert.equal(assetRes.status, 200);
  assert.equal(assetRes.headers.get("cache-control"), "public, max-age=31536000, immutable");
  assert.equal(assetRes.headers.get("content-encoding"), "br");

  // Missing asset returns 404 (never 200 text/html SPA fallback)
  const missingRes = await fetch(`${baseUrl}/assets/nonexistent-old-hash.js`);
  assert.equal(missingRes.status, 404);
  assert.doesNotMatch(missingRes.headers.get("content-type") ?? "", /text\/html/i);

  // Service worker has no-store headers and build-stamped version
  const swRes = await fetch(`${baseUrl}/sw.js`);
  assert.equal(swRes.status, 200);
  assert.equal(swRes.headers.get("cache-control"), "no-cache, no-store, must-revalidate");
  const swCode = await swRes.text();
  assert.equal(swCode.includes("__MMQ_SW_VERSION__"), false);

  // /api/health has Cache-Control: no-store
  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthRes.headers.get("cache-control"), "no-store");

  // Oversized JSON payload to /api/translate (>64KB) returns JSON 413 (not HTML)
  const hugeBody = JSON.stringify({ text: "a".repeat(80_000), sourceLang: "km", targetLang: "vi" });
  const bigRes = await fetch(`${baseUrl}/api/translate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: hugeBody,
  });
  assert.equal(bigRes.status, 413);
  assert.match(bigRes.headers.get("content-type") ?? "", /application\/json/i);
  const bigJson = (await bigRes.json()) as { error?: string };
  assert.ok(bigJson.error);
});

test("WebSocket hardening: cross-origin rejected, short-audio releases Dialogue floor, compact room:state, and oversized frames do not crash server", async () => {
  // 1. Cross-origin WS upgrade rejected with 403
  await assert.rejects(
    () =>
      new Promise<void>((resolve, reject) => {
        const crossWs = new WebSocket(`${wsBaseUrl}/api/live-translate?sourceLang=km&targetLang=vi`, {
          headers: { Origin: "https://evil.example" },
        });
        crossWs.on("open", () => {
          crossWs.close();
          resolve();
        });
        crossWs.on("error", reject);
      })
  );

  // 2. Short-audio / empty-text turns release Dialogue floor cleanly (no deadlock) + compact room:state
  const createRes = await fetch(`${baseUrl}/api/rooms`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode: "dialogue", languages: ["km", "vi", "en"], hostLanguage: "km" }),
  });
  assert.equal(createRes.status, 201);
  const { roomCode, hostToken } = (await createRes.json()) as { roomCode: string; hostToken: string };

  const wsA = new WebSocket(
    `${wsBaseUrl}/api/room-ws?room=${roomCode}&name=Alice&role=speaker&host=1&hostToken=${encodeURIComponent(hostToken)}&lang=km`
  );
  const initA = await nextWsMessage(wsA, (m) => m.type === "room:init");
  const idA = initA.selfId as string;

  const wsB = new WebSocket(
    `${wsBaseUrl}/api/room-ws?room=${roomCode}&name=Bob&role=speaker&host=0&lang=en`
  );
  await nextWsMessage(wsB, (m) => m.type === "room:init");

  // Claim floor -> state broadcast should omit heavy `messages` array
  const claimedP = nextWsMessage(
    wsB,
    (m) => m.type === "room:state" && (m.room as { floorHolderId: string | null }).floorHolderId === idA
  );
  wsA.send(JSON.stringify({ type: "floor:claim" }));
  const claimedMsg = await claimedP;
  assert.equal("messages" in (claimedMsg.room as Record<string, unknown>), false);

  // Send too-short audio (< 100 base64 chars) -> floor MUST release cleanly!
  const releasedP = nextWsMessage(
    wsB,
    (m) => m.type === "room:state" && (m.room as { floorHolderId: string | null }).floorHolderId === null
  );
  wsA.send(JSON.stringify({ type: "room:speak_audio", audioBase64: "AAAA", mimeType: "audio/wav" }));
  const releasedMsg = await releasedP;
  assert.equal((releasedMsg.room as { floorHolderId: string | null }).floorHolderId, null);

  // Malformed JSON frame does not crash room socket or server
  wsA.send("{not-json");

  // 3. Oversized payload (>64KB) on /api/live-translate closes socket cleanly without crashing server
  const liveWs = new WebSocket(`${wsBaseUrl}/api/live-translate?sourceLang=km&targetLang=vi`);
  await new Promise<void>((resolve) => {
    liveWs.on("open", () => {
      try {
        liveWs.send("x".repeat(90_000));
      } catch {
        // Ignore client write error
      }
    });
    liveWs.on("close", () => resolve());
    liveWs.on("error", () => resolve());
    setTimeout(resolve, 1500);
  });

  // Server must still be completely healthy
  const healthAfter = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthAfter.status, 200);

  wsA.close();
  wsB.close();
});

test("POST /api/translate-audio validates candidateLanguages cleanly (Phase 6)", async () => {
  const port = await getFreePort();
  const proc = spawn(process.execPath, ["server.js"], {
    env: {
      ...process.env,
      PORT: String(port),
      GEMINI_API_KEY: "dummy-validation-key",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  try {
    await new Promise<void>((resolve, reject) => {
      let logs = "";
      const timer = setTimeout(() => reject(new Error(`Start timeout: ${logs}`)), 8000);
      proc.stdout?.on("data", (c) => {
        logs += c.toString();
        if (logs.includes("listening")) {
          clearTimeout(timer);
          resolve();
        }
      });
      proc.stderr?.on("data", (c) => {
        logs += c.toString();
      });
      proc.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`Exited early (${code}): ${logs}`));
      });
    });

    const dummyWav = "A".repeat(200);
    for (const bad of [["km", "km"], ["km"], ["km", "fr"], "km,zh"]) {
      const res = await fetch(`http://127.0.0.1:${port}/api/translate-audio`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          audioBase64: dummyWav,
          mimeType: "audio/wav",
          candidateLanguages: bad,
        }),
      });
      assert.equal(res.status, 400, `Expected 400 for candidateLanguages=${JSON.stringify(bad)}`);
      const body = (await res.json()) as { code?: string };
      assert.equal(body.code, "INVALID_LANGUAGE");
    }
  } finally {
    proc.kill();
  }
});
