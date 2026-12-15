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

test("Broadcast rooms align pairId for vi/en/zh hosts, enforce roles, and handle listener language updates", async () => {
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
    room: { pairId: string; hostLanguage: string };
  };
  assert.equal(created.room.hostLanguage, "vi");
  assert.equal(created.room.pairId, "km-vi");

  // Host joins
  const hostWs = new WebSocket(
    `${wsBaseUrl}/api/room-ws?room=${created.roomCode}&name=Host&role=speaker&host=1&lang=vi`
  );
  const hostInit = await nextWsMessage(hostWs, (m) => m.type === "room:init");
  assert.equal((hostInit.room as { roomCode: string }).roomCode, created.roomCode);

  // Listener joins with invalid language for a vi room (?lang=zh) -> server normalizes to km!
  const listenerWs = new WebSocket(
    `${wsBaseUrl}/api/room-ws?room=${created.roomCode}&name=Guest&role=listener&host=0&lang=zh`
  );
  const listenerInit = await nextWsMessage(listenerWs, (m) => m.type === "room:init");
  const listenerSelfId = listenerInit.selfId as string;
  const listenerEntry = (
    listenerInit.room as { participants: Array<{ id: string; language: string; role: string }> }
  ).participants.find((p) => p.id === listenerSelfId);
  assert.equal(listenerEntry?.role, "listener");
  assert.equal(listenerEntry?.language, "km");

  // Listener cannot claim floor or broadcast text
  listenerWs.send(JSON.stringify({ type: "floor:claim" }));
  const floorErr = await nextWsMessage(listenerWs, (m) => m.type === "room:error");
  assert.match(String(floorErr.message ?? ""), /Only the main speaker/i);

  listenerWs.send(JSON.stringify({ type: "room:speak_text", text: "Hello" }));
  const speakErr = await nextWsMessage(listenerWs, (m) => m.type === "room:error");
  assert.match(String(speakErr.message ?? ""), /Listeners cannot broadcast/i);

  // Ping / pong heartbeat works
  hostWs.send(JSON.stringify({ type: "ping" }));
  const pong = await nextWsMessage(hostWs, (m) => m.type === "pong");
  assert.equal(pong.type, "pong");

  hostWs.close();
  listenerWs.close();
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
