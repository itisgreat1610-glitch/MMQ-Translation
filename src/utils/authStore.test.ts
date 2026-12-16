import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_ADMIN_EMAIL,
  DuplicateUserError,
  MemoryAuthStore,
  decryptSecret,
  encryptSecret,
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  initializeAuthRuntime,
  isValidLoginIdentifier,
  maskApiKey,
  parseCookies,
  serializeSessionCookie,
  verifyPassword,
} from "./authStore";

test("password hashing and verification use scrypt with unique salts", async () => {
  const hashA = await hashPassword("secret-pass-123");
  const hashB = await hashPassword("secret-pass-123");

  assert.notEqual(hashA, hashB);
  assert.ok(hashA.startsWith("scrypt$"));
  assert.equal(await verifyPassword("secret-pass-123", hashA), true);
  assert.equal(await verifyPassword("wrong-pass", hashA), false);
  assert.equal(await verifyPassword("secret-pass-123", "malformed"), false);
});

test("AES-256-GCM secret encryption round-trips and rejects wrong secret or tampering", () => {
  const secret = "super-master-secret";
  const encrypted = encryptSecret("AIzaSyDummyKeyForTesting12345", secret);

  assert.ok(encrypted.startsWith("v1$"));
  assert.equal(encrypted.includes("AIzaSyDummyKeyForTesting12345"), false);
  assert.equal(decryptSecret(encrypted, secret), "AIzaSyDummyKeyForTesting12345");
  assert.equal(decryptSecret(encrypted, "wrong-secret"), null);
  assert.equal(decryptSecret(encrypted.slice(0, -2) + "ff", secret), null);
});

test("maskApiKey hides middle characters safely", () => {
  assert.equal(maskApiKey(""), null);
  assert.equal(maskApiKey(null), null);
  assert.equal(maskApiKey("short"), "••••••••");
  assert.equal(maskApiKey("AIzaSy1234567890abcd"), "AIza••••••abcd");
});

test("cookie parsing, session cookie serialization, and login identifier validation", () => {
  const cookieStr = serializeSessionCookie("tok_abc+123", {
    secure: true,
    maxAgeSeconds: 3600,
  });
  assert.match(cookieStr, /mmq_session=tok_abc%2B123/);
  assert.match(cookieStr, /HttpOnly/);
  assert.match(cookieStr, /SameSite=Lax/);
  assert.match(cookieStr, /Secure/);

  const parsed = parseCookies("foo=1; mmq_session=tok_abc%2B123; bar=2");
  assert.equal(parsed.mmq_session, "tok_abc+123");

  assert.equal(isValidLoginIdentifier("gladtidingsstudents2026@gmail.com"), true);
  assert.equal(isValidLoginIdentifier("student_01"), true);
  assert.equal(isValidLoginIdentifier("ab"), false);
  assert.equal(isValidLoginIdentifier("bad space"), false);
});

test("MemoryAuthStore supports CRUD, duplicate detection, sessions, and settings", async () => {
  const store = new MemoryAuthStore();
  await store.init();

  const passHash = await hashPassword("initial-pass");
  const user = await store.createUser({
    email: "Student01",
    displayName: "Student One",
    passwordHash: passHash,
    role: "user",
  });
  assert.equal(user.email, "student01");
  assert.equal(user.active, true);

  await assert.rejects(
    () =>
      store.createUser({
        email: "student01",
        displayName: "Dup",
        passwordHash: passHash,
        role: "user",
      }),
    DuplicateUserError
  );

  const rawToken = generateSessionToken();
  const tokenHash = hashSessionToken(rawToken);
  await store.createSession(tokenHash, user.id, Date.now() + 60_000);

  const activeSession = await store.getSessionWithUser(tokenHash);
  assert.equal(activeSession?.user.email, "student01");

  // Disabling user immediately invalidates session lookup
  await store.updateUser(user.id, { active: false });
  assert.equal(await store.getSessionWithUser(tokenHash), null);

  // Settings update
  const updatedSettings = await store.updateSettings({
    geminiApiKeyEnc: "v1$enc",
    translationEnabled: false,
    updatedBy: DEFAULT_ADMIN_EMAIL,
  });
  assert.equal(updatedSettings.geminiApiKeyEnc, "v1$enc");
  assert.equal(updatedSettings.translationEnabled, false);
  assert.equal(updatedSettings.updatedBy, DEFAULT_ADMIN_EMAIL);

  await store.close();
});

test("initializeAuthRuntime stays disabled when env vars are unset and seeds admin when ADMIN_PASSWORD is set", async () => {
  const silentLogger = { log: () => {}, warn: () => {} };

  const disabled = await initializeAuthRuntime({ env: {}, logger: silentLogger });
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.store, null);

  const enabled = await initializeAuthRuntime({
    env: {
      ADMIN_PASSWORD: "admin-password-123",
      APP_SECRET: "test-app-secret",
    },
    logger: silentLogger,
  });
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.adminEmail, DEFAULT_ADMIN_EMAIL);
  assert.equal(enabled.store?.kind, "memory");

  const admin = await enabled.store?.getUserByEmail(DEFAULT_ADMIN_EMAIL);
  assert.ok(admin);
  assert.equal(admin.role, "admin");
  assert.equal(await verifyPassword("admin-password-123", admin.passwordHash), true);
  await enabled.store?.close();
});
