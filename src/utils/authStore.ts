import crypto from "node:crypto";
import { Pool, type PoolConfig } from "pg";
import {
  aggregateUsageEvents,
  estimateUsageCostUsd,
  getUsageRangeCutoffIso,
  type UsageEventInput,
  type UsageEventRecord,
  type UsageFeature,
  type UsageRange,
  type UsageSummaryResponse,
} from "./usagePricing";

export type UserRole = "admin" | "user";

export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
  role: UserRole;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string | null;
}

export interface AuthUserWithPassword extends AuthUser {
  passwordHash: string;
}

export interface AuthSessionRecord {
  tokenHash: string;
  userId: string;
  expiresAt: number;
}

export interface AppSettingsRecord {
  geminiApiKeyEnc: string | null;
  translationEnabled: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface CreateUserInput {
  email: string;
  displayName: string;
  passwordHash: string;
  role: UserRole;
  active?: boolean;
}

export interface UpdateUserPatch {
  displayName?: string;
  role?: UserRole;
  active?: boolean;
  passwordHash?: string;
  lastLoginAt?: string;
}

export interface UpdateSettingsPatch {
  geminiApiKeyEnc?: string | null;
  translationEnabled?: boolean;
  updatedBy?: string | null;
}

export interface AuthStore {
  readonly kind: "postgres" | "memory";
  init(): Promise<void>;
  close(): Promise<void>;
  countAdmins(): Promise<number>;
  listUsers(): Promise<AuthUser[]>;
  getUserById(id: string): Promise<AuthUserWithPassword | null>;
  getUserByEmail(email: string): Promise<AuthUserWithPassword | null>;
  createUser(input: CreateUserInput): Promise<AuthUser>;
  updateUser(id: string, patch: UpdateUserPatch): Promise<AuthUser | null>;
  deleteUser(id: string): Promise<boolean>;
  createSession(tokenHash: string, userId: string, expiresAt: number): Promise<void>;
  getSessionWithUser(
    tokenHash: string,
    nowMs?: number
  ): Promise<{ session: AuthSessionRecord; user: AuthUser } | null>;
  deleteSession(tokenHash: string): Promise<void>;
  deleteUserSessions(userId: string): Promise<void>;
  pruneExpiredSessions(nowMs?: number): Promise<void>;
  getSettings(): Promise<AppSettingsRecord>;
  updateSettings(patch: UpdateSettingsPatch): Promise<AppSettingsRecord>;
  recordUsageEvent(event: UsageEventInput): Promise<UsageEventRecord>;
  getUsageSummary(range: UsageRange): Promise<UsageSummaryResponse>;
  clearUsageEvents(): Promise<void>;
}

export const SESSION_COOKIE_NAME = "mmq_session";
export const DEFAULT_ADMIN_EMAIL = "gladtidingsstudents2026@gmail.com";
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const SCRYPT_N = 16_384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;

export function normalizeLoginIdentifier(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.trim().toLowerCase();
}

export function isValidLoginIdentifier(value: string): boolean {
  if (value.length < 3 || value.length > 120) return false;
  if (/\s/.test(value)) return false;
  return /^[a-z0-9._@+-]+$/.test(value);
}

export function validatePassword(raw: unknown): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof raw !== "string" || raw.length < 6) {
    return { ok: false, error: "Password must be at least 6 characters." };
  }
  if (raw.length > 200) {
    return { ok: false, error: "Password is too long (maximum 200 characters)." };
  }
  return { ok: true, value: raw };
}

export function hashPassword(password: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16);
    crypto.scrypt(
      password,
      salt,
      SCRYPT_KEYLEN,
      { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P },
      (err, derivedKey) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(
          `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString("hex")}$${derivedKey.toString("hex")}`
        );
      }
    );
  });
}

export function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  return new Promise((resolve) => {
    const parts = storedHash.split("$");
    if (parts.length !== 6 || parts[0] !== "scrypt") {
      resolve(false);
      return;
    }
    const N = Number.parseInt(parts[1], 10);
    const r = Number.parseInt(parts[2], 10);
    const p = Number.parseInt(parts[3], 10);
    if (!Number.isFinite(N) || !Number.isFinite(r) || !Number.isFinite(p)) {
      resolve(false);
      return;
    }
    const salt = Buffer.from(parts[4], "hex");
    const expected = Buffer.from(parts[5], "hex");
    if (salt.length === 0 || expected.length === 0) {
      resolve(false);
      return;
    }
    crypto.scrypt(
      password,
      salt,
      expected.length,
      { N, r, p },
      (err, derivedKey) => {
        if (err || derivedKey.length !== expected.length) {
          resolve(false);
          return;
        }
        resolve(crypto.timingSafeEqual(derivedKey, expected));
      }
    );
  });
}

function deriveEncryptionKey(secret: string): Buffer {
  const derived = crypto.hkdfSync(
    "sha256",
    Buffer.from(secret, "utf8"),
    Buffer.from("mmqtranslator-v1-salt", "utf8"),
    Buffer.from("mmqtranslator-api-key-encryption", "utf8"),
    32
  );
  return Buffer.from(derived);
}

export function encryptSecret(plaintext: string, secret: string): string {
  const key = deriveEncryptionKey(secret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return `v1$${iv.toString("hex")}$${tag.toString("hex")}$${ciphertext.toString("hex")}`;
}

export function decryptSecret(payload: string, secret: string): string | null {
  try {
    const parts = payload.split("$");
    if (parts.length !== 4 || parts[0] !== "v1") return null;
    const iv = Buffer.from(parts[1], "hex");
    const tag = Buffer.from(parts[2], "hex");
    const ciphertext = Buffer.from(parts[3], "hex");
    if (iv.length !== 12 || tag.length !== 16) return null;

    const key = deriveEncryptionKey(secret);
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]);
    return plaintext.toString("utf8");
  } catch {
    return null;
  }
}

export function maskApiKey(rawKey: string | null | undefined): string | null {
  const trimmed = rawKey?.trim() ?? "";
  if (!trimmed) return null;
  if (trimmed.length <= 8) return "••••••••";
  return `${trimmed.slice(0, 4)}••••••${trimmed.slice(-4)}`;
}

export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}

export function hashSessionToken(token: string): string {
  return crypto.createHash("sha256").update(token, "utf8").digest("hex");
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!cookieHeader) return cookies;
  for (const part of cookieHeader.split(";")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const rawVal = part.slice(eqIdx + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(rawVal);
    } catch {
      cookies[key] = rawVal;
    }
  }
  return cookies;
}

export function serializeSessionCookie(
  token: string,
  options: { secure: boolean; maxAgeSeconds: number }
): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.max(0, Math.floor(options.maxAgeSeconds))}`,
  ];
  if (options.secure) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

function stripPassword(user: AuthUserWithPassword): AuthUser {
  const { passwordHash: _ignored, ...publicUser } = user;
  return publicUser;
}

export class DuplicateUserError extends Error {
  constructor(email: string) {
    super(`An account with "${email}" already exists.`);
    this.name = "DuplicateUserError";
  }
}

export class MemoryAuthStore implements AuthStore {
  readonly kind = "memory" as const;
  private readonly usersById = new Map<string, AuthUserWithPassword>();
  private readonly userIdByEmail = new Map<string, string>();
  private readonly sessions = new Map<string, AuthSessionRecord>();
  private readonly usageEvents: UsageEventRecord[] = [];
  private settings: AppSettingsRecord = {
    geminiApiKeyEnc: null,
    translationEnabled: true,
    updatedAt: null,
    updatedBy: null,
  };

  async init(): Promise<void> {
    // Nothing to initialize for in-memory store
  }

  async close(): Promise<void> {
    this.sessions.clear();
  }

  async countAdmins(): Promise<number> {
    let count = 0;
    for (const u of this.usersById.values()) {
      if (u.role === "admin" && u.active) count += 1;
    }
    return count;
  }

  async listUsers(): Promise<AuthUser[]> {
    return Array.from(this.usersById.values())
      .map(stripPassword)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async getUserById(id: string): Promise<AuthUserWithPassword | null> {
    const user = this.usersById.get(id);
    return user ? { ...user } : null;
  }

  async getUserByEmail(email: string): Promise<AuthUserWithPassword | null> {
    const normalized = normalizeLoginIdentifier(email);
    const id = this.userIdByEmail.get(normalized);
    if (!id) return null;
    return this.getUserById(id);
  }

  async createUser(input: CreateUserInput): Promise<AuthUser> {
    const normalized = normalizeLoginIdentifier(input.email);
    if (this.userIdByEmail.has(normalized)) {
      throw new DuplicateUserError(normalized);
    }
    const now = new Date().toISOString();
    const user: AuthUserWithPassword = {
      id: `usr_${crypto.randomBytes(8).toString("hex")}`,
      email: normalized,
      displayName: input.displayName.trim() || normalized,
      passwordHash: input.passwordHash,
      role: input.role,
      active: input.active ?? true,
      createdAt: now,
      updatedAt: now,
      lastLoginAt: null,
    };
    this.usersById.set(user.id, user);
    this.userIdByEmail.set(normalized, user.id);
    return stripPassword({ ...user });
  }

  async updateUser(id: string, patch: UpdateUserPatch): Promise<AuthUser | null> {
    const existing = this.usersById.get(id);
    if (!existing) return null;
    const updated: AuthUserWithPassword = {
      ...existing,
      displayName:
        patch.displayName !== undefined
          ? patch.displayName.trim() || existing.displayName
          : existing.displayName,
      role: patch.role ?? existing.role,
      active: patch.active ?? existing.active,
      passwordHash: patch.passwordHash ?? existing.passwordHash,
      lastLoginAt: patch.lastLoginAt ?? existing.lastLoginAt,
      updatedAt: new Date().toISOString(),
    };
    this.usersById.set(id, updated);
    return stripPassword({ ...updated });
  }

  async deleteUser(id: string): Promise<boolean> {
    const existing = this.usersById.get(id);
    if (!existing) return false;
    this.usersById.delete(id);
    this.userIdByEmail.delete(existing.email);
    await this.deleteUserSessions(id);
    return true;
  }

  async createSession(
    tokenHash: string,
    userId: string,
    expiresAt: number
  ): Promise<void> {
    this.sessions.set(tokenHash, { tokenHash, userId, expiresAt });
  }

  async getSessionWithUser(
    tokenHash: string,
    nowMs = Date.now()
  ): Promise<{ session: AuthSessionRecord; user: AuthUser } | null> {
    const session = this.sessions.get(tokenHash);
    if (!session) return null;
    if (session.expiresAt <= nowMs) {
      this.sessions.delete(tokenHash);
      return null;
    }
    const user = this.usersById.get(session.userId);
    if (!user || !user.active) {
      this.sessions.delete(tokenHash);
      return null;
    }
    return { session: { ...session }, user: stripPassword({ ...user }) };
  }

  async deleteSession(tokenHash: string): Promise<void> {
    this.sessions.delete(tokenHash);
  }

  async deleteUserSessions(userId: string): Promise<void> {
    for (const [hash, session] of this.sessions.entries()) {
      if (session.userId === userId) {
        this.sessions.delete(hash);
      }
    }
  }

  async pruneExpiredSessions(nowMs = Date.now()): Promise<void> {
    for (const [hash, session] of this.sessions.entries()) {
      if (session.expiresAt <= nowMs) {
        this.sessions.delete(hash);
      }
    }
  }

  async getSettings(): Promise<AppSettingsRecord> {
    return { ...this.settings };
  }

  async updateSettings(patch: UpdateSettingsPatch): Promise<AppSettingsRecord> {
    this.settings = {
      geminiApiKeyEnc:
        patch.geminiApiKeyEnc !== undefined
          ? patch.geminiApiKeyEnc
          : this.settings.geminiApiKeyEnc,
      translationEnabled:
        patch.translationEnabled !== undefined
          ? patch.translationEnabled
          : this.settings.translationEnabled,
      updatedAt: new Date().toISOString(),
      updatedBy:
        patch.updatedBy !== undefined ? patch.updatedBy : this.settings.updatedBy,
    };
    return { ...this.settings };
  }

  async recordUsageEvent(input: UsageEventInput): Promise<UsageEventRecord> {
    const record: UsageEventRecord = {
      id: `usg_${crypto.randomBytes(8).toString("hex")}`,
      userId: input.userId,
      userEmail: input.userEmail,
      userDisplayName: input.userDisplayName,
      feature: input.feature,
      model: input.model,
      inputTokens: Math.max(0, Math.round(input.inputTokens)),
      outputTokens: Math.max(0, Math.round(input.outputTokens)),
      durationSeconds: Math.max(0, Math.round(input.durationSeconds)),
      estimatedCostUsd:
        input.estimatedCostUsd ??
        estimateUsageCostUsd({
          model: input.model,
          inputTokens: input.inputTokens,
          outputTokens: input.outputTokens,
          durationSeconds: input.durationSeconds,
        }),
      createdAt: input.createdAt ?? new Date().toISOString(),
    };
    this.usageEvents.push(record);
    if (this.usageEvents.length > 5_000) {
      this.usageEvents.splice(0, this.usageEvents.length - 5_000);
    }
    return { ...record };
  }

  async getUsageSummary(range: UsageRange): Promise<UsageSummaryResponse> {
    return aggregateUsageEvents(this.usageEvents, range);
  }

  async clearUsageEvents(): Promise<void> {
    this.usageEvents.length = 0;
  }
}

function shouldUseSsl(connectionString: string): boolean {
  try {
    const parsed = new URL(connectionString);
    const sslMode = parsed.searchParams.get("sslmode")?.toLowerCase();
    if (sslMode === "disable") return false;
    if (sslMode === "require" || sslMode === "verify-ca" || sslMode === "verify-full") {
      return true;
    }
    const host = parsed.hostname.toLowerCase();
    if (host === "localhost" || host === "127.0.0.1" || host === "::1") {
      return false;
    }
    return true;
  } catch {
    return true;
  }
}

interface UserRow {
  id: string;
  email: string;
  display_name: string;
  password_hash: string;
  role: string;
  active: boolean;
  created_at: Date | string;
  updated_at: Date | string;
  last_login_at: Date | string | null;
}

function toIsoString(val: Date | string | null | undefined): string | null {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString();
  return new Date(val).toISOString();
}

function mapUserRow(row: UserRow): AuthUserWithPassword {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    passwordHash: row.password_hash,
    role: row.role === "admin" ? "admin" : "user",
    active: Boolean(row.active),
    createdAt: toIsoString(row.created_at) ?? new Date().toISOString(),
    updatedAt: toIsoString(row.updated_at) ?? new Date().toISOString(),
    lastLoginAt: toIsoString(row.last_login_at),
  };
}

export class PostgresAuthStore implements AuthStore {
  readonly kind = "postgres" as const;
  private readonly pool: Pool;

  constructor(connectionString: string) {
    const config: PoolConfig = {
      connectionString,
      max: 5,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 15_000,
    };
    if (shouldUseSsl(connectionString)) {
      config.ssl = { rejectUnauthorized: false };
    }
    this.pool = new Pool(config);
    this.pool.on("error", (err) => {
      console.error(
        `[auth:pg] Idle database client error: ${err instanceof Error ? err.message : String(err)}`
      );
    });
  }

  async init(): Promise<void> {
    const runMigrations = async () => {
      await this.pool.query(`
        CREATE TABLE IF NOT EXISTS mmq_users (
          id TEXT PRIMARY KEY,
          email TEXT NOT NULL UNIQUE,
          display_name TEXT NOT NULL,
          password_hash TEXT NOT NULL,
          role TEXT NOT NULL CHECK (role IN ('admin', 'user')),
          active BOOLEAN NOT NULL DEFAULT TRUE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          last_login_at TIMESTAMPTZ
        );
      `);

      await this.pool.query(`
        CREATE TABLE IF NOT EXISTS mmq_sessions (
          token_hash TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES mmq_users(id) ON DELETE CASCADE,
          expires_at TIMESTAMPTZ NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);

      await this.pool.query(`
        CREATE INDEX IF NOT EXISTS idx_mmq_sessions_user_id ON mmq_sessions(user_id);
      `);

      await this.pool.query(`
        CREATE INDEX IF NOT EXISTS idx_mmq_sessions_expires_at ON mmq_sessions(expires_at);
      `);

      await this.pool.query(`
        CREATE TABLE IF NOT EXISTS mmq_settings (
          id SMALLINT PRIMARY KEY CHECK (id = 1),
          gemini_api_key_enc TEXT,
          translation_enabled BOOLEAN NOT NULL DEFAULT TRUE,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_by TEXT
        );
      `);

      await this.pool.query(`
        INSERT INTO mmq_settings (id, translation_enabled)
        VALUES (1, TRUE)
        ON CONFLICT (id) DO NOTHING;
      `);

      await this.pool.query(`
        CREATE TABLE IF NOT EXISTS mmq_usage_events (
          id TEXT PRIMARY KEY,
          user_id TEXT REFERENCES mmq_users(id) ON DELETE SET NULL,
          user_email TEXT NOT NULL,
          user_display_name TEXT NOT NULL,
          feature TEXT NOT NULL,
          model TEXT NOT NULL,
          input_tokens INTEGER NOT NULL DEFAULT 0,
          output_tokens INTEGER NOT NULL DEFAULT 0,
          duration_seconds INTEGER NOT NULL DEFAULT 0,
          estimated_cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);

      await this.pool.query(`
        CREATE INDEX IF NOT EXISTS idx_mmq_usage_events_created_at ON mmq_usage_events(created_at DESC);
      `);

      await this.pool.query(`
        CREATE INDEX IF NOT EXISTS idx_mmq_usage_events_user_id ON mmq_usage_events(user_id);
      `);
    };

    try {
      await runMigrations();
    } catch (firstErr) {
      // Serverless Postgres (Neon / Supabase) may take a couple seconds to wake from cold idle
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      try {
        await runMigrations();
      } catch {
        throw firstErr;
      }
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async countAdmins(): Promise<number> {
    const res = await this.pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM mmq_users WHERE role = 'admin' AND active = TRUE`
    );
    return Number.parseInt(res.rows[0]?.count ?? "0", 10);
  }

  async listUsers(): Promise<AuthUser[]> {
    const res = await this.pool.query<UserRow>(
      `SELECT id, email, display_name, password_hash, role, active, created_at, updated_at, last_login_at
       FROM mmq_users
       ORDER BY created_at ASC`
    );
    return res.rows.map((r) => stripPassword(mapUserRow(r)));
  }

  async getUserById(id: string): Promise<AuthUserWithPassword | null> {
    const res = await this.pool.query<UserRow>(
      `SELECT id, email, display_name, password_hash, role, active, created_at, updated_at, last_login_at
       FROM mmq_users
       WHERE id = $1`,
      [id]
    );
    return res.rows[0] ? mapUserRow(res.rows[0]) : null;
  }

  async getUserByEmail(email: string): Promise<AuthUserWithPassword | null> {
    const normalized = normalizeLoginIdentifier(email);
    const res = await this.pool.query<UserRow>(
      `SELECT id, email, display_name, password_hash, role, active, created_at, updated_at, last_login_at
       FROM mmq_users
       WHERE email = $1`,
      [normalized]
    );
    return res.rows[0] ? mapUserRow(res.rows[0]) : null;
  }

  async createUser(input: CreateUserInput): Promise<AuthUser> {
    const id = `usr_${crypto.randomBytes(8).toString("hex")}`;
    const normalized = normalizeLoginIdentifier(input.email);
    const displayName = input.displayName.trim() || normalized;
    const active = input.active ?? true;
    try {
      const res = await this.pool.query<UserRow>(
        `INSERT INTO mmq_users (id, email, display_name, password_hash, role, active)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, email, display_name, password_hash, role, active, created_at, updated_at, last_login_at`,
        [id, normalized, displayName, input.passwordHash, input.role, active]
      );
      return stripPassword(mapUserRow(res.rows[0]));
    } catch (err) {
      if (
        err &&
        typeof err === "object" &&
        (err as { code?: string }).code === "23505"
      ) {
        throw new DuplicateUserError(normalized);
      }
      throw err;
    }
  }

  async updateUser(id: string, patch: UpdateUserPatch): Promise<AuthUser | null> {
    const sets: string[] = [];
    const values: unknown[] = [];
    let idx = 1;

    if (patch.displayName !== undefined) {
      sets.push(`display_name = $${idx++}`);
      values.push(patch.displayName.trim());
    }
    if (patch.role !== undefined) {
      sets.push(`role = $${idx++}`);
      values.push(patch.role);
    }
    if (patch.active !== undefined) {
      sets.push(`active = $${idx++}`);
      values.push(patch.active);
    }
    if (patch.passwordHash !== undefined) {
      sets.push(`password_hash = $${idx++}`);
      values.push(patch.passwordHash);
    }
    if (patch.lastLoginAt !== undefined) {
      sets.push(`last_login_at = $${idx++}`);
      values.push(patch.lastLoginAt);
    }

    sets.push(`updated_at = NOW()`);
    values.push(id);

    const res = await this.pool.query<UserRow>(
      `UPDATE mmq_users
       SET ${sets.join(", ")}
       WHERE id = $${idx}
       RETURNING id, email, display_name, password_hash, role, active, created_at, updated_at, last_login_at`,
      values
    );
    return res.rows[0] ? stripPassword(mapUserRow(res.rows[0])) : null;
  }

  async deleteUser(id: string): Promise<boolean> {
    const res = await this.pool.query(`DELETE FROM mmq_users WHERE id = $1`, [id]);
    return (res.rowCount ?? 0) > 0;
  }

  async createSession(
    tokenHash: string,
    userId: string,
    expiresAt: number
  ): Promise<void> {
    await this.pool.query(
      `INSERT INTO mmq_sessions (token_hash, user_id, expires_at)
       VALUES ($1, $2, $3)
       ON CONFLICT (token_hash) DO UPDATE SET user_id = EXCLUDED.user_id, expires_at = EXCLUDED.expires_at`,
      [tokenHash, userId, new Date(expiresAt).toISOString()]
    );
  }

  async getSessionWithUser(
    tokenHash: string,
    nowMs = Date.now()
  ): Promise<{ session: AuthSessionRecord; user: AuthUser } | null> {
    const res = await this.pool.query<
      UserRow & { token_hash: string; expires_at: Date | string }
    >(
      `SELECT s.token_hash, s.expires_at,
              u.id, u.email, u.display_name, u.password_hash, u.role, u.active, u.created_at, u.updated_at, u.last_login_at
       FROM mmq_sessions s
       JOIN mmq_users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.expires_at > $2 AND u.active = TRUE`,
      [tokenHash, new Date(nowMs).toISOString()]
    );
    const row = res.rows[0];
    if (!row) return null;
    const expiresAt = new Date(row.expires_at).getTime();
    return {
      session: {
        tokenHash: row.token_hash,
        userId: row.id,
        expiresAt,
      },
      user: stripPassword(mapUserRow(row)),
    };
  }

  async deleteSession(tokenHash: string): Promise<void> {
    await this.pool.query(`DELETE FROM mmq_sessions WHERE token_hash = $1`, [
      tokenHash,
    ]);
  }

  async deleteUserSessions(userId: string): Promise<void> {
    await this.pool.query(`DELETE FROM mmq_sessions WHERE user_id = $1`, [userId]);
  }

  async pruneExpiredSessions(nowMs = Date.now()): Promise<void> {
    await this.pool.query(`DELETE FROM mmq_sessions WHERE expires_at <= $1`, [
      new Date(nowMs).toISOString(),
    ]);
  }

  async getSettings(): Promise<AppSettingsRecord> {
    const res = await this.pool.query<{
      gemini_api_key_enc: string | null;
      translation_enabled: boolean;
      updated_at: Date | string | null;
      updated_by: string | null;
    }>(
      `SELECT gemini_api_key_enc, translation_enabled, updated_at, updated_by
       FROM mmq_settings
       WHERE id = 1`
    );
    const row = res.rows[0];
    if (!row) {
      return {
        geminiApiKeyEnc: null,
        translationEnabled: true,
        updatedAt: null,
        updatedBy: null,
      };
    }
    return {
      geminiApiKeyEnc: row.gemini_api_key_enc,
      translationEnabled: Boolean(row.translation_enabled),
      updatedAt: toIsoString(row.updated_at),
      updatedBy: row.updated_by,
    };
  }

  async updateSettings(patch: UpdateSettingsPatch): Promise<AppSettingsRecord> {
    const sets: string[] = [];
    const values: unknown[] = [];
    let idx = 1;

    if (patch.geminiApiKeyEnc !== undefined) {
      sets.push(`gemini_api_key_enc = $${idx++}`);
      values.push(patch.geminiApiKeyEnc);
    }
    if (patch.translationEnabled !== undefined) {
      sets.push(`translation_enabled = $${idx++}`);
      values.push(patch.translationEnabled);
    }
    if (patch.updatedBy !== undefined) {
      sets.push(`updated_by = $${idx++}`);
      values.push(patch.updatedBy);
    }
    sets.push(`updated_at = NOW()`);

    const res = await this.pool.query<{
      gemini_api_key_enc: string | null;
      translation_enabled: boolean;
      updated_at: Date | string | null;
      updated_by: string | null;
    }>(
      `UPDATE mmq_settings
       SET ${sets.join(", ")}
       WHERE id = 1
       RETURNING gemini_api_key_enc, translation_enabled, updated_at, updated_by`,
      values
    );
    const row = res.rows[0];
    return {
      geminiApiKeyEnc: row?.gemini_api_key_enc ?? null,
      translationEnabled: row ? Boolean(row.translation_enabled) : true,
      updatedAt: toIsoString(row?.updated_at),
      updatedBy: row?.updated_by ?? null,
    };
  }

  async recordUsageEvent(input: UsageEventInput): Promise<UsageEventRecord> {
    const id = `usg_${crypto.randomBytes(8).toString("hex")}`;
    const inputTokens = Math.max(0, Math.round(input.inputTokens));
    const outputTokens = Math.max(0, Math.round(input.outputTokens));
    const durationSeconds = Math.max(0, Math.round(input.durationSeconds));
    const estimatedCostUsd =
      input.estimatedCostUsd ??
      estimateUsageCostUsd({
        model: input.model,
        inputTokens,
        outputTokens,
        durationSeconds,
      });
    const createdAt = input.createdAt ?? new Date().toISOString();

    await this.pool.query(
      `INSERT INTO mmq_usage_events
         (id, user_id, user_email, user_display_name, feature, model, input_tokens, output_tokens, duration_seconds, estimated_cost_usd, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        id,
        input.userId,
        input.userEmail,
        input.userDisplayName,
        input.feature,
        input.model,
        inputTokens,
        outputTokens,
        durationSeconds,
        estimatedCostUsd,
        createdAt,
      ]
    );

    return {
      id,
      userId: input.userId,
      userEmail: input.userEmail,
      userDisplayName: input.userDisplayName,
      feature: input.feature,
      model: input.model,
      inputTokens,
      outputTokens,
      durationSeconds,
      estimatedCostUsd,
      createdAt,
    };
  }

  async getUsageSummary(range: UsageRange): Promise<UsageSummaryResponse> {
    const cutoffIso = getUsageRangeCutoffIso(range);
    const whereClause = cutoffIso ? `WHERE created_at >= $1` : "";
    const params = cutoffIso ? [cutoffIso] : [];

    const toInt = (v: unknown) => {
      const n = Number(v ?? 0);
      return Number.isFinite(n) ? Math.round(n) : 0;
    };
    const toCost = (v: unknown) => {
      const n = Number(v ?? 0);
      return Number.isFinite(n) ? Number(n.toFixed(6)) : 0;
    };

    const [totalsRes, byUserRes, byModelRes, byFeatureRes, dailyRes, recentRes] =
      await Promise.all([
        this.pool.query<{
          requests: string;
          input_tokens: string;
          output_tokens: string;
          duration_seconds: string;
          estimated_cost_usd: string;
        }>(
          `SELECT COUNT(*)::text AS requests,
                  COALESCE(SUM(input_tokens), 0)::text AS input_tokens,
                  COALESCE(SUM(output_tokens), 0)::text AS output_tokens,
                  COALESCE(SUM(duration_seconds), 0)::text AS duration_seconds,
                  COALESCE(SUM(estimated_cost_usd), 0)::text AS estimated_cost_usd
           FROM mmq_usage_events ${whereClause}`,
          params
        ),
        this.pool.query<{
          user_id: string | null;
          email: string;
          display_name: string;
          requests: string;
          input_tokens: string;
          output_tokens: string;
          duration_seconds: string;
          estimated_cost_usd: string;
          last_used_at: Date | string;
        }>(
          `SELECT user_id,
                  user_email AS email,
                  MAX(user_display_name) AS display_name,
                  COUNT(*)::text AS requests,
                  COALESCE(SUM(input_tokens), 0)::text AS input_tokens,
                  COALESCE(SUM(output_tokens), 0)::text AS output_tokens,
                  COALESCE(SUM(duration_seconds), 0)::text AS duration_seconds,
                  COALESCE(SUM(estimated_cost_usd), 0)::text AS estimated_cost_usd,
                  MAX(created_at) AS last_used_at
           FROM mmq_usage_events ${whereClause}
           GROUP BY user_id, user_email
           ORDER BY COALESCE(SUM(estimated_cost_usd), 0) DESC, COUNT(*) DESC`,
          params
        ),
        this.pool.query<{
          model: string;
          requests: string;
          input_tokens: string;
          output_tokens: string;
          duration_seconds: string;
          estimated_cost_usd: string;
        }>(
          `SELECT model,
                  COUNT(*)::text AS requests,
                  COALESCE(SUM(input_tokens), 0)::text AS input_tokens,
                  COALESCE(SUM(output_tokens), 0)::text AS output_tokens,
                  COALESCE(SUM(duration_seconds), 0)::text AS duration_seconds,
                  COALESCE(SUM(estimated_cost_usd), 0)::text AS estimated_cost_usd
           FROM mmq_usage_events ${whereClause}
           GROUP BY model
           ORDER BY COALESCE(SUM(estimated_cost_usd), 0) DESC, COUNT(*) DESC`,
          params
        ),
        this.pool.query<{
          feature: string;
          requests: string;
          input_tokens: string;
          output_tokens: string;
          duration_seconds: string;
          estimated_cost_usd: string;
        }>(
          `SELECT feature,
                  COUNT(*)::text AS requests,
                  COALESCE(SUM(input_tokens), 0)::text AS input_tokens,
                  COALESCE(SUM(output_tokens), 0)::text AS output_tokens,
                  COALESCE(SUM(duration_seconds), 0)::text AS duration_seconds,
                  COALESCE(SUM(estimated_cost_usd), 0)::text AS estimated_cost_usd
           FROM mmq_usage_events ${whereClause}
           GROUP BY feature
           ORDER BY COUNT(*) DESC`,
          params
        ),
        this.pool.query<{
          day: string;
          requests: string;
          duration_seconds: string;
          estimated_cost_usd: string;
        }>(
          `SELECT TO_CHAR(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
                  COUNT(*)::text AS requests,
                  COALESCE(SUM(duration_seconds), 0)::text AS duration_seconds,
                  COALESCE(SUM(estimated_cost_usd), 0)::text AS estimated_cost_usd
           FROM mmq_usage_events ${whereClause}
           GROUP BY day
           ORDER BY day DESC
           LIMIT 14`,
          params
        ),
        this.pool.query<{
          id: string;
          user_id: string | null;
          user_email: string;
          user_display_name: string;
          feature: string;
          model: string;
          input_tokens: number;
          output_tokens: number;
          duration_seconds: number;
          estimated_cost_usd: number;
          created_at: Date | string;
        }>(
          `SELECT id, user_id, user_email, user_display_name, feature, model,
                  input_tokens, output_tokens, duration_seconds, estimated_cost_usd, created_at
           FROM mmq_usage_events ${whereClause}
           ORDER BY created_at DESC
           LIMIT 20`,
          params
        ),
      ]);

    const tRow = totalsRes.rows[0];
    return {
      range,
      totals: {
        requests: toInt(tRow?.requests),
        inputTokens: toInt(tRow?.input_tokens),
        outputTokens: toInt(tRow?.output_tokens),
        durationSeconds: toInt(tRow?.duration_seconds),
        estimatedCostUsd: toCost(tRow?.estimated_cost_usd),
      },
      byUser: byUserRes.rows.map((r) => ({
        userId: r.user_id,
        email: r.email,
        displayName: r.display_name,
        requests: toInt(r.requests),
        inputTokens: toInt(r.input_tokens),
        outputTokens: toInt(r.output_tokens),
        durationSeconds: toInt(r.duration_seconds),
        estimatedCostUsd: toCost(r.estimated_cost_usd),
        lastUsedAt: toIsoString(r.last_used_at) ?? new Date().toISOString(),
      })),
      byModel: byModelRes.rows.map((r) => ({
        model: r.model,
        requests: toInt(r.requests),
        inputTokens: toInt(r.input_tokens),
        outputTokens: toInt(r.output_tokens),
        durationSeconds: toInt(r.duration_seconds),
        estimatedCostUsd: toCost(r.estimated_cost_usd),
      })),
      byFeature: byFeatureRes.rows.map((r) => ({
        feature: r.feature as UsageFeature,
        requests: toInt(r.requests),
        inputTokens: toInt(r.input_tokens),
        outputTokens: toInt(r.output_tokens),
        durationSeconds: toInt(r.duration_seconds),
        estimatedCostUsd: toCost(r.estimated_cost_usd),
      })),
      daily: dailyRes.rows
        .map((r) => ({
          date: r.day,
          requests: toInt(r.requests),
          durationSeconds: toInt(r.duration_seconds),
          estimatedCostUsd: toCost(r.estimated_cost_usd),
        }))
        .reverse(),
      recent: recentRes.rows.map((r) => ({
        id: r.id,
        userId: r.user_id,
        userEmail: r.user_email,
        userDisplayName: r.user_display_name,
        feature: r.feature as UsageFeature,
        model: r.model,
        inputTokens: toInt(r.input_tokens),
        outputTokens: toInt(r.output_tokens),
        durationSeconds: toInt(r.duration_seconds),
        estimatedCostUsd: toCost(r.estimated_cost_usd),
        createdAt: toIsoString(r.created_at) ?? new Date().toISOString(),
      })),
    };
  }

  async clearUsageEvents(): Promise<void> {
    await this.pool.query(`DELETE FROM mmq_usage_events`);
  }
}

export interface AuthBootstrapConfig {
  env?: Record<string, string | undefined>;
  logger?: { log: (msg: string) => void; warn: (msg: string) => void };
}

export interface InitializedAuthRuntime {
  enabled: boolean;
  store: AuthStore | null;
  encryptionSecret: string;
  adminEmail: string;
}

export async function initializeAuthRuntime(
  config: AuthBootstrapConfig = {}
): Promise<InitializedAuthRuntime> {
  const env = config.env ?? process.env;
  const logger = config.logger ?? console;

  const databaseUrl = env.DATABASE_URL?.trim() ?? "";
  const adminPassword = env.ADMIN_PASSWORD?.trim() ?? "";
  const adminEmail =
    normalizeLoginIdentifier(env.ADMIN_EMAIL) || DEFAULT_ADMIN_EMAIL;
  const authMode = env.AUTH_MODE?.trim().toLowerCase() ?? "";

  const enabled =
    authMode !== "disabled" &&
    (databaseUrl.length > 0 || adminPassword.length > 0);

  if (!enabled) {
    logger.log(
      "[auth] Disabled (neither DATABASE_URL nor ADMIN_PASSWORD is set; running in open preview mode)."
    );
    return {
      enabled: false,
      store: null,
      encryptionSecret: "",
      adminEmail,
    };
  }

  const encryptionSecret =
    env.APP_SECRET?.trim() ||
    adminPassword ||
    crypto.randomBytes(32).toString("hex");

  if (!env.APP_SECRET?.trim()) {
    logger.warn(
      "[auth] APP_SECRET is not set; deriving API key encryption key from ADMIN_PASSWORD. Set APP_SECRET for stable encryption."
    );
  }

  const store: AuthStore =
    databaseUrl.length > 0
      ? new PostgresAuthStore(databaseUrl)
      : new MemoryAuthStore();

  await store.init();

  const existingAdmin = await store.getUserByEmail(adminEmail);
  const forceReset = env.ADMIN_RESET_PASSWORD?.trim().toLowerCase() === "true";

  if (!existingAdmin) {
    if (adminPassword.length >= 6) {
      const passwordHash = await hashPassword(adminPassword);
      await store.createUser({
        email: adminEmail,
        displayName: "Admin",
        passwordHash,
        role: "admin",
        active: true,
      });
      logger.log(`[auth] Seeded admin account: ${adminEmail}`);
    } else {
      logger.warn(
        `[auth] No admin account exists for ${adminEmail} and ADMIN_PASSWORD is missing or < 6 chars.`
      );
    }
  } else if (forceReset && adminPassword.length >= 6) {
    const passwordHash = await hashPassword(adminPassword);
    await store.updateUser(existingAdmin.id, {
      passwordHash,
      role: "admin",
      active: true,
    });
    await store.deleteUserSessions(existingAdmin.id);
    logger.log(`[auth] Reset password for admin account: ${adminEmail}`);
  }

  logger.log(
    `[auth] Enabled using ${store.kind} store (admin: ${adminEmail}).`
  );

  return {
    enabled: true,
    store,
    encryptionSecret,
    adminEmail,
  };
}
