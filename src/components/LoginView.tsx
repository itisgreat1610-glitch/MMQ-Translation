import { useState, type FormEvent } from "react";
import { Eye, EyeOff, Languages, Lock, LogIn } from "lucide-react";
import { useI18n } from "../i18n/context";
import { UiLanguageSwitcher } from "./UiLanguageSwitcher";

export interface AuthUserProfile {
  id: string;
  email: string;
  displayName: string;
  role: "admin" | "user";
  active: boolean;
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string | null;
}

export interface AuthStatusResponse {
  authEnabled: boolean;
  authenticated: boolean;
  user: AuthUserProfile | null;
  translationEnabled: boolean;
  apiKeyConfigured: boolean;
}

interface LoginViewProps {
  onLoginSuccess: (payload: {
    user: AuthUserProfile;
    translationEnabled: boolean;
    apiKeyConfigured: boolean;
  }) => void;
}

type LoginErrorState =
  | null
  | { kind: "server"; code?: string; fallback?: string }
  | { kind: "network" };

export function LoginView({ onLoginSuccess }: LoginViewProps) {
  const { t, tServerError } = useI18n();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<LoginErrorState>(null);

  const errorMessage =
    error === null
      ? null
      : error.kind === "network"
        ? t("login.networkError")
        : tServerError(error.code, error.fallback, "login.failedFallback");

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), password }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        user?: AuthUserProfile;
        translationEnabled?: boolean;
        apiKeyConfigured?: boolean;
        error?: string;
        code?: string;
      };
      if (!res.ok || !data.user) {
        setError({ kind: "server", code: data.code, fallback: data.error });
        return;
      }
      onLoginSuccess({
        user: data.user,
        translationEnabled: data.translationEnabled ?? true,
        apiKeyConfigured: data.apiKeyConfigured ?? false,
      });
    } catch {
      setError({ kind: "network" });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="relative z-10 flex min-h-dvh items-center justify-center px-4 py-10">
      <div className="fixed top-4 right-4 z-30">
        <UiLanguageSwitcher align="right" />
      </div>

      <div className="surface-card w-full max-w-md rounded-[28px] border border-[#181613]/10 bg-white/90 p-6 shadow-sm backdrop-blur-md sm:p-8">
        <div className="flex flex-col items-center text-center">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#0D5C4B] text-white shadow-xs">
            <Languages className="h-6 w-6" aria-hidden="true" />
          </span>
          <h1 className="mt-4 font-display text-2xl font-bold tracking-tight text-[#181613]">
            MMQTranslator
          </h1>
          <p className="mt-1.5 text-sm leading-relaxed text-[#635D54]">
            {t("login.subtitle")}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          {errorMessage && (
            <div
              role="alert"
              className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm leading-relaxed text-red-900"
            >
              {errorMessage}
            </div>
          )}

          <div>
            <label
              htmlFor="login-email"
              className="block text-xs font-semibold uppercase tracking-wide text-[#524E46]"
            >
              {t("login.emailLabel")}
            </label>
            <input
              id="login-email"
              type="text"
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder={t("login.emailPlaceholder")}
              className="mt-1.5 w-full rounded-2xl border border-[#181613]/15 bg-[#FAF8F4] px-4 py-3 text-sm text-[#181613] placeholder:text-[#8E877D] focus:border-[#0D5C4B] focus:bg-white focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="login-password"
              className="block text-xs font-semibold uppercase tracking-wide text-[#524E46]"
            >
              {t("login.passwordLabel")}
            </label>
            <div className="relative mt-1.5">
              <input
                id="login-password"
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={t("login.passwordPlaceholder")}
                className="w-full rounded-2xl border border-[#181613]/15 bg-[#FAF8F4] py-3 pl-4 pr-11 text-sm text-[#181613] placeholder:text-[#8E877D] focus:border-[#0D5C4B] focus:bg-white focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={
                  showPassword
                    ? t("login.hidePassword")
                    : t("login.showPassword")
                }
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-xl p-2 text-[#635D54] hover:bg-[#EFECE4] hover:text-[#181613]"
              >
                {showPassword ? (
                  <EyeOff className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Eye className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="flex w-full min-h-[48px] items-center justify-center gap-2 rounded-2xl bg-[#0D5C4B] px-5 py-3 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-[#0A4A3C] disabled:opacity-60"
          >
            <LogIn className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{submitting ? t("login.submitting") : t("login.submit")}</span>
          </button>
        </form>

        <div className="mt-6 flex items-center justify-center gap-1.5 text-xs leading-relaxed text-[#787166]">
          <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{t("login.privateNote")}</span>
        </div>
      </div>
    </div>
  );
}
