import { useEffect, useMemo, useState, type CSSProperties } from "react";
import {
  Mic,
  Users,
  Languages,
  BookOpen,
  SlidersHorizontal,
  Info,
  X,
} from "lucide-react";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import {
  selectPair,
  swapDirection,
  type LangCode,
  type PairId,
  type TranslationDirection,
} from "./utils/languagePairs";
import { LANGUAGE_THEME, directionColors } from "./utils/languageTheme";
import {
  SEED_SESSIONS,
  type TranslationSession,
} from "./utils/transcriptExport";
import { normalizeRoomCode } from "./utils/roomProtocol";
import { LiveInterpreterView } from "./components/LiveInterpreterView";
import { LanguageField } from "./components/LanguageField";
import { GroupRoomView } from "./components/GroupRoomView";
import { DirectTextView } from "./components/DirectTextView";
import { SessionsView } from "./components/SessionsView";
import { ArchitectureAdvisorView } from "./components/ArchitectureAdvisorView";

type ActiveTab = "live" | "rooms" | "text" | "sessions" | "architecture";

const STORAGE_KEY = "mmqtranslator_sessions_v1";
const LEGACY_STORAGE_KEY = "mekongbridge_sessions_v1";

const PRIMARY_NAV: {
  id: ActiveTab;
  label: string;
  mobileLabel: string;
  icon: typeof Mic;
}[] = [
  { id: "live", label: "Speak & Listen", mobileLabel: "Speak", icon: Mic },
  { id: "rooms", label: "Group Room", mobileLabel: "Room", icon: Users },
  { id: "text", label: "Write & Read", mobileLabel: "Write", icon: Languages },
  { id: "sessions", label: "Saved Notes", mobileLabel: "Saved", icon: BookOpen },
];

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

export default function App() {
  const initialRoomCode = useMemo(() => getInitialRoomCodeFromUrl(), []);
  const [activeTab, setActiveTab] = useState<ActiveTab>(
    initialRoomCode ? "rooms" : "live"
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
  const [bannerDismissed, setBannerDismissed] = useState(false);

  useEffect(() => {
    fetch("/api/health")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { apiKeyConfigured?: boolean } | null) => {
        if (data && typeof data.apiKeyConfigured === "boolean") {
          setApiKeyConfigured(data.apiKeyConfigured);
        }
      })
      .catch(() => {
        // Ignore transient health check failure on startup
      });
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(sessions));
    } catch {
      // Ignore storage quota issues
    }
  }, [sessions]);

  const handleSelectPair = (pairId: PairId) => {
    setDirection(selectPair(pairId));
  };

  const handleSwap = () => {
    setDirection((prev) => swapDirection(prev));
  };

  const handleSaveSession = (session: TranslationSession) => {
    setSessions((prev) => [session, ...prev]);
  };

  const handleDeleteSession = (id: string) => {
    setSessions((prev) => prev.filter((s) => s.id !== id));
  };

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
    <MotionConfig reducedMotion="user">
      <div
        style={languageThemeStyle}
        className="language-field-root pwa-shell isolate relative bg-[#F6F3EC] text-[#181613]"
      >
        <LanguageField />
        <div aria-hidden="true" className="page-grain" />

        {/* Floating Liquid-Glass Navigation Bar */}
        <header className="pwa-header sticky top-0 z-30">
          <div className="liquid-glass mx-auto flex max-w-6xl items-center justify-between gap-3 rounded-full px-3 py-2 sm:px-5">
            {/* Brand */}
            <button
              type="button"
              onClick={() => setActiveTab("live")}
              className="flex items-center gap-2.5 rounded-full py-1 pl-1 pr-2 text-left transition-opacity hover:opacity-85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D5C4B]"
            >
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#0D5C4B] text-white shadow-xs">
                <Languages className="h-4 w-4" aria-hidden="true" />
              </span>
              <span className="flex flex-col leading-none">
                <span className="font-display text-base font-bold tracking-tight text-[#181613]">
                  MMQTranslator
                </span>
                <span className="mt-0.5 text-[11px] font-medium text-[#635D54] hidden xl:inline">
                  Direct Voice Interpreter
                </span>
              </span>
            </button>

            {/* Desktop Pill Nav */}
            <nav
              aria-label="Primary navigation"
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
                    className={`relative flex min-h-[42px] items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D5C4B] ${
                      isActive
                        ? "text-white"
                        : "text-[#4A463F] hover:text-[#181613]"
                    }`}
                  >
                    {isActive && (
                      <motion.span
                        layoutId="nav-active-pill"
                        transition={{ type: "spring", stiffness: 420, damping: 34 }}
                        className="absolute inset-0 rounded-full bg-[#0D5C4B] shadow-xs"
                      />
                    )}
                    <Icon
                      className="relative z-10 h-4 w-4 shrink-0"
                      aria-hidden="true"
                    />
                    <span className="relative z-10">{item.label}</span>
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

            {/* Secondary Setup & Hosting Button */}
            <button
              type="button"
              aria-label="Hosting & Cost"
              aria-current={activeTab === "architecture" ? "page" : undefined}
              onClick={() => setActiveTab("architecture")}
              className={`flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-full px-3 sm:px-3.5 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D5C4B] ${
                activeTab === "architecture"
                  ? "bg-[#181613] text-white"
                  : "border border-[#181613]/10 bg-white/80 text-[#524E46] hover:bg-white hover:text-[#181613]"
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="hidden min-[360px]:inline">Hosting & Cost</span>
            </button>
          </div>
        </header>

        {/* Main Workspace */}
        <main className="pwa-main relative z-10 mx-auto max-w-6xl pt-5 lg:pt-7">
          {apiKeyConfigured === false && !bannerDismissed && (
            <div
              role="status"
              className="mb-5 flex items-start justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50/90 px-4 py-3 text-sm text-amber-950"
            >
              <div className="flex items-start gap-2.5">
                <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#B45309]" aria-hidden="true" />
                <span>
                  <strong className="font-semibold">Preview mode:</strong> The web app is running without a Gemini API key yet. Add{" "}
                  <code className="rounded bg-amber-100 px-1.5 py-0.5 font-mono text-xs">
                    GEMINI_API_KEY
                  </code>{" "}
                  in your host Environment settings when you are ready to translate.
                </span>
              </div>
              <button
                type="button"
                aria-label="Dismiss notice"
                onClick={() => setBannerDismissed(true)}
                className="rounded-lg p-1 text-amber-900/70 hover:bg-amber-100 hover:text-amber-950"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          )}

          <AnimatePresence mode="wait">
            <motion.div
              key={activeTab}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
            >
              {activeTab === "live" && (
                <LiveInterpreterView
                  direction={direction}
                  onSelectPair={handleSelectPair}
                  onSwap={handleSwap}
                  onSaveSession={handleSaveSession}
                  onOpenDirectText={() => setActiveTab("text")}
                />
              )}

              {activeTab === "rooms" && (
                <GroupRoomView
                  initialRoomCode={initialRoomCode}
                  onSaveSession={handleSaveSession}
                  onRoomFieldChange={setRoomFieldOverride}
                />
              )}

              {activeTab === "text" && (
                <DirectTextView
                  direction={direction}
                  onSelectPair={handleSelectPair}
                  onSwap={handleSwap}
                  onSaveSession={handleSaveSession}
                />
              )}

              {activeTab === "sessions" && (
                <SessionsView
                  sessions={sessions}
                  onDeleteSession={handleDeleteSession}
                  onStartNewLive={() => setActiveTab("live")}
                />
              )}

              {activeTab === "architecture" && <ArchitectureAdvisorView />}
            </motion.div>
          </AnimatePresence>
        </main>

        {/* Mobile & Tablet Bottom Thumb Dock (Elder-friendly large touch targets) */}
        <nav
          aria-label="Mobile navigation"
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
                  aria-current={isActive ? "page" : undefined}
                  onClick={() => setActiveTab(item.id)}
                  className={`flex min-h-[54px] flex-col items-center justify-center gap-1 rounded-xl px-2 py-1.5 text-xs font-semibold transition-colors ${
                    isActive
                      ? "bg-[#0D5C4B] text-white shadow-xs"
                      : "text-[#4A463F] hover:bg-[#EFECE4]/70"
                  }`}
                >
                  <Icon className="h-5 w-5 shrink-0" aria-hidden="true" />
                  <span>{item.mobileLabel}</span>
                </button>
              );
            })}
          </div>
        </nav>
      </div>
    </MotionConfig>
  );
}
