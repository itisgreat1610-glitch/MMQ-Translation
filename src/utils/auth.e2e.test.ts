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

function extractSessionCookie(res: Response): string {
  const setCookie = res.headers.get("set-cookie") ?? "";
  const match = setCookie.match(/mmq_session=[^;]+/);
  return match ? match[0] : "";
}

let serverProc: ChildProcess | null = null;
let baseUrl = "";
let wsBaseUrl = "";

const ADMIN_EMAIL = "gladtidingsstudents2026@gmail.com";
const ADMIN_PASS = "AdminPass2026!";

before(async () => {
  const port = await getFreePort();
  baseUrl = `http://127.0.0.1:${port}`;
  wsBaseUrl = `ws://127.0.0.1:${port}`;

  serverProc = spawn(process.execPath, ["server.js"], {
    env: {
      ...process.env,
      PORT: String(port),
      GEMINI_API_KEY: "",
      DATABASE_URL: "",
      ADMIN_EMAIL,
      ADMIN_PASSWORD: ADMIN_PASS,
      APP_SECRET: "e2e-test-secret-key",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  await new Promise<void>((resolve, reject) => {
    let logs = "";
    const timer = setTimeout(
      () => reject(new Error(`Auth server start timeout: ${logs}`)),
      12_000
    );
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
      reject(new Error(`Auth server exited early (${code}): ${logs}`));
    });
  });
});

after(() => {
  serverProc?.kill();
  serverProc = null;
});

test("Auth gate blocks unauthenticated API & WS requests while keeping /api/health and /api/auth/me accessible", async () => {
  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthRes.status, 200);
  const health = (await healthRes.json()) as {
    ok: boolean;
    authEnabled: boolean;
    apiKeyConfigured: boolean;
  };
  assert.equal(health.ok, true);
  assert.equal(health.authEnabled, true);
  assert.equal(health.apiKeyConfigured, false);

  const meRes = await fetch(`${baseUrl}/api/auth/me`);
  assert.equal(meRes.status, 200);
  const me = (await meRes.json()) as {
    authEnabled: boolean;
    authenticated: boolean;
    user: unknown;
  };
  assert.equal(me.authEnabled, true);
  assert.equal(me.authenticated, false);
  assert.equal(me.user, null);

  const translateRes = await fetch(`${baseUrl}/api/translate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: "hello", sourceLang: "en", targetLang: "km" }),
  });
  assert.equal(translateRes.status, 401);

  const roomsRes = await fetch(`${baseUrl}/api/rooms`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode: "dialogue" }),
  });
  assert.equal(roomsRes.status, 401);

  const adminRes = await fetch(`${baseUrl}/api/admin/overview`);
  assert.equal(adminRes.status, 401);

  // Unauthenticated WebSocket upgrade must reject
  await assert.rejects(
    () =>
      new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(
          `${wsBaseUrl}/api/live-translate?sourceLang=km&targetLang=vi`
        );
        ws.on("open", () => {
          ws.close();
          resolve();
        });
        ws.on("error", reject);
      })
  );
});

test("Admin can log in, save/mask/clear Gemini API key, toggle pause switch, and manage internal student accounts", async () => {
  // 1. Admin logs in
  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASS }),
  });
  assert.equal(loginRes.status, 200);
  const adminCookie = extractSessionCookie(loginRes);
  assert.ok(adminCookie.startsWith("mmq_session="));

  const loginBody = (await loginRes.json()) as {
    user: { email: string; role: string };
  };
  assert.equal(loginBody.user.email, ADMIN_EMAIL);
  assert.equal(loginBody.user.role, "admin");

  // 2. Admin saves a Gemini API key via Admin Panel API
  const saveKeyRes = await fetch(`${baseUrl}/api/admin/settings`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Cookie: adminCookie,
    },
    body: JSON.stringify({ apiKey: "AIzaSyTestAdminKeyValue9876" }),
  });
  assert.equal(saveKeyRes.status, 200);
  const savedSettings = (await saveKeyRes.json()) as {
    apiKey: { configured: boolean; source: string; maskedKey: string };
  };
  assert.equal(savedSettings.apiKey.configured, true);
  assert.equal(savedSettings.apiKey.source, "admin");
  assert.equal(savedSettings.apiKey.maskedKey, "AIza••••••9876");

  // Confirm raw key is never returned in overview
  const overviewRes = await fetch(`${baseUrl}/api/admin/overview`, {
    headers: { Cookie: adminCookie },
  });
  assert.equal(overviewRes.status, 200);
  const overviewText = await overviewRes.text();
  assert.equal(overviewText.includes("AIzaSyTestAdminKeyValue9876"), false);

  // 3. Admin creates an internal student account
  const createUserRes = await fetch(`${baseUrl}/api/admin/users`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: adminCookie,
    },
    body: JSON.stringify({
      displayName: "Sokha",
      email: "student01",
      password: "StudentPass123",
      role: "user",
    }),
  });
  assert.equal(createUserRes.status, 201);
  const { user: student } = (await createUserRes.json()) as {
    user: { id: string; email: string; role: string };
  };
  assert.equal(student.email, "student01");
  assert.equal(student.role, "user");

  // 4. Student logs in, can access rooms, but gets 403 on admin endpoints
  const studentLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "student01", password: "StudentPass123" }),
  });
  assert.equal(studentLoginRes.status, 200);
  const studentCookie = extractSessionCookie(studentLoginRes);
  assert.ok(studentCookie.startsWith("mmq_session="));

  const studentAdminRes = await fetch(`${baseUrl}/api/admin/overview`, {
    headers: { Cookie: studentCookie },
  });
  assert.equal(studentAdminRes.status, 403);

  const studentUsageRes = await fetch(`${baseUrl}/api/admin/usage?range=30d`, {
    headers: { Cookie: studentCookie },
  });
  assert.equal(studentUsageRes.status, 403);

  const adminUsageRes = await fetch(`${baseUrl}/api/admin/usage?range=7d`, {
    headers: { Cookie: adminCookie },
  });
  assert.equal(adminUsageRes.status, 200);
  const adminUsage = (await adminUsageRes.json()) as {
    range: string;
    totals: { requests: number; estimatedCostUsd: number };
    byUser: unknown[];
    byModel: unknown[];
  };
  assert.equal(adminUsage.range, "7d");
  assert.equal(adminUsage.totals.requests, 0);
  assert.ok(Array.isArray(adminUsage.byUser));
  assert.ok(Array.isArray(adminUsage.byModel));

  const clearUsageRes = await fetch(`${baseUrl}/api/admin/usage`, {
    method: "DELETE",
    headers: { Cookie: adminCookie },
  });
  assert.equal(clearUsageRes.status, 200);

  const studentRoomRes = await fetch(`${baseUrl}/api/rooms`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: studentCookie,
    },
    body: JSON.stringify({ mode: "dialogue", pairId: "km-en" }),
  });
  assert.equal(studentRoomRes.status, 201);
  const { roomCode: studentRoomCode } = (await studentRoomRes.json()) as {
    roomCode: string;
  };

  // Cross-origin state-changing API POST is rejected with 403 (CSRF protection)
  const csrfRes = await fetch(`${baseUrl}/api/admin/settings`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Cookie: adminCookie,
      Origin: "https://evil.example",
    },
    body: JSON.stringify({ translationEnabled: false }),
  });
  assert.equal(csrfRes.status, 403);

  // Authenticated student connects to Group Room WebSocket
  const studentWs = new WebSocket(
    `${wsBaseUrl}/api/room-ws?room=${studentRoomCode}&name=Sokha&role=speaker&host=1&lang=km`,
    { headers: { Cookie: studentCookie } }
  );
  await new Promise<void>((resolve, reject) => {
    studentWs.once("open", () => resolve());
    studentWs.once("error", reject);
  });
  const wsClosedOnPause = new Promise<number>((resolve) => {
    studentWs.once("close", (code) => resolve(code));
  });

  // 5. Admin pauses translation -> closes active student WS AND blocks new student HTTP requests with 503
  const pauseRes = await fetch(`${baseUrl}/api/admin/settings`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Cookie: adminCookie,
    },
    body: JSON.stringify({ translationEnabled: false }),
  });
  assert.equal(pauseRes.status, 200);
  const closedCode = await wsClosedOnPause;
  assert.equal(closedCode, 1008);

  const studentWhilePaused = await fetch(`${baseUrl}/api/rooms`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: studentCookie,
    },
    body: JSON.stringify({ mode: "dialogue" }),
  });
  assert.equal(studentWhilePaused.status, 503);

  const adminWhilePaused = await fetch(`${baseUrl}/api/rooms`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: adminCookie,
    },
    body: JSON.stringify({ mode: "dialogue" }),
  });
  assert.equal(adminWhilePaused.status, 201);

  // Resume translation
  await fetch(`${baseUrl}/api/admin/settings`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Cookie: adminCookie,
    },
    body: JSON.stringify({ translationEnabled: true }),
  });

  // 6. Admin disables student -> student's existing session is immediately invalidated
  const disableRes = await fetch(`${baseUrl}/api/admin/users/${student.id}`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Cookie: adminCookie,
    },
    body: JSON.stringify({ active: false }),
  });
  assert.equal(disableRes.status, 200);

  const studentAfterDisable = await fetch(`${baseUrl}/api/rooms`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: studentCookie,
    },
    body: JSON.stringify({ mode: "dialogue" }),
  });
  assert.equal(studentAfterDisable.status, 401);

  // 7. Admin clears API key override
  const clearKeyRes = await fetch(`${baseUrl}/api/admin/settings`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Cookie: adminCookie,
    },
    body: JSON.stringify({ clearApiKey: true }),
  });
  assert.equal(clearKeyRes.status, 200);
  const cleared = (await clearKeyRes.json()) as {
    apiKey: { configured: boolean; source: string };
  };
  assert.equal(cleared.apiKey.configured, false);
  assert.equal(cleared.apiKey.source, "none");
});
