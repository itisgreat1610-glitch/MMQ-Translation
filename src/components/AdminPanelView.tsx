import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  Check,
  Copy,
  Database,
  Eye,
  EyeOff,
  KeyRound,
  LogOut,
  PauseCircle,
  PlayCircle,
  RefreshCw,
  Shield,
  Sparkles,
  Trash2,
  UserCheck,
  UserPlus,
  UserX,
} from "lucide-react";
import type { AuthUserProfile } from "./LoginView";

interface ApiKeyStatus {
  configured: boolean;
  source: "admin" | "env" | "none";
  maskedKey: string | null;
  hasAdminOverride: boolean;
  hasEnvFallback: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
}

interface AdminOverviewData {
  storageMode: "postgres" | "memory";
  apiKey: ApiKeyStatus;
  translationEnabled: boolean;
  activeRooms: number;
  users: AuthUserProfile[];
}

interface AdminPanelViewProps {
  currentUser: AuthUserProfile;
  onSettingsChanged: (next: {
    apiKeyConfigured: boolean;
    translationEnabled: boolean;
  }) => void;
}

function generateReadablePassword(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += chars[bytes[i] % chars.length];
  }
  return out;
}

function formatDateTime(iso: string | null): string {
  if (!iso) return "Never";
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

export function AdminPanelView({
  currentUser,
  onSettingsChanged,
}: AdminPanelViewProps) {
  const [overview, setOverview] = useState<AdminOverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // API Key state
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [showApiKey, setShowApiKey] = useState(false);
  const [savingKey, setSavingKey] = useState(false);
  const [testingKey, setTestingKey] = useState(false);
  const [keyMessage, setKeyMessage] = useState<{
    type: "ok" | "error";
    text: string;
  } | null>(null);

  // Master toggle state
  const [togglingPause, setTogglingPause] = useState(false);

  // Create User form state
  const [newName, setNewName] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newRole, setNewRole] = useState<"user" | "admin">("user");
  const [creatingUser, setCreatingUser] = useState(false);
  const [userFormMessage, setUserFormMessage] = useState<{
    type: "ok" | "error";
    text: string;
    copyText?: string;
  } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Per-user actions
  const [busyUserId, setBusyUserId] = useState<string | null>(null);
  const [resettingUserId, setResettingUserId] = useState<string | null>(null);
  const [resetPasswordValue, setResetPasswordValue] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Admin own password change
  const [currentPassword, setCurrentPassword] = useState("");
  const [nextAdminPassword, setNextAdminPassword] = useState("");
  const [changingOwnPass, setChangingOwnPass] = useState(false);
  const [ownPassMessage, setOwnPassMessage] = useState<{
    type: "ok" | "error";
    text: string;
  } | null>(null);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch("/api/admin/overview");
      const data = (await res.json().catch(() => ({}))) as AdminOverviewData & {
        error?: string;
      };
      if (!res.ok) {
        setLoadError(data.error ?? "Failed to load admin overview.");
        return;
      }
      setOverview(data);
      onSettingsChanged({
        apiKeyConfigured: data.apiKey.configured,
        translationEnabled: data.translationEnabled,
      });
    } catch {
      setLoadError("Could not connect to server.");
    } finally {
      setLoading(false);
    }
  }, [onSettingsChanged]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const copyToClipboard = async (text: string, id: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => {
        setCopiedId((prev) => (prev === id ? null : prev));
      }, 2000);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleSaveApiKey = async (e: FormEvent) => {
    e.preventDefault();
    if (!apiKeyInput.trim() || savingKey) return;
    setSavingKey(true);
    setKeyMessage(null);
    try {
      const res = await fetch("/api/admin/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apiKey: apiKeyInput.trim() }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        apiKey?: ApiKeyStatus;
        translationEnabled?: boolean;
        error?: string;
      };
      if (!res.ok || !data.apiKey) {
        setKeyMessage({
          type: "error",
          text: data.error ?? "Could not save Gemini API key.",
        });
        return;
      }
      setApiKeyInput("");
      setOverview((prev) =>
        prev
          ? {
              ...prev,
              apiKey: data.apiKey!,
              translationEnabled:
                data.translationEnabled ?? prev.translationEnabled,
            }
          : prev
      );
      onSettingsChanged({
        apiKeyConfigured: data.apiKey.configured,
        translationEnabled:
          data.translationEnabled ?? overview?.translationEnabled ?? true,
      });
      setKeyMessage({
        type: "ok",
        text: "Gemini API key saved securely and activated immediately.",
      });
    } catch {
      setKeyMessage({ type: "error", text: "Network error while saving key." });
    } finally {
      setSavingKey(false);
    }
  };

  const handleClearApiKey = async () => {
    if (savingKey) return;
    setSavingKey(true);
    setKeyMessage(null);
    try {
      const res = await fetch("/api/admin/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clearApiKey: true }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        apiKey?: ApiKeyStatus;
        translationEnabled?: boolean;
        error?: string;
      };
      if (!res.ok || !data.apiKey) {
        setKeyMessage({
          type: "error",
          text: data.error ?? "Could not clear admin API key.",
        });
        return;
      }
      setOverview((prev) =>
        prev ? { ...prev, apiKey: data.apiKey! } : prev
      );
      onSettingsChanged({
        apiKeyConfigured: data.apiKey.configured,
        translationEnabled:
          data.translationEnabled ?? overview?.translationEnabled ?? true,
      });
      setKeyMessage({
        type: "ok",
        text: data.apiKey.hasEnvFallback
          ? "Admin override cleared. Reverted to host GEMINI_API_KEY."
          : "Admin API key cleared.",
      });
    } catch {
      setKeyMessage({ type: "error", text: "Network error while clearing key." });
    } finally {
      setSavingKey(false);
    }
  };

  const handleTestApiKey = async () => {
    if (testingKey) return;
    setTestingKey(true);
    setKeyMessage(null);
    try {
      const res = await fetch("/api/admin/test-key", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}
        ),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setKeyMessage({
          type: "error",
          text: data.error ?? "API key test failed.",
        });
        return;
      }
      setKeyMessage({
        type: "ok",
        text: data.message ?? "Gemini API key is valid and working.",
      });
    } catch {
      setKeyMessage({ type: "error", text: "Network error while testing key." });
    } finally {
      setTestingKey(false);
    }
  };

  const handleToggleTranslation = async () => {
    if (!overview || togglingPause) return;
    setTogglingPause(true);
    try {
      const nextEnabled = !overview.translationEnabled;
      const res = await fetch("/api/admin/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ translationEnabled: nextEnabled }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        apiKey?: ApiKeyStatus;
        translationEnabled?: boolean;
      };
      if (res.ok && typeof data.translationEnabled === "boolean") {
        setOverview((prev) =>
          prev
            ? {
                ...prev,
                translationEnabled: data.translationEnabled!,
                apiKey: data.apiKey ?? prev.apiKey,
              }
            : prev
        );
        onSettingsChanged({
          apiKeyConfigured: data.apiKey?.configured ?? overview.apiKey.configured,
          translationEnabled: data.translationEnabled,
        });
      }
    } finally {
      setTogglingPause(false);
    }
  };

  const handleCreateUser = async (e: FormEvent) => {
    e.preventDefault();
    if (creatingUser) return;
    setCreatingUser(true);
    setUserFormMessage(null);
    const createdEmail = newEmail.trim().toLowerCase();
    const createdPass = newPassword;
    try {
      const res = await fetch("/api/admin/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          displayName: newName.trim() || createdEmail,
          email: createdEmail,
          password: createdPass,
          role: newRole,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        user?: AuthUserProfile;
        error?: string;
      };
      if (!res.ok || !data.user) {
        setUserFormMessage({
          type: "error",
          text: data.error ?? "Could not create account.",
        });
        return;
      }
      setOverview((prev) =>
        prev ? { ...prev, users: [...prev.users, data.user!] } : prev
      );
      const loginShare = `MMQTranslator Login\nURL: ${window.location.origin}\nUsername: ${data.user.email}\nPassword: ${createdPass}`;
      setUserFormMessage({
        type: "ok",
        text: `Created account "${data.user.email}". Share the login details below with the user:`,
        copyText: loginShare,
      });
      setNewName("");
      setNewEmail("");
      setNewPassword("");
      setNewRole("user");
    } catch {
      setUserFormMessage({
        type: "error",
        text: "Network error while creating user.",
      });
    } finally {
      setCreatingUser(false);
    }
  };

  const handleToggleUserActive = async (user: AuthUserProfile) => {
    setBusyUserId(user.id);
    try {
      const res = await fetch(`/api/admin/users/${encodeURIComponent(user.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ active: !user.active }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        user?: AuthUserProfile;
      };
      if (res.ok && data.user) {
        setOverview((prev) =>
          prev
            ? {
                ...prev,
                users: prev.users.map((u) => (u.id === user.id ? data.user! : u)),
              }
            : prev
        );
      }
    } finally {
      setBusyUserId(null);
    }
  };

  const handleResetUserPassword = async (userId: string) => {
    if (!resetPasswordValue || resetPasswordValue.length < 6) return;
    setBusyUserId(userId);
    try {
      const res = await fetch(`/api/admin/users/${encodeURIComponent(userId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: resetPasswordValue }),
      });
      if (res.ok) {
        const target = overview?.users.find((u) => u.id === userId);
        const shareText = target
          ? `MMQTranslator Updated Login\nURL: ${window.location.origin}\nUsername: ${target.email}\nNew Password: ${resetPasswordValue}`
          : undefined;
        setUserFormMessage({
          type: "ok",
          text: `Password updated for ${target?.email ?? "user"} (all previous sessions signed out).`,
          copyText: shareText,
        });
        setResettingUserId(null);
        setResetPasswordValue("");
      }
    } finally {
      setBusyUserId(null);
    }
  };

  const handleRevokeSessions = async (userId: string) => {
    setBusyUserId(userId);
    try {
      await fetch(`/api/admin/users/${encodeURIComponent(userId)}/revoke`, {
        method: "POST",
      });
    } finally {
      setBusyUserId(null);
    }
  };

  const handleDeleteUser = async (userId: string) => {
    setBusyUserId(userId);
    try {
      const res = await fetch(`/api/admin/users/${encodeURIComponent(userId)}`, {
        method: "DELETE",
      });
      if (res.ok) {
        setOverview((prev) =>
          prev
            ? { ...prev, users: prev.users.filter((u) => u.id !== userId) }
            : prev
        );
        setConfirmDeleteId(null);
      }
    } finally {
      setBusyUserId(null);
    }
  };

  const handleChangeOwnPassword = async (e: FormEvent) => {
    e.preventDefault();
    if (changingOwnPass) return;
    setChangingOwnPass(true);
    setOwnPassMessage(null);
    try {
      const res = await fetch("/api/auth/change-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          currentPassword,
          newPassword: nextAdminPassword,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setOwnPassMessage({
          type: "error",
          text: data.error ?? "Could not change password.",
        });
        return;
      }
      setCurrentPassword("");
      setNextAdminPassword("");
      setOwnPassMessage({
        type: "ok",
        text: "Your admin password has been updated.",
      });
    } catch {
      setOwnPassMessage({
        type: "error",
        text: "Network error while updating password.",
      });
    } finally {
      setChangingOwnPass(false);
    }
  };

  if (loading && !overview) {
    return (
      <div className="surface-card rounded-[28px] p-6 sm:p-8">
        <p className="text-sm text-[#635D54]">Loading Admin Panel...</p>
      </div>
    );
  }

  if (loadError || !overview) {
    return (
      <div className="surface-card rounded-[28px] p-6 sm:p-8">
        <p className="text-sm text-red-700">{loadError ?? "Admin unavailable."}</p>
        <button
          type="button"
          onClick={() => void loadOverview()}
          className="mt-3 rounded-xl bg-[#0D5C4B] px-4 py-2 text-sm font-semibold text-white"
        >
          Retry
        </button>
      </div>
    );
  }

  const activeUserCount = overview.users.filter((u) => u.active).length;

  return (
    <div className="space-y-6 pb-8">
      {/* Header & Master Control */}
      <section className="surface-card rounded-[28px] p-5 sm:p-7">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#0D5C4B] text-white">
                <Shield className="h-4 w-4" aria-hidden="true" />
              </span>
              <h1 className="font-display text-2xl font-bold tracking-tight text-[#181613]">
                Admin Control Center
              </h1>
            </div>
            <p className="mt-1.5 text-sm text-[#635D54]">
              Signed in as <strong className="text-[#181613]">{currentUser.email}</strong>. Manage your Gemini API key, translation switch, and internal accounts here.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void loadOverview()}
              className="flex min-h-[42px] items-center gap-1.5 rounded-full border border-[#181613]/15 bg-white px-3.5 py-2 text-xs font-semibold text-[#4A463F] hover:text-[#181613]"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Refresh
            </button>

            <button
              type="button"
              disabled={togglingPause}
              onClick={() => void handleToggleTranslation()}
              className={`flex min-h-[42px] items-center gap-2 rounded-full px-4 py-2 text-xs font-semibold transition-colors ${
                overview.translationEnabled
                  ? "bg-[#0D5C4B] text-white hover:bg-[#0A4A3C]"
                  : "bg-amber-600 text-white hover:bg-amber-700"
              }`}
            >
              {overview.translationEnabled ? (
                <>
                  <PauseCircle className="h-4 w-4" aria-hidden="true" />
                  Translation Active (Click to Pause)
                </>
              ) : (
                <>
                  <PlayCircle className="h-4 w-4" aria-hidden="true" />
                  Translation Paused (Click to Resume)
                </>
              )}
            </button>
          </div>
        </div>

        {/* Status pills */}
        <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-2xl border border-[#181613]/10 bg-[#FAF8F4] px-4 py-3">
            <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-[#635D54]">
              <Database className="h-3.5 w-3.5" aria-hidden="true" />
              Storage
            </div>
            <div className="mt-1 flex items-center gap-2">
              <span
                className={`h-2 w-2 rounded-full ${
                  overview.storageMode === "postgres"
                    ? "bg-emerald-600"
                    : "bg-amber-500"
                }`}
              />
              <span className="text-sm font-semibold text-[#181613]">
                {overview.storageMode === "postgres"
                  ? "PostgreSQL (Persistent)"
                  : "In-Memory (Temporary)"}
              </span>
            </div>
            {overview.storageMode === "memory" && (
              <p className="mt-1 text-xs text-amber-800">
                Add <code className="font-mono">DATABASE_URL</code> in Render Environment so accounts & API key survive restarts.
              </p>
            )}
          </div>

          <div className="rounded-2xl border border-[#181613]/10 bg-[#FAF8F4] px-4 py-3">
            <div className="text-xs font-semibold uppercase tracking-wide text-[#635D54]">
              Internal Accounts
            </div>
            <div className="mt-1 text-lg font-bold text-[#181613]">
              {activeUserCount}{" "}
              <span className="text-xs font-medium text-[#635D54]">
                active / {overview.users.length} total
              </span>
            </div>
          </div>

          <div className="rounded-2xl border border-[#181613]/10 bg-[#FAF8F4] px-4 py-3">
            <div className="text-xs font-semibold uppercase tracking-wide text-[#635D54]">
              Active Group Rooms
            </div>
            <div className="mt-1 text-lg font-bold text-[#181613]">
              {overview.activeRooms}
            </div>
          </div>
        </div>
      </section>

      {/* Gemini API Key Box */}
      <section className="surface-card rounded-[28px] p-5 sm:p-7">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <KeyRound className="h-5 w-5 text-[#0D5C4B]" aria-hidden="true" />
            <h2 className="font-display text-lg font-bold text-[#181613]">
              Gemini API Key
            </h2>
          </div>
          <span
            className={`rounded-full px-3 py-1 text-xs font-semibold ${
              overview.apiKey.configured
                ? "bg-emerald-100 text-emerald-900"
                : "bg-amber-100 text-amber-900"
            }`}
          >
            {overview.apiKey.source === "admin"
              ? `Active (Admin Panel: ${overview.apiKey.maskedKey ?? "configured"})`
              : overview.apiKey.source === "env"
                ? `Active (Render Environment: ${overview.apiKey.maskedKey ?? "configured"})`
                : "Not Configured"}
          </span>
        </div>

        <p className="mt-2 text-sm text-[#635D54]">
          Paste your Gemini API key below and click Save. It is encrypted on the server and applied immediately to all translation modes — no restart or PowerShell needed.
        </p>

        {overview.apiKey.updatedAt && overview.apiKey.hasAdminOverride && (
          <p className="mt-1 text-xs text-[#787166]">
            Last updated {formatDateTime(overview.apiKey.updatedAt)}
            {overview.apiKey.updatedBy ? ` by ${overview.apiKey.updatedBy}` : ""}.
          </p>
        )}

        <form onSubmit={handleSaveApiKey} className="mt-4 space-y-3">
          <div className="relative">
            <input
              type={showApiKey ? "text" : "password"}
              value={apiKeyInput}
              onChange={(e) => setApiKeyInput(e.target.value)}
              placeholder="Paste Gemini API key (AIza...)"
              autoComplete="off"
              spellCheck={false}
              className="w-full rounded-2xl border border-[#181613]/15 bg-[#FAF8F4] py-3 pl-4 pr-11 font-mono text-sm text-[#181613] placeholder:font-sans placeholder:text-[#8E877D] focus:border-[#0D5C4B] focus:bg-white focus:outline-none"
            />
            <button
              type="button"
              onClick={() => setShowApiKey((prev) => !prev)}
              aria-label={showApiKey ? "Hide API key" : "Show API key"}
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded-xl p-2 text-[#635D54] hover:bg-[#EFECE4]"
            >
              {showApiKey ? (
                <EyeOff className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Eye className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="submit"
              disabled={savingKey || apiKeyInput.trim().length === 0}
              className="min-h-[44px] rounded-2xl bg-[#0D5C4B] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#0A4A3C] disabled:opacity-50"
            >
              {savingKey ? "Saving..." : "Save API Key"}
            </button>

            <button
              type="button"
              disabled={
                testingKey ||
                (!apiKeyInput.trim() && !overview.apiKey.configured)
              }
              onClick={() => void handleTestApiKey()}
              className="flex min-h-[44px] items-center gap-1.5 rounded-2xl border border-[#181613]/15 bg-white px-4 py-2.5 text-sm font-semibold text-[#181613] hover:bg-[#FAF8F4] disabled:opacity-50"
            >
              <Sparkles className="h-4 w-4 text-[#0D5C4B]" aria-hidden="true" />
              {testingKey ? "Testing..." : "Test Key"}
            </button>

            {overview.apiKey.hasAdminOverride && (
              <button
                type="button"
                disabled={savingKey}
                onClick={() => void handleClearApiKey()}
                className="min-h-[44px] rounded-2xl border border-red-200 bg-red-50 px-4 py-2.5 text-sm font-semibold text-red-800 hover:bg-red-100 disabled:opacity-50"
              >
                Clear Saved Key
              </button>
            )}
          </div>

          {keyMessage && (
            <div
              role="status"
              className={`rounded-2xl border px-4 py-3 text-sm ${
                keyMessage.type === "ok"
                  ? "border-emerald-200 bg-emerald-50 text-emerald-950"
                  : "border-red-200 bg-red-50 text-red-900"
              }`}
            >
              {keyMessage.text}
            </div>
          )}
        </form>
      </section>

      {/* Internal Accounts Management */}
      <section className="surface-card rounded-[28px] p-5 sm:p-7">
        <div className="flex items-center gap-2">
          <UserPlus className="h-5 w-5 text-[#0D5C4B]" aria-hidden="true" />
          <h2 className="font-display text-lg font-bold text-[#181613]">
            Internal Accounts
          </h2>
        </div>
        <p className="mt-1 text-sm text-[#635D54]">
          Create accounts for teachers or students. They can log in and translate without ever seeing your API key or this Admin panel.
        </p>

        {/* Add Account Form */}
        <form
          onSubmit={handleCreateUser}
          className="mt-4 rounded-2xl border border-[#181613]/10 bg-[#FAF8F4] p-4"
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label
                htmlFor="new-user-name"
                className="block text-xs font-semibold text-[#524E46]"
              >
                Display Name
              </label>
              <input
                id="new-user-name"
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="e.g. Student 01"
                className="mt-1 w-full rounded-xl border border-[#181613]/15 bg-white px-3 py-2.5 text-sm text-[#181613] focus:border-[#0D5C4B] focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="new-user-email"
                className="block text-xs font-semibold text-[#524E46]"
              >
                Username or Email *
              </label>
              <input
                id="new-user-email"
                type="text"
                required
                autoCapitalize="none"
                spellCheck={false}
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                placeholder="student01 or name@email.com"
                className="mt-1 w-full rounded-xl border border-[#181613]/15 bg-white px-3 py-2.5 text-sm text-[#181613] focus:border-[#0D5C4B] focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="new-user-pass"
                className="block text-xs font-semibold text-[#524E46]"
              >
                Password (min 6 chars) *
              </label>
              <div className="mt-1 flex gap-1.5">
                <input
                  id="new-user-pass"
                  type="text"
                  required
                  minLength={6}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Enter or generate"
                  className="min-w-0 flex-1 rounded-xl border border-[#181613]/15 bg-white px-3 py-2.5 font-mono text-sm text-[#181613] focus:border-[#0D5C4B] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setNewPassword(generateReadablePassword())}
                  className="shrink-0 rounded-xl border border-[#181613]/15 bg-white px-2.5 py-2 text-xs font-semibold text-[#0D5C4B] hover:bg-[#EFECE4]"
                >
                  Generate
                </button>
              </div>
            </div>

            <div>
              <label
                htmlFor="new-user-role"
                className="block text-xs font-semibold text-[#524E46]"
              >
                Role
              </label>
              <div className="mt-1 flex gap-2">
                <select
                  id="new-user-role"
                  value={newRole}
                  onChange={(e) =>
                    setNewRole(e.target.value === "admin" ? "admin" : "user")
                  }
                  className="rounded-xl border border-[#181613]/15 bg-white px-3 py-2.5 text-sm text-[#181613] focus:border-[#0D5C4B] focus:outline-none"
                >
                  <option value="user">User</option>
                  <option value="admin">Admin</option>
                </select>
                <button
                  type="submit"
                  disabled={creatingUser}
                  className="flex-1 rounded-xl bg-[#0D5C4B] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#0A4A3C] disabled:opacity-50"
                >
                  {creatingUser ? "Adding..." : "Add"}
                </button>
              </div>
            </div>
          </div>

          {userFormMessage && (
            <div
              role="status"
              className={`mt-3 rounded-xl border px-3.5 py-2.5 text-sm ${
                userFormMessage.type === "ok"
                  ? "border-emerald-200 bg-emerald-50 text-emerald-950"
                  : "border-red-200 bg-red-50 text-red-900"
              }`}
            >
              <p>{userFormMessage.text}</p>
              {userFormMessage.copyText && (
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white/80 p-2.5 font-mono text-xs text-[#181613]">
                  <pre className="whitespace-pre-wrap">{userFormMessage.copyText}</pre>
                  <button
                    type="button"
                    onClick={() =>
                      void copyToClipboard(
                        userFormMessage.copyText!,
                        "created-share"
                      )
                    }
                    className="flex items-center gap-1 rounded-lg bg-[#0D5C4B] px-3 py-1.5 font-sans text-xs font-semibold text-white hover:bg-[#0A4A3C]"
                  >
                    {copiedId === "created-share" ? (
                      <>
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        Copy Login Details
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>
          )}
        </form>

        {/* Users List */}
        <div className="mt-4 divide-y divide-[#181613]/10 rounded-2xl border border-[#181613]/10 bg-white">
          {overview.users.map((user) => {
            const isSelf = user.id === currentUser.id;
            const isBusy = busyUserId === user.id;
            const isResetting = resettingUserId === user.id;
            const isConfirmingDelete = confirmDeleteId === user.id;

            return (
              <div
                key={user.id}
                className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-[#181613]">
                      {user.displayName}
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] font-semibold uppercase ${
                        user.role === "admin"
                          ? "bg-[#0D5C4B]/12 text-[#0D5C4B]"
                          : "bg-[#EFECE4] text-[#524E46]"
                      }`}
                    >
                      {user.role}
                    </span>
                    {isSelf && (
                      <span className="rounded-full bg-[#181613] px-2 py-0.5 text-[11px] font-semibold text-white">
                        You
                      </span>
                    )}
                    {!user.active && (
                      <span className="rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-semibold text-red-800">
                        Disabled
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 truncate font-mono text-xs text-[#635D54]">
                    {user.email}
                  </div>
                  <div className="mt-0.5 text-[11px] text-[#8E877D]">
                    Last sign-in: {formatDateTime(user.lastLoginAt)}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {isResetting ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <input
                        type="text"
                        value={resetPasswordValue}
                        onChange={(e) => setResetPasswordValue(e.target.value)}
                        placeholder="New password (6+)"
                        className="w-40 rounded-xl border border-[#181613]/15 px-2.5 py-1.5 font-mono text-xs"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setResetPasswordValue(generateReadablePassword())
                        }
                        className="rounded-xl border border-[#181613]/15 px-2.5 py-1.5 text-xs font-semibold text-[#0D5C4B]"
                      >
                        Gen
                      </button>
                      <button
                        type="button"
                        disabled={isBusy || resetPasswordValue.length < 6}
                        onClick={() => void handleResetUserPassword(user.id)}
                        className="rounded-xl bg-[#0D5C4B] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setResettingUserId(null);
                          setResetPasswordValue("");
                        }}
                        className="rounded-xl px-2 py-1.5 text-xs text-[#635D54]"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <>
                      {!isSelf && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleToggleUserActive(user)}
                          className={`flex items-center gap-1 rounded-xl border px-3 py-1.5 text-xs font-semibold ${
                            user.active
                              ? "border-amber-200 bg-amber-50 text-amber-900 hover:bg-amber-100"
                              : "border-emerald-200 bg-emerald-50 text-emerald-900 hover:bg-emerald-100"
                          }`}
                        >
                          {user.active ? (
                            <>
                              <UserX className="h-3.5 w-3.5" aria-hidden="true" />
                              Disable
                            </>
                          ) : (
                            <>
                              <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
                              Enable
                            </>
                          )}
                        </button>
                      )}

                      {!isSelf && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => {
                            setResettingUserId(user.id);
                            setResetPasswordValue("");
                          }}
                          className="rounded-xl border border-[#181613]/15 bg-white px-3 py-1.5 text-xs font-semibold text-[#4A463F] hover:bg-[#FAF8F4]"
                        >
                          Reset Password
                        </button>
                      )}

                      {!isSelf && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleRevokeSessions(user.id)}
                          title="Sign out this user from all devices"
                          className="flex items-center gap-1 rounded-xl border border-[#181613]/15 bg-white px-2.5 py-1.5 text-xs font-semibold text-[#4A463F] hover:bg-[#FAF8F4]"
                        >
                          <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                          Kick
                        </button>
                      )}

                      {!isSelf &&
                        (isConfirmingDelete ? (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleDeleteUser(user.id)}
                              className="rounded-xl bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700"
                            >
                              Confirm Delete
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="rounded-xl px-2 py-1.5 text-xs text-[#635D54]"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => setConfirmDeleteId(user.id)}
                            aria-label={`Delete ${user.email}`}
                            className="rounded-xl border border-red-200 bg-red-50 p-1.5 text-red-700 hover:bg-red-100"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        ))}
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Change Admin Password */}
      <section className="surface-card rounded-[28px] p-5 sm:p-7">
        <h2 className="font-display text-base font-bold text-[#181613]">
          Change Your Admin Password
        </h2>
        <form
          onSubmit={handleChangeOwnPassword}
          className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-end"
        >
          <div className="flex-1">
            <label
              htmlFor="own-cur-pass"
              className="block text-xs font-semibold text-[#524E46]"
            >
              Current Password
            </label>
            <input
              id="own-cur-pass"
              type="password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="mt-1 w-full rounded-xl border border-[#181613]/15 bg-[#FAF8F4] px-3 py-2.5 text-sm"
            />
          </div>
          <div className="flex-1">
            <label
              htmlFor="own-new-pass"
              className="block text-xs font-semibold text-[#524E46]"
            >
              New Password (min 6 chars)
            </label>
            <input
              id="own-new-pass"
              type="password"
              required
              minLength={6}
              value={nextAdminPassword}
              onChange={(e) => setNextAdminPassword(e.target.value)}
              className="mt-1 w-full rounded-xl border border-[#181613]/15 bg-[#FAF8F4] px-3 py-2.5 text-sm"
            />
          </div>
          <button
            type="submit"
            disabled={changingOwnPass}
            className="min-h-[42px] rounded-xl bg-[#181613] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#332F2A] disabled:opacity-50"
          >
            {changingOwnPass ? "Updating..." : "Update Password"}
          </button>
        </form>
        {ownPassMessage && (
          <p
            role="status"
            className={`mt-2.5 text-sm ${
              ownPassMessage.type === "ok" ? "text-emerald-800" : "text-red-700"
            }`}
          >
            {ownPassMessage.text}
          </p>
        )}
      </section>
    </div>
  );
}
