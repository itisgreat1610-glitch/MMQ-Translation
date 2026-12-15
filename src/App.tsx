import { useEffect, useMemo, useState } from "react";
import {
  Mic,
  Users,
  Languages,
  FileText,
  Server,
  Menu,
  X,
} from "lucide-react";
import {
  LANGUAGES,
  selectPair,
  swapDirection,
  type PairId,
  type TranslationDirection,
} from "./utils/languagePairs";
import {
  SEED_SESSIONS,
  calculateMonthlyUsageHours,
  type TranslationSession,
} from "./utils/transcriptExport";
import { normalizeRoomCode } from "./utils/roomProtocol";
import { LiveInterpreterView } from "./components/LiveInterpreterView";
import { GroupRoomView } from "./components/GroupRoomView";
import { DirectTextView } from "./components/DirectTextView";
import { SessionsView } from "./components/SessionsView";
import { ArchitectureAdvisorView } from "./components/ArchitectureAdvisorView";

type ActiveTab = "live" | "rooms" | "text" | "sessions" | "architecture";

const STORAGE_KEY = "mekongbridge_sessions_v1";
const MONTHLY_BUDGET_HOURS = 10;

const NAV_ITEMS: {
  id: ActiveTab;
  label: string;
  breadcrumb: string;
  icon: typeof Mic;
}[] = [
  { id: "live", label: "Live Interpreter", breadcrumb: "Live Interpreter", icon: Mic },
  { id: "rooms", label: "Group Rooms", breadcrumb: "Group Rooms", icon: Users },
  { id: "text", label: "Direct Text", breadcrumb: "Direct Text", icon: Languages },
  { id: "sessions", label: "Sessions", breadcrumb: "Sessions", icon: FileText },
  {
    id: "architecture",
    label: "Hosting & API",
    breadcrumb: "Hosting & API",
    icon: Server,
  },
];

function loadInitialSessions(): TranslationSession[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return SEED_SESSIONS;
    const parsed = JSON.parse(raw) as TranslationSession[];
    return Array.isArray(parsed) ? parsed : SEED_SESSIONS;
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
  const [sessions, setSessions] = useState<TranslationSession[]>(loadInitialSessions);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(sessions));
    } catch {
      // Ignore storage quota issues
    }
  }, [sessions]);

  const recordedHours = useMemo(
    () => calculateMonthlyUsageHours(sessions, false),
    [sessions]
  );
  const usagePct = Math.min(100, (recordedHours / MONTHLY_BUDGET_HOURS) * 100);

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

  const activeNav = NAV_ITEMS.find((n) => n.id === activeTab) ?? NAV_ITEMS[0];

  const handlePrimaryTopAction = () => {
    if (activeTab === "live") {
      setActiveTab("rooms");
    } else {
      setActiveTab("live");
    }
  };

  return (
    <div className="flex min-h-screen bg-[#F8FAFC] text-[#0F172A]">
      {/* Desktop Sidebar */}
      <aside className="sticky top-0 hidden h-screen w-[252px] shrink-0 flex-col border-r border-slate-200 bg-white lg:flex">
        <div className="flex h-14 items-center border-b border-slate-200 px-5">
          <span className="font-display text-base font-bold tracking-tight text-slate-900 whitespace-nowrap">
            MMQ Translator
          </span>
        </div>

        <nav aria-label="Workspace navigation" className="flex-1 space-y-1 p-3">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={isActive ? "page" : undefined}
                onClick={() => setActiveTab(item.id)}
                className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E] ${
                  isActive
                    ? "bg-[#0F766E]/10 text-[#0F766E]"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{item.label}</span>
                {item.id === "sessions" && (
                  <span className="ml-auto font-mono text-xs tabular-nums text-slate-400">
                    {sessions.length}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Monthly Live Usage Meter */}
        <div className="border-t border-slate-200 p-4">
          <div className="flex items-baseline justify-between text-xs">
            <span className="font-medium text-slate-700">Monthly live quota</span>
            <span className="font-mono tabular-nums text-slate-600">
              {recordedHours.toFixed(2)} / {MONTHLY_BUDGET_HOURS}h
            </span>
          </div>
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
            <div
              className="h-full bg-[#0F766E]"
              style={{ width: `${usagePct}%` }}
            />
          </div>
          <p className="mt-2 text-[11px] leading-relaxed text-slate-500">
            4 direct pairs · 60 min max session · Noise reduction + Rooms
          </p>
        </div>
      </aside>

      {/* Mobile Navigation Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-900/35"
            aria-hidden="true"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-50 flex w-64 max-w-[80vw] flex-col bg-white shadow-xl">
            <div className="flex h-14 items-center justify-between border-b border-slate-200 px-5">
              <span className="font-display text-base font-bold tracking-tight text-slate-900">
                MMQ Translator
              </span>
              <button
                type="button"
                aria-label="Close navigation menu"
                onClick={() => setMobileMenuOpen(false)}
                className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <nav aria-label="Mobile navigation" className="flex-1 space-y-1 p-3">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const isActive = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-current={isActive ? "page" : undefined}
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors ${
                      isActive
                        ? "bg-[#0F766E]/10 text-[#0F766E]"
                        : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Bar Contract: Breadcrumb left, 1 primary action right */}
        <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-slate-200 bg-white px-5">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              aria-label="Open navigation menu"
              onClick={() => setMobileMenuOpen(true)}
              className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 hover:text-slate-900 lg:hidden"
            >
              <Menu className="h-4 w-4" aria-hidden="true" />
            </button>
            <div className="flex min-w-0 items-center gap-2 text-sm">
              <span className="hidden text-slate-400 sm:inline">Workspace</span>
              <span className="hidden text-slate-300 sm:inline" aria-hidden="true">
                /
              </span>
              <h1 className="truncate font-semibold text-slate-900">
                {activeNav.breadcrumb}
              </h1>
              {(activeTab === "live" || activeTab === "text") && (
                <>
                  <span className="hidden text-slate-300 md:inline" aria-hidden="true">
                    ·
                  </span>
                  <span className="hidden text-xs text-slate-500 md:inline whitespace-nowrap">
                    {LANGUAGES[direction.source].name} →{" "}
                    {LANGUAGES[direction.target].name}
                  </span>
                </>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={handlePrimaryTopAction}
            className="rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white whitespace-nowrap shrink-0 transition-colors hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
          >
            <span className="sm:hidden">
              {activeTab === "live" ? "Group Rooms" : "Live Studio"}
            </span>
            <span className="hidden sm:inline">
              {activeTab === "live" ? "Open Group Rooms" : "Open Live Interpreter"}
            </span>
          </button>
        </header>

        <main className="flex-1">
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
        </main>
      </div>
    </div>
  );
}
