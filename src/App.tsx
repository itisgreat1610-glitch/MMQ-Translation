import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import {
  Languages,
  SlidersHorizontal,
  Info,
  X,
  Shield,
  LogOut,
} from "lucide-react";
import {
  AnimatePresence,
  LazyMotion,
  MotionConfig,
  domAnimation,
} from "motion/react";
import * as m from "motion/react-m";
import {
  changeSourceLanguage,
  changeTargetLanguage,
  selectPair,
  swapDirection,
  type LangCode,
  type TranslationDirection,
} from "./utils/languagePairs";
import { LANGUAGE_THEME, directionColors } from "./utils/languageTheme";
import {
  SEED_SESSIONS,
  type TranslationSession,
} from "./utils/transcriptExport";
import { normalizeRoomCode } from "./utils/roomProtocol";
import { hasMicCheckQueryParam } from "./utils/micCheck";
import { useI18n } from "./i18n/context";
import type { MessageKey } from "./i18n";
import { LanguageFirstVisitPicker } from "./components/LanguageFirstVisitPicker";
import { UiLanguageSwitcher } from "./components/UiLanguageSwitcher";
import { LiveInterpreterView } from "./components/LiveInterpreterView";
import { LanguageField } from "./components/LanguageField";
import {
  LoginView,
  type AuthStatusResponse,
  type AuthUserProfile,
} from "./components/LoginView";
import {
  GroupListenSymbol,
  SavedNotebookSymbol,
  SpeakWavesSymbol,
  WriteReadSymbol,
} from "./components/UniversalSymbols";

const loadGroupRoomView = () => import("./components/GroupRoomView");
const loadDirectTextView = () => import("./components/DirectTextView");
const loadSessionsView = () => import("./components/SessionsView");
const loadArchitectureAdvisorView = () =>
  import("./components/ArchitectureAdvisorView");
const loadAdminPanelView = () => import("./components/AdminPanelView");
const loadMicCheckView = () => import("./components/MicCheckView");

const GroupRoomView = lazy(() =>
  loadGroupRoomView().then((mod) => ({ default: mod.GroupRoomView }))
);
const DirectTextView = lazy(() =>
  loadDirectTextView().then((mod) => ({ default: mod.DirectTextView }))
);
const SessionsView = lazy(() =>
  loadSessionsView().then((mod) => ({ default: mod.SessionsView }))
);
const ArchitectureAdvisorView = lazy(() =>
  loadArchitectureAdvisorView().then((mod) => ({
    default: mod.ArchitectureAdvisorView,
  }))
);
const AdminPanelView = lazy(() =>
  loadAdminPanelView().then((mod) => ({
    default: mod.AdminPanelView,
  }))
);
const MicCheckView = lazy(() =>
  loadMicCheckView().then((mod) => ({
    default: mod.MicCheckView,
  }))
);

type ActiveTab =
  | "live"
  | "rooms"
  | "text"
  | "sessions"
  | "architecture"
  | "admin"
  | "miccheck";

const STORAGE_KEY = "mmqtranslator_sessions_v1";
const LEGACY_STORAGE_KEY = "mekongbridge_sessions_v1";
const ZH_FONT_STYLESHEET_URL =
  "https://fonts.googleapis.com/css2?family=Noto+Sans+SC:wght@400;500;600;700&display=swap";
let zhFontLoaded = false;

function ensureChineseFontLoaded(): void {
  if (zhFontLoaded || typeof document === "undefined") return;
  zhFontLoaded = true;
  if (document.querySelector(`link[href="${ZH_FONT_STYLESHEET_URL}"]`)) return;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = ZH_FONT_STYLESHEET_URL;
  document.head.appendChild(link);
}

const PRIMARY_NAV: {
  id: ActiveTab;
  labelKey: MessageKey;
  mobileLabelKey: MessageKey;
  icon: typeof SpeakWavesSymbol;
}[] = [
  { id: "live", labelKey: "app.nav.speak", mobileLabelKey: "app.nav.speakShort", icon: SpeakWavesSymbol },
  { id: "rooms", labelKey: "app.nav.room", mobileLabelKey: "app.nav.roomShort", icon: GroupListenSymbol },
  { id: "text", labelKey: "app.nav.write", mobileLabelKey: "app.nav.writeShort", icon: WriteReadSymbol },
  { id: "sessions", labelKey: "app.nav.saved", mobileLabelKey: "app.nav.savedShort", icon: SavedNotebookSymbol },
];

function prefetchTab(tab: ActiveTab): void {
  switch (tab) {
    case "rooms":
      void loadGroupRoomView();
      break;
    case "text":
      void loadDirectTextView();
      break;
    case "sessions":
      void loadSessionsView();
      break;
    case "architecture":
      void loadArchitectureAdvisorView();
      break;
    case "admin":
      void loadAdminPanelView();
      break;
    case "miccheck":
      void loadMicCheckView();
      break;
    default:
      break;
  }
}

function TabLoadingFallback() {
  const { t } = useI18n();
  return (
    <div
      role="status"
      aria-label={t("app.loadingView")}
      className="surface-card min-h-[320px] rounded-[28px] p-6 sm:p-8"
    >
      <div className="space-y-4">
        <div className="h-7 w-48 animate-pulse rounded-xl bg-[#EFECE4]" />
        <div className="h-4 w-72 max-w-full animate-pulse rounded-lg bg-[#EFECE4]" />
        <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="h-36 animate-pulse rounded-2xl bg-[#FAF8F4]" />
          <div className="h-36 animate-pulse rounded-2xl bg-[#FAF8F4]" />
        </div>
      </div>
    </div>
  );
}

function loadInitialSessions(): TranslationSession[] {
  try {
    const raw =
      localStorage.getItem(STORAGE_KEY) ||
      localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!raw) return SEED_SESSIONS;
    const parsed = JSON.parse(raw) as TranslationSession[];
    if (!Array.isArray(parsed)) return SEED_SESSIONS;
    const validCodes = new Set(["km", "vi", "en", "zh"]);
    return parsed.filter(
      (s) =>
        s &&
        typeof s.id === "string" &&
        typeof s.title === "string" &&
        validCodes.has(s.sourceLang) &&
        validCodes.has(s.targetLang) &&
        Array.isArray(s.segments)
    );
  } catch {
    return SEED_SESSIONS;
  }
}

function getInitialRoomCodeFromUrl(): string {
  try {
    const params = new URLSearchParams(window.location.search);
    return normalizeRoomCode(params.get("room") ?? "");
  } catch {
    return "";
  }
}

function getInitialMicCheckFromUrl(): boolean {
  try {
    return hasMicCheckQueryParam(window.location.search);
  } catch {
    return false;
  }
}

export default function App() {
  const { uiLang, needsFirstVisitPicker, setUiLang, t } = useI18n();
  const initialRoomCode = useMemo(() => getInitialRoomCodeFromUrl(), []);
  const initialMicCheck = useMemo(() => getInitialMicCheckFromUrl(), []);
  const [activeTab, setActiveTab] = useState<ActiveTab>(
    initialMicCheck ? "miccheck" : initialRoomCode ? "rooms" : "live"
  );
  const [direction, setDirection] = useState<TranslationDirection>(() =>
    selectPair("km-vi")
  );
  const [roomFieldOverride, setRoomFieldOverride] = useState<{
    source: LangCode;
    target: LangCode;
  } | null>(null);
  const [sessions, setSessions] = useState<TranslationSession[]>(loadInitialSessions);
  const [apiKeyConfigured, setApiKeyConfigured] = useState<boolean | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authEnabled, setAuthEnabled] = useState(false);
  const [authUser, setAuthUser] = useState<AuthUserProfile | null>(null);
  const [translationEnabled, setTranslationEnabled] = useState(true);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [storageWarning, setStorageWarning] = useState<string | null>(null);

  const didMountRef = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/auth/me", { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: AuthStatusResponse | null) => {
        if (data) {
          setAuthEnabled(Boolean(data.authEnabled));
          setAuthUser(data.authenticated ? data.user : null);
          setTranslationEnabled(
            typeof data.translationEnabled === "boolean"
              ? data.translationEnabled
              : true
          );
          if (typeof data.apiKeyConfigured === "boolean") {
            setApiKeyConfigured(data.apiKeyConfigured);
          }
        }
      })
      .catch(() => {
        // Ignore transient or aborted startup auth check failure
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setAuthReady(true);
        }
      });
    return () => {
      controller.abort();
    };
  }, []);

  // Re-sync session & admin pause/key state when returning to the browser tab
  useEffect(() => {
    if (!authEnabled || !authUser) return;
    let lastCheckedAt = Date.now();

    const syncSession = () => {
      const now = Date.now();
      if (now - lastCheckedAt < 15_000) return;
      lastCheckedAt = now;
      fetch("/api/auth/me")
        .then((res) => (res.ok ? res.json() : null))
        .then((data: AuthStatusResponse | null) => {
          if (!data) return;
          if (data.authEnabled && !data.authenticated) {
            setAuthUser(null);
            return;
          }
          if (typeof data.translationEnabled === "boolean") {
            setTranslationEnabled(data.translationEnabled);
          }
          if (typeof data.apiKeyConfigured === "boolean") {
            setApiKeyConfigured(data.apiKeyConfigured);
          }
        })
        .catch(() => {
          // Ignore transient offline errors on tab focus
        });
    };

    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        syncSession();
      }
    };

    window.addEventListener("focus", syncSession);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("focus", syncSession);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [authEnabled, authUser]);

  useEffect(() => {
    if (
      uiLang === "zh" ||
      needsFirstVisitPicker ||
      direction.source === "zh" ||
      direction.target === "zh" ||
      activeTab === "rooms" ||
      activeTab === "text" ||
      activeTab === "sessions" ||
      activeTab === "miccheck"
    ) {
      ensureChineseFontLoaded();
    }
  }, [uiLang, needsFirstVisitPicker, direction.source, direction.target, activeTab]);

  useEffect(() => {
    if (!didMountRef.current) {
      didMountRef.current = true;
      return;
    }
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(sessions));
      setStorageWarning(null);
    } catch {
      setStorageWarning("storage_full");
    }
  }, [sessions]);

  const handleSelectSource = useCallback((lang: LangCode) => {
    setDirection((prev) => changeSourceLanguage(prev, lang));
  }, []);

  const handleSelectTarget = useCallback((lang: LangCode) => {
    setDirection((prev) => changeTargetLanguage(prev, lang));
  }, []);

  const handleSwap = useCallback(() => {
    setDirection((prev) => swapDirection(prev));
  }, []);

  const handleSaveSession = useCallback((session: TranslationSession) => {
    setSessions((prev) => [session, ...prev]);
  }, []);

  const handleDeleteSession = useCallback((id: string) => {
    setSessions((prev) => prev.filter((s) => s.id !== id));
  }, []);

  const handleRoomFieldChange = useCallback(
    (next: { source: LangCode; target: LangCode } | null) => {
      setRoomFieldOverride((prev) =>
        prev?.source === next?.source && prev?.target === next?.target
          ? prev
          : next
      );
    },
    []
  );

  const handleOpenDirectText = useCallback(() => {
    setActiveTab("text");
  }, []);

  const handleStartNewLive = useCallback(() => {
    setActiveTab("live");
  }, []);

  const handleOpenMicCheck = useCallback(() => {
    setActiveTab("miccheck");
  }, []);

  const handleCloseMicCheck = useCallback(() => {
    setActiveTab("live");
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has("miccheck")) {
        url.searchParams.delete("miccheck");
        window.history.replaceState({}, "", url.toString());
      }
    } catch {
      // Ignore history errors in restricted contexts
    }
  }, []);

  const handleLoginSuccess = useCallback(
    (payload: {
      user: AuthUserProfile;
      translationEnabled: boolean;
      apiKeyConfigured: boolean;
    }) => {
      setAuthUser(payload.user);
      setTranslationEnabled(payload.translationEnabled);
      setApiKeyConfigured(payload.apiKeyConfigured);
    },
    []
  );

  const handleSignOut = useCallback(async () => {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch {
      // Clear local session state even on transient network error
    }
    setAuthUser(null);
    setActiveTab(initialMicCheck ? "miccheck" : initialRoomCode ? "rooms" : "live");
  }, [initialMicCheck, initialRoomCode]);

  const handleAdminSettingsChanged = useCallback(
    (next: { apiKeyConfigured: boolean; translationEnabled: boolean }) => {
      setApiKeyConfigured(next.apiKeyConfigured);
      setTranslationEnabled(next.translationEnabled);
    },
    []
  );

  const colors = directionColors(direction);
  const languageThemeStyle = {
    "--lang-a":
      activeTab === "rooms" && roomFieldOverride
        ? LANGUAGE_THEME[roomFieldOverride.source].field
        : colors.a,
    "--lang-b":
      activeTab === "rooms" && roomFieldOverride
        ? LANGUAGE_THEME[roomFieldOverride.target].field
        : colors.b,
  } as CSSProperties;

  return (
    <LazyMotion features={domAnimation} strict>
      <MotionConfig reducedMotion="user">
        <div
          style={languageThemeStyle}
          className="language-field-root pwa-shell isolate relative bg-[#F6F3EC] text-[#181613]"
        >
          <LanguageField />
          <div aria-hidden="true" className="page-grain" />

          {needsFirstVisitPicker ? (
            <LanguageFirstVisitPicker
              suggestedLang={uiLang}
              onSelect={setUiLang}
            />
          ) : !authReady ? (
            <div className="relative z-10 flex min-h-dvh items-center justify-center px-4">
              <div className="surface-card rounded-full px-5 py-3 text-sm font-medium text-[#524E46]">
                {t("app.loading")}
              </div>
            </div>
          ) : authEnabled && !authUser ? (
            <LoginView onLoginSuccess={handleLoginSuccess} />
          ) : (
            <>
          {/* Floating Liquid-Glass Navigation Bar */}
          <header className="pwa-header sticky top-0 z-30">
            <div className="liquid-glass mx-auto flex max-w-6xl items-center justify-between gap-2 sm:gap-3 rounded-full px-3 py-2 sm:px-5">
              {/* Brand */}
              <button
                type="button"
                onClick={() => setActiveTab("live")}
                className="flex min-w-0 items-center gap-2 sm:gap-2.5 rounded-full py-1 pl-1 pr-2 text-left transition-opacity hover:opacity-85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D5C4B]"
              >
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#0D5C4B] text-white shadow-xs">
                  <Languages className="h-4 w-4" aria-hidden="true" />
                </span>
                <span className="flex min-w-0 flex-col leading-none">
                  <span className="truncate font-display text-sm sm:text-base font-bold tracking-tight text-[#181613]">
                    MMQTranslator
                  </span>
                  <span className="mt-0.5 text-[11px] font-medium text-[#635D54] hidden xl:inline">
                    {t("app.tagline")}
                  </span>
                </span>
              </button>

              {/* Desktop Pill Nav */}
              <nav
                aria-label={t("app.primaryNavAria")}
                className="hidden items-center gap-1 xl:flex"
              >
                {PRIMARY_NAV.map((item) => {
                  const Icon = item.icon;
                  const isActive = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-current={isActive ? "page" : undefined}
                      onClick={() => setActiveTab(item.id)}
                      onMouseEnter={() => prefetchTab(item.id)}
                      onFocus={() => prefetchTab(item.id)}
                      className={`relative flex min-h-[42px] items-center gap-2 rounded-full px-3.5 py-2 text-sm font-semibold transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D5C4B] ${
                        isActive
                          ? "bg-[#0D5C4B] text-white shadow-xs"
                          : "text-[#4A463F] hover:text-[#181613]"
                      }`}
                    >
                      <Icon
                        className="relative z-10 h-4 w-4 shrink-0"
                        aria-hidden="true"
                      />
                      <span className="relative z-10 leading-[1.4]">
                        {t(item.labelKey)}
                      </span>
                      {item.id === "sessions" && sessions.length > 0 && (
                        <span
                          className={`relative z-10 rounded-full px-2 py-0.5 font-mono text-xs tabular-nums ${
                            isActive
                              ? "bg-white/20 text-white"
                              : "bg-[#EFECE4] text-[#524E46]"
                          }`}
                        >
                          {sessions.length}
                        </span>
                      )}
                    </button>
                  );
                })}
              </nav>

              {/* Secondary Controls: Globe Language Switcher, Admin, Hosting & Cost, Sign Out */}
              <div className="flex items-center gap-1.5 shrink-0">
                <UiLanguageSwitcher align="right" />

                {authUser?.role === "admin" && (
                  <button
                    type="button"
                    aria-label="Admin"
                    aria-current={activeTab === "admin" ? "page" : undefined}
                    onClick={() => setActiveTab("admin")}
                    onMouseEnter={() => prefetchTab("admin")}
                    onFocus={() => prefetchTab("admin")}
                    className={`flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-full px-3 sm:px-3.5 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D5C4B] ${
                      activeTab === "admin"
                        ? "bg-[#0D5C4B] text-white"
                        : "border border-[#0D5C4B]/25 bg-[#0D5C4B]/10 text-[#0D5C4B] hover:bg-[#0D5C4B]/15"
                    }`}
                  >
                    <Shield className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="hidden min-[440px]:inline">Admin</span>
                  </button>
                )}

                {(!authEnabled || authUser?.role === "admin") && (
                  <button
                    type="button"
                    aria-label="Hosting & Cost"
                    aria-current={activeTab === "architecture" ? "page" : undefined}
                    onClick={() => setActiveTab("architecture")}
                    onMouseEnter={() => prefetchTab("architecture")}
                    onFocus={() => prefetchTab("architecture")}
                    className={`flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-full px-3 sm:px-3.5 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D5C4B] ${
                      activeTab === "architecture"
                        ? "bg-[#181613] text-white"
                        : "border border-[#181613]/10 bg-white/80 text-[#524E46] hover:bg-white hover:text-[#181613]"
                    }`}
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="hidden sm:inline">Hosting & Cost</span>
                  </button>
                )}

                {authEnabled && authUser && (
                  <button
                    type="button"
                    aria-label={t("app.signOut")}
                    title={t("app.signOutWithEmail", { email: authUser.email })}
                    onClick={() => void handleSignOut()}
                    className="flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-full border border-[#181613]/10 bg-white/80 px-3 py-1.5 text-xs font-semibold text-[#524E46] hover:bg-white hover:text-[#181613] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D5C4B]"
                  >
                    <LogOut className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="hidden md:inline">{t("app.signOut")}</span>
                  </button>
                )}
              </div>
            </div>
          </header>

          {/* Main Workspace */}
          <main className="pwa-main relative z-10 mx-auto max-w-6xl pt-5 lg:pt-7">
            {!translationEnabled && (
              <div
                role="status"
                className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50/90 px-4 py-3 text-sm text-amber-950"
              >
                <div className="flex items-start gap-2.5">
                  <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#B45309]" aria-hidden="true" />
                  <span>
                    {authUser?.role === "admin" ? (
                      <>
                        <strong className="font-semibold">
                          {t("app.banner.pausedAdminTitle")}
                        </strong>{" "}
                        {t("app.banner.pausedAdminBody")}
                      </>
                    ) : (
                      <>
                        <strong className="font-semibold">
                          {t("app.banner.pausedUserTitle")}
                        </strong>{" "}
                        {t("app.banner.pausedUserBody")}
                      </>
                    )}
                  </span>
                </div>
                {authUser?.role === "admin" && activeTab !== "admin" && (
                  <button
                    type="button"
                    onClick={() => setActiveTab("admin")}
                    className="rounded-xl bg-[#0D5C4B] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0A4A3C]"
                  >
                    {t("app.banner.openAdmin")}
                  </button>
                )}
              </div>
            )}

            {apiKeyConfigured === false && !bannerDismissed && (
              <div
                role="status"
                className="mb-5 flex items-start justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50/90 px-4 py-3 text-sm text-amber-950"
              >
                <div className="flex items-start gap-2.5">
                  <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#B45309]" aria-hidden="true" />
                  <span>
                    {authUser?.role === "admin" ? (
                      <>
                        <strong className="font-semibold">
                          {t("app.banner.keyNeededAdminTitle")}
                        </strong>{" "}
                        {t("app.banner.keyNeededAdminBefore")}{" "}
                        <button
                          type="button"
                          onClick={() => setActiveTab("admin")}
                          className="font-semibold underline underline-offset-2 hover:text-[#0D5C4B]"
                        >
                          {t("app.banner.keyNeededAdminLink")}
                        </button>{" "}
                        {t("app.banner.keyNeededAdminAfter")}
                      </>
                    ) : authEnabled ? (
                      <>
                        <strong className="font-semibold">
                          {t("app.banner.setupInProgressTitle")}
                        </strong>{" "}
                        {t("app.banner.setupInProgressBody")}
                      </>
                    ) : (
                      <>
                        <strong className="font-semibold">
                          {t("app.banner.previewModeTitle")}
                        </strong>{" "}
                        {t("app.banner.previewModeBody")}
                      </>
                    )}
                  </span>
                </div>
                <button
                  type="button"
                  aria-label={t("app.banner.dismissNotice")}
                  onClick={() => setBannerDismissed(true)}
                  className="rounded-lg p-1 text-amber-900/70 hover:bg-amber-100 hover:text-amber-950"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            )}

            {storageWarning && (
              <div
                role="status"
                className="mb-5 flex items-start justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50/90 px-4 py-3 text-sm text-amber-950"
              >
                <div className="flex items-start gap-2.5">
                  <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#B45309]" aria-hidden="true" />
                  <span>{t("app.banner.storageFull")}</span>
                </div>
                <button
                  type="button"
                  aria-label={t("app.banner.dismissStorageNotice")}
                  onClick={() => setStorageWarning(null)}
                  className="rounded-lg p-1 text-amber-900/70 hover:bg-amber-100 hover:text-amber-950"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            )}

            <AnimatePresence mode="wait">
              <m.div
                key={activeTab}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
              >
                {activeTab === "live" && (
                  <LiveInterpreterView
                    direction={direction}
                    onSelectSource={handleSelectSource}
                    onSelectTarget={handleSelectTarget}
                    onSwap={handleSwap}
                    onSaveSession={handleSaveSession}
                    onOpenDirectText={handleOpenDirectText}
                    onOpenMicCheck={handleOpenMicCheck}
                  />
                )}

                {activeTab !== "live" && (
                  <Suspense fallback={<TabLoadingFallback />}>
                    {activeTab === "rooms" && (
                      <GroupRoomView
                        initialRoomCode={initialRoomCode}
                        onSaveSession={handleSaveSession}
                        onRoomFieldChange={handleRoomFieldChange}
                      />
                    )}

                    {activeTab === "text" && (
                      <DirectTextView
                        direction={direction}
                        onSelectSource={handleSelectSource}
                        onSelectTarget={handleSelectTarget}
                        onSwap={handleSwap}
                        onSaveSession={handleSaveSession}
                      />
                    )}

                    {activeTab === "sessions" && (
                      <SessionsView
                        sessions={sessions}
                        onDeleteSession={handleDeleteSession}
                        onStartNewLive={handleStartNewLive}
                      />
                    )}

                    {activeTab === "architecture" && <ArchitectureAdvisorView />}

                    {activeTab === "admin" && authUser?.role === "admin" && (
                      <AdminPanelView
                        currentUser={authUser}
                        onSettingsChanged={handleAdminSettingsChanged}
                      />
                    )}

                    {activeTab === "miccheck" && (
                      <MicCheckView
                        initialSourceLang={direction.source}
                        onBack={handleCloseMicCheck}
                      />
                    )}
                  </Suspense>
                )}
              </m.div>
            </AnimatePresence>
          </main>

          {/* Mobile & Tablet Bottom Thumb Dock (Elder-friendly large touch targets) */}
          <nav
            aria-label={t("app.mobileNavAria")}
            className="pwa-dock fixed z-40 xl:hidden"
          >
            <div className="liquid-glass-dock mx-auto grid max-w-lg grid-cols-4 gap-1 rounded-2xl p-1.5">
              {PRIMARY_NAV.map((item) => {
                const Icon = item.icon;
                const isActive = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-nav-tab={item.id}
                    aria-current={isActive ? "page" : undefined}
                    onClick={() => setActiveTab(item.id)}
                    onMouseEnter={() => prefetchTab(item.id)}
                    onFocus={() => prefetchTab(item.id)}
                    className={`flex min-h-[54px] flex-col items-center justify-center gap-1 rounded-xl px-1.5 py-1.5 text-xs font-semibold leading-[1.35] text-center transition-colors ${
                      isActive
                        ? "bg-[#0D5C4B] text-white shadow-xs"
                        : "text-[#4A463F] hover:bg-[#EFECE4]/70"
                    }`}
                  >
                    <Icon className="h-5 w-5 shrink-0" aria-hidden="true" />
                    <span className="max-w-full break-words">
                      {t(item.mobileLabelKey)}
                    </span>
                  </button>
                );
              })}
            </div>
          </nav>
            </>
          )}
        </div>
      </MotionConfig>
    </LazyMotion>
  );
}
