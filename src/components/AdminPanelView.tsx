import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  Activity,
  BarChart3,
  Check,
  Clock,
  Copy,
  Database,
  DollarSign,
  Download,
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
  Users,
  UserX,
} from "lucide-react";
import type { AuthUserProfile } from "./LoginView";
import {
  FEATURE_LABELS,
  buildUsageCsv,
  formatTokenCount,
  formatUsd,
  formatVoiceDuration,
  type UsageRange,
  type UsageSummaryResponse,
} from "../utils/usagePricing";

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

type AdminSubTab = "controls" | "usage" | "accounts";

const RANGE_OPTIONS: { id: UsageRange; label: string }[] = [
  { id: "24h", label: "24 Hours" },
  { id: "7d", label: "7 Days" },
  { id: "30d", label: "30 Days" },
  { id: "all", label: "All Time" },
];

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

function formatShortDate(yyyyMmDd: string): string {
  const parts = yyyyMmDd.split("-");
  if (parts.length !== 3) return yyyyMmDd;
  return `${parts[1]}/${parts[2]}`;
}

export function AdminPanelView({
  currentUser,
  onSettingsChanged,
}: AdminPanelViewProps) {
  const [subTab, setSubTab] = useState<AdminSubTab>("controls");
  const [overview, setOverview] = useState<AdminOverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Usage & Cost state
  const [usageRange, setUsageRange] = useState<UsageRange>("30d");
  const [usage, setUsage] = useState<UsageSummaryResponse | null>(null);
  const [usageLoading, setUsageLoading] = useState(false);
  const [usageError, setUsageError] = useState<string | null>(null);
  const [confirmClearUsage, setConfirmClearUsage] = useState(false);
  const [clearingUsage, setClearingUsage] = useState(false);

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

  const loadUsage = useCallback(async (range: UsageRange) => {
    setUsageLoading(true);
    setUsageError(null);
    try {
      const res = await fetch(
        `/api/admin/usage?range=${encodeURIComponent(range)}`
      );
      const data = (await res.json().catch(() => ({}))) as UsageSummaryResponse & {
        error?: string;
      };
      if (!res.ok) {
        setUsageError(data.error ?? "Failed to load usage data.");
        return;
      }
      setUsage(data);
    } catch {
      setUsageError("Could not connect to server.");
    } finally {
      setUsageLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    void loadUsage(usageRange);
  }, [loadUsage, usageRange]);

  const handleRefreshAll = () => {
    void loadOverview();
    void loadUsage(usageRange);
  };

  const handleExportUsageCsv = () => {
    if (!usage) return;
    const csv = buildUsageCsv(usage);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `mmqtranslator-usage-${usage.range}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleClearUsage = async () => {
    if (clearingUsage) return;
    setClearingUsage(true);
    try {
      const res = await fetch("/api/admin/usage", { method: "DELETE" });
      if (res.ok) {
        setConfirmClearUsage(false);
        await loadUsage(usageRange);
      }
    } finally {
      setClearingUsage(false);
    }
  };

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
          onClick={handleRefreshAll}
          className="mt-3 rounded-xl bg-[#0D5C4B] px-4 py-2 text-sm font-semibold text-white"
        >
          Retry
        </button>
      </div>
    );
  }

  const activeUserCount = overview.users.filter((u) => u.active).length;
  const maxDailyReqs = Math.max(
    1,
    ...(usage?.daily.map((d) => d.requests) ?? [1])
  );
  const totalUsageCost = usage?.totals.estimatedCostUsd ?? 0;
  const totalUsageRequests = usage?.totals.requests ?? 0;

  return (
    <div className="space-y-6 pb-8">
      {/* Persistent Admin Header + Master Control + Sub-Tab Navigation */}
      <section className="surface-card rounded-[28px] p-5 sm:p-7">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#0D5C4B] text-white">
                <Shield className="h-4 w-4" aria-hidden="true" />
              </span>
              <h1 className="font-display text-2xl font-bold tracking-tight text-[#181613]">
                Admin Control Center
              </h1>
            </div>
            <p className="mt-1.5 text-sm text-[#635D54]">
              Signed in as{" "}
              <strong className="text-[#181613]">{currentUser.email}</strong>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleRefreshAll}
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
                  Translation Active
                </>
              ) : (
                <>
                  <PlayCircle className="h-4 w-4" aria-hidden="true" />
                  Translation Paused
                </>
              )}
            </button>
          </div>
        </div>

        {/* Clean 3-Tab Pill Switcher */}
        <div
          role="tablist"
          aria-label="Admin sections"
          className="mt-5 flex flex-wrap gap-2 border-t border-[#181613]/[0.07] pt-4"
        >
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "controls"}
            onClick={() => setSubTab("controls")}
            className={`inline-flex min-h-[44px] items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold transition-colors ${
              subTab === "controls"
                ? "bg-[#181613] text-white"
                : "bg-[#FAF8F4] text-[#4A463F] hover:bg-[#EFECE4] hover:text-[#181613]"
            }`}
          >
            <KeyRound className="h-4 w-4" aria-hidden="true" />
            <span>API Key &amp; Controls</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={subTab === "usage"}
            onClick={() => setSubTab("usage")}
            className={`inline-flex min-h-[44px] items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold transition-colors ${
              subTab === "usage"
                ? "bg-[#181613] text-white"
                : "bg-[#FAF8F4] text-[#4A463F] hover:bg-[#EFECE4] hover:text-[#181613]"
            }`}
          >
            <BarChart3 className="h-4 w-4" aria-hidden="true" />
            <span>Usage &amp; Cost</span>
            {usage && (
              <span
                className={`rounded-full px-2 py-0.5 font-mono text-xs ${
                  subTab === "usage"
                    ? "bg-white/20 text-white"
                    : "bg-emerald-100 text-emerald-900"
                }`}
              >
                {formatUsd(usage.totals.estimatedCostUsd)}
              </span>
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={subTab === "accounts"}
            onClick={() => setSubTab("accounts")}
            className={`inline-flex min-h-[44px] items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold transition-colors ${
              subTab === "accounts"
                ? "bg-[#181613] text-white"
                : "bg-[#FAF8F4] text-[#4A463F] hover:bg-[#EFECE4] hover:text-[#181613]"
            }`}
          >
            <Users className="h-4 w-4" aria-hidden="true" />
            <span>Internal Accounts</span>
            <span
              className={`rounded-full px-2 py-0.5 font-mono text-xs ${
                subTab === "accounts"
                  ? "bg-white/20 text-white"
                  : "bg-[#EFECE4] text-[#524E46]"
              }`}
            >
              {activeUserCount}
            </span>
          </button>
        </div>
      </section>

      {/* ============================================================
          TAB 1: API KEY & SYSTEM CONTROLS
          ============================================================ */}
      {subTab === "controls" && (
        <>
          {/* Compact Health Strip */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="surface-card rounded-2xl px-4 py-3.5">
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
                  Add <code className="font-mono">DATABASE_URL</code> in Render so accounts, usage &amp; API key survive restarts.
                </p>
              )}
            </div>

            <div className="surface-card rounded-2xl px-4 py-3.5">
              <div className="text-xs font-semibold uppercase tracking-wide text-[#635D54]">
                Active Accounts
              </div>
              <div className="mt-1 text-lg font-bold text-[#181613]">
                {activeUserCount}{" "}
                <span className="text-xs font-medium text-[#635D54]">
                  / {overview.users.length} total
                </span>
              </div>
            </div>

            <div className="surface-card rounded-2xl px-4 py-3.5">
              <div className="text-xs font-semibold uppercase tracking-wide text-[#635D54]">
                Active Group Rooms
              </div>
              <div className="mt-1 text-lg font-bold text-[#181613]">
                {overview.activeRooms}
              </div>
            </div>
          </div>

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
              Paste your Gemini API key below and click Save. It is encrypted on the server and applied immediately to all translation modes — no restart needed.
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
                  ownPassMessage.type === "ok"
                    ? "text-emerald-800"
                    : "text-red-700"
                }`}
              >
                {ownPassMessage.text}
              </p>
            )}
          </section>
        </>
      )}

      {/* ============================================================
          TAB 2: USAGE & ESTIMATED COST DASHBOARD
          ============================================================ */}
      {subTab === "usage" && (
        <div className="space-y-6">
          {/* Range Switcher & Export Bar */}
          <section className="surface-card rounded-[28px] p-5 sm:p-7">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-lg font-bold text-[#181613]">
                  Usage &amp; Estimated API Spend
                </h2>
                <p className="mt-0.5 text-xs text-[#635D54]">
                  Tracks every translation turn, voice stream, and TTS call per account. Paid-tier USD estimates (Google AI Studio Free Tier = $0).
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div
                  role="group"
                  aria-label="Usage time range"
                  className="inline-flex rounded-full bg-[#FAF8F4] p-1 border border-[#181613]/10"
                >
                  {RANGE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setUsageRange(opt.id)}
                      className={`rounded-full px-3 py-1.5 text-xs font-semibold transition-colors ${
                        usageRange === opt.id
                          ? "bg-[#0D5C4B] text-white"
                          : "text-[#524E46] hover:text-[#181613]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  disabled={!usage || usage.byUser.length === 0}
                  onClick={handleExportUsageCsv}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full border border-[#181613]/15 bg-white px-3.5 py-1.5 text-xs font-semibold text-[#181613] hover:bg-[#FAF8F4] disabled:opacity-40"
                >
                  <Download className="h-3.5 w-3.5 text-[#0D5C4B]" aria-hidden="true" />
                  Export CSV
                </button>
              </div>
            </div>

            {usageError && (
              <div className="mt-4 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900">
                {usageError}
              </div>
            )}

            {/* 4 Hero Summary Cards */}
            <div className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
              <div className="rounded-2xl border border-[#0D5C4B]/15 bg-[#E8F3EF]/60 p-4">
                <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-[#0D5C4B]">
                  <DollarSign className="h-3.5 w-3.5" aria-hidden="true" />
                  Est. Spend
                </div>
                <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-[#181613]">
                  {usageLoading && !usage
                    ? "…"
                    : formatUsd(usage?.totals.estimatedCostUsd ?? 0)}
                </div>
                <div className="mt-0.5 text-[11px] text-[#524E46]">
                  Standard paid API rates
                </div>
              </div>

              <div className="rounded-2xl border border-[#181613]/10 bg-[#FAF8F4] p-4">
                <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-[#635D54]">
                  <Activity className="h-3.5 w-3.5" aria-hidden="true" />
                  Requests
                </div>
                <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-[#181613]">
                  {usageLoading && !usage
                    ? "…"
                    : (usage?.totals.requests ?? 0).toLocaleString()}
                </div>
                <div className="mt-0.5 text-[11px] text-[#635D54]">
                  Translations, streams &amp; TTS
                </div>
              </div>

              <div className="rounded-2xl border border-[#181613]/10 bg-[#FAF8F4] p-4">
                <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-[#635D54]">
                  <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                  Voice Time
                </div>
                <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-[#181613]">
                  {usageLoading && !usage
                    ? "…"
                    : formatVoiceDuration(usage?.totals.durationSeconds ?? 0)}
                </div>
                <div className="mt-0.5 text-[11px] text-[#635D54]">
                  Spoken audio processed
                </div>
              </div>

              <div className="rounded-2xl border border-[#181613]/10 bg-[#FAF8F4] p-4">
                <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-[#635D54]">
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  Tokens
                </div>
                <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-[#181613]">
                  {usageLoading && !usage
                    ? "…"
                    : formatTokenCount(
                        (usage?.totals.inputTokens ?? 0) +
                          (usage?.totals.outputTokens ?? 0)
                      )}
                </div>
                <div className="mt-0.5 font-mono text-[11px] text-[#635D54]">
                  In {formatTokenCount(usage?.totals.inputTokens ?? 0)} · Out{" "}
                  {formatTokenCount(usage?.totals.outputTokens ?? 0)}
                </div>
              </div>
            </div>

            {/* Empty State vs Rich Breakdown */}
            {usage && usage.totals.requests === 0 ? (
              <div className="mt-6 rounded-2xl border border-dashed border-[#181613]/15 bg-[#FAF8F4] px-6 py-10 text-center">
                <p className="text-base font-semibold text-[#181613]">
                  No usage recorded in this time window yet
                </p>
                <p className="mt-1 text-sm text-[#635D54]">
                  Run a live translation, Group Room turn, or text translation — per-account spend, minutes, and tokens will appear here automatically.
                </p>
              </div>
            ) : usage ? (
              <div className="mt-6 space-y-6">
                {/* Per-Account Usage Table with Visual Share Bars */}
                <div>
                  <h3 className="text-sm font-bold uppercase tracking-wide text-[#524E46]">
                    Usage by Account
                  </h3>
                  <div className="mt-3 divide-y divide-[#181613]/10 rounded-2xl border border-[#181613]/10 bg-white">
                    {usage.byUser.map((row) => {
                      const sharePct =
                        totalUsageCost > 0
                          ? Math.round((row.estimatedCostUsd / totalUsageCost) * 100)
                          : totalUsageRequests > 0
                            ? Math.round((row.requests / totalUsageRequests) * 100)
                            : 0;
                      return (
                        <div
                          key={`${row.userId ?? "anon"}-${row.email}`}
                          className="p-4"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="min-w-0">
                              <span className="font-semibold text-[#181613]">
                                {row.displayName}
                              </span>
                              <span className="ml-2 font-mono text-xs text-[#635D54]">
                                {row.email}
                              </span>
                            </div>
                            <div className="flex items-center gap-3 font-mono text-sm">
                              <span className="font-bold text-[#0D5C4B]">
                                {formatUsd(row.estimatedCostUsd)}
                              </span>
                              <span className="rounded-full bg-[#FAF8F4] px-2 py-0.5 text-xs text-[#524E46]">
                                {sharePct}%
                              </span>
                            </div>
                          </div>

                          <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-[#EFECE4]">
                            <div
                              className="h-full rounded-full bg-[#0D5C4B] transition-all duration-300"
                              style={{ width: `${Math.max(4, sharePct)}%` }}
                            />
                          </div>

                          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#635D54]">
                            <span>{row.requests.toLocaleString()} requests</span>
                            <span>
                              Voice: {formatVoiceDuration(row.durationSeconds)}
                            </span>
                            <span>
                              Tokens:{" "}
                              {formatTokenCount(row.inputTokens + row.outputTokens)}
                            </span>
                            <span>Last used: {formatDateTime(row.lastUsedAt)}</span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Daily Activity Mini Bar Chart */}
                {usage.daily.length > 0 && (
                  <div>
                    <h3 className="text-sm font-bold uppercase tracking-wide text-[#524E46]">
                      Daily Activity (Last {usage.daily.length} Active Day
                      {usage.daily.length === 1 ? "" : "s"})
                    </h3>
                    <div className="mt-3 rounded-2xl border border-[#181613]/10 bg-[#FAF8F4] p-4">
                      <div className="flex h-28 items-end gap-2">
                        {usage.daily.map((day) => {
                          const heightPct = Math.max(
                            10,
                            Math.round((day.requests / maxDailyReqs) * 100)
                          );
                          return (
                            <div
                              key={day.date}
                              title={`${day.date}: ${day.requests} requests · ${formatVoiceDuration(day.durationSeconds)} · ${formatUsd(day.estimatedCostUsd)}`}
                              className="flex flex-1 flex-col items-center gap-1.5"
                            >
                              <span className="font-mono text-[10px] font-semibold text-[#524E46]">
                                {day.requests}
                              </span>
                              <div className="flex h-16 w-full items-end justify-center">
                                <div
                                  className="w-full max-w-[34px] rounded-t-lg bg-[#0D5C4B]/85 transition-all"
                                  style={{ height: `${heightPct}%` }}
                                />
                              </div>
                              <span className="font-mono text-[10px] text-[#635D54]">
                                {formatShortDate(day.date)}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}

                {/* Side-by-Side Breakdown: By Model & By Mode */}
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  <div className="rounded-2xl border border-[#181613]/10 bg-white p-4">
                    <h3 className="text-xs font-bold uppercase tracking-wide text-[#524E46]">
                      By Gemini Model
                    </h3>
                    <div className="mt-3 space-y-2.5">
                      {usage.byModel.map((m) => (
                        <div
                          key={m.model}
                          className="flex items-center justify-between gap-2 rounded-xl bg-[#FAF8F4] px-3 py-2.5 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="truncate font-mono font-semibold text-[#181613]">
                              {m.model}
                            </div>
                            <div className="mt-0.5 text-[#635D54]">
                              {m.requests} req ·{" "}
                              {formatTokenCount(m.inputTokens + m.outputTokens)}{" "}
                              tok
                              {m.durationSeconds > 0
                                ? ` · ${formatVoiceDuration(m.durationSeconds)}`
                                : ""}
                            </div>
                          </div>
                          <span className="shrink-0 font-mono font-bold text-[#0D5C4B]">
                            {formatUsd(m.estimatedCostUsd)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="rounded-2xl border border-[#181613]/10 bg-white p-4">
                    <h3 className="text-xs font-bold uppercase tracking-wide text-[#524E46]">
                      By Feature Mode
                    </h3>
                    <div className="mt-3 space-y-2.5">
                      {usage.byFeature.map((f) => (
                        <div
                          key={f.feature}
                          className="flex items-center justify-between gap-2 rounded-xl bg-[#FAF8F4] px-3 py-2.5 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="font-semibold text-[#181613]">
                              {FEATURE_LABELS[f.feature] ?? f.feature}
                            </div>
                            <div className="mt-0.5 text-[#635D54]">
                              {f.requests} req
                              {f.durationSeconds > 0
                                ? ` · ${formatVoiceDuration(f.durationSeconds)}`
                                : ""}
                            </div>
                          </div>
                          <span className="shrink-0 font-mono font-bold text-[#0D5C4B]">
                            {formatUsd(f.estimatedCostUsd)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Recent Activity */}
                {usage.recent.length > 0 && (
                  <div>
                    <h3 className="text-sm font-bold uppercase tracking-wide text-[#524E46]">
                      Recent Activity (Latest {usage.recent.length})
                    </h3>
                    <div className="mt-3 max-h-72 overflow-y-auto divide-y divide-[#181613]/8 rounded-2xl border border-[#181613]/10 bg-white">
                      {usage.recent.map((ev) => (
                        <div
                          key={ev.id}
                          className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs"
                        >
                          <div className="min-w-0">
                            <span className="font-semibold text-[#181613]">
                              {ev.userDisplayName}
                            </span>
                            <span className="mx-1.5 text-[#8E877D]">·</span>
                            <span className="text-[#4A463F]">
                              {FEATURE_LABELS[ev.feature] ?? ev.feature}
                            </span>
                            <span className="ml-1.5 font-mono text-[11px] text-[#787166]">
                              ({ev.model})
                            </span>
                          </div>
                          <div className="flex items-center gap-3 font-mono text-[11px] text-[#524E46]">
                            {ev.durationSeconds > 0 && (
                              <span>{formatVoiceDuration(ev.durationSeconds)}</span>
                            )}
                            {ev.inputTokens + ev.outputTokens > 0 && (
                              <span>
                                {formatTokenCount(ev.inputTokens + ev.outputTokens)}{" "}
                                tok
                              </span>
                            )}
                            <span className="font-semibold text-[#0D5C4B]">
                              {formatUsd(ev.estimatedCostUsd)}
                            </span>
                            <span className="text-[#8E877D]">
                              {formatDateTime(ev.createdAt)}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Clear Usage History */}
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#181613]/10 pt-4">
                  <p className="text-xs text-[#635D54]">
                    For official billing totals, check{" "}
                    <strong className="text-[#181613]">
                      Google AI Studio → Usage &amp; Billing
                    </strong>
                    .
                  </p>
                  {confirmClearUsage ? (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={clearingUsage}
                        onClick={() => void handleClearUsage()}
                        className="rounded-xl bg-red-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                      >
                        {clearingUsage ? "Clearing..." : "Confirm Clear All History"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmClearUsage(false)}
                        className="rounded-xl px-2.5 py-1.5 text-xs font-semibold text-[#635D54]"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmClearUsage(true)}
                      className="rounded-xl border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-100"
                    >
                      Reset Usage History
                    </button>
                  )}
                </div>
              </div>
            ) : null}
          </section>
        </div>
      )}

      {/* ============================================================
          TAB 3: INTERNAL ACCOUNTS MANAGEMENT
          ============================================================ */}
      {subTab === "accounts" && (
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
                    <pre className="whitespace-pre-wrap">
                      {userFormMessage.copyText}
                    </pre>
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
      )}
    </div>
  );
}
