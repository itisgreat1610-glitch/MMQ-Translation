import { useMemo, useState } from "react";
import { Download, Search, Trash2 } from "lucide-react";
import { LANGUAGE_PAIRS, LANGUAGES, type PairId } from "../utils/languagePairs";
import {
  exportSessionToSrt,
  exportSessionToTxt,
  formatClock,
  type TranslationSession,
} from "../utils/transcriptExport";

interface SessionsViewProps {
  sessions: TranslationSession[];
  onDeleteSession: (id: string) => void;
  onStartNewLive: () => void;
}

function triggerDownload(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function SessionsView({
  sessions,
  onDeleteSession,
  onStartNewLive,
}: SessionsViewProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [pairFilter, setPairFilter] = useState<"all" | PairId>("all");
  const [selectedId, setSelectedId] = useState<string | null>(
    sessions[0]?.id ?? null
  );

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return sessions.filter((s) => {
      if (pairFilter !== "all" && s.pairId !== pairFilter) return false;
      if (!q) return true;
      if (s.title.toLowerCase().includes(q)) return true;
      return s.segments.some(
        (seg) =>
          seg.sourceText.toLowerCase().includes(q) ||
          seg.translatedText.toLowerCase().includes(q)
      );
    });
  }, [sessions, searchQuery, pairFilter]);

  const activeSession =
    filtered.find((s) => s.id === selectedId) ?? filtered[0] ?? null;

  return (
    <div className="mx-auto w-full max-w-6xl space-y-5 p-5 lg:p-6">
      {/* Filter & Search Bar */}
      <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white px-5 py-4 lg:flex-row lg:items-center lg:justify-between">
        <div
          role="group"
          aria-label="Filter sessions by language pair"
          className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1"
        >
          <button
            type="button"
            aria-pressed={pairFilter === "all"}
            onClick={() => setPairFilter("all")}
            className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
              pairFilter === "all"
                ? "bg-white text-slate-900 shadow-xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            All Pairs
          </button>
          {LANGUAGE_PAIRS.map((p) => (
            <button
              key={p.id}
              type="button"
              aria-pressed={pairFilter === p.id}
              onClick={() => setPairFilter(p.id)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                pairFilter === p.id
                  ? "bg-white text-slate-900 shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="relative w-full lg:w-72">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400"
            aria-hidden="true"
          />
          <input
            type="search"
            aria-label="Search session transcripts"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search transcripts..."
            className="w-full rounded-lg border border-slate-200 bg-white py-2 pr-3 pl-9 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#0F766E] focus:outline-none"
          />
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-xl border border-slate-200 bg-white px-6 py-16 text-center">
          <p className="text-sm font-medium text-slate-900">
            No matching translation sessions
          </p>
          <p className="mt-1.5 max-w-md text-xs text-slate-500">
            Save a Live Interpreter session or Direct Text translation to review, search, and export bilingual transcripts here.
          </p>
          <button
            type="button"
            onClick={onStartNewLive}
            className="mt-5 rounded-lg bg-[#0F766E] px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-[#0D625B]"
          >
            Open Live Interpreter
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Session List */}
          <div className="rounded-xl border border-slate-200 bg-white lg:col-span-5">
            <div className="border-b border-slate-100 px-5 py-3">
              <h2 className="text-xs font-semibold text-slate-900">
                Saved Transcripts ({filtered.length})
              </h2>
            </div>
            <ul className="divide-y divide-slate-100">
              {filtered.map((session) => {
                const isSelected = activeSession?.id === session.id;
                return (
                  <li key={session.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedId(session.id)}
                      className={`w-full px-5 py-4 text-left transition-colors focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-[#0F766E] ${
                        isSelected ? "bg-slate-50" : "hover:bg-slate-50/60"
                      }`}
                    >
                      <p className="text-sm font-semibold text-slate-900">
                        {session.title}
                      </p>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                        <span>
                          {LANGUAGES[session.sourceLang].name} →{" "}
                          {LANGUAGES[session.targetLang].name}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          {session.mode === "live"
                            ? formatClock(session.durationSeconds)
                            : "Text"}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">
                          {session.segments.length}{" "}
                          {session.segments.length === 1 ? "segment" : "segments"}
                        </span>
                        {session.isSample && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>Sample</span>
                          </>
                        )}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>

          {/* Detail Reader */}
          {activeSession && (
            <div className="rounded-xl border border-slate-200 bg-white lg:col-span-7">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
                <div>
                  <h3 className="text-base font-semibold text-slate-900">
                    {activeSession.title}
                  </h3>
                  <p className="mt-1 text-xs text-slate-500">
                    {LANGUAGES[activeSession.sourceLang].name} →{" "}
                    {LANGUAGES[activeSession.targetLang].name} ·{" "}
                    {new Date(activeSession.createdAt).toLocaleDateString(
                      undefined,
                      { year: "numeric", month: "short", day: "numeric" }
                    )}{" "}
                    ·{" "}
                    <span className="font-mono tabular-nums">
                      {activeSession.mode === "live"
                        ? formatClock(activeSession.durationSeconds)
                        : "Direct text note"}
                    </span>
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      triggerDownload(
                        `${activeSession.id}.txt`,
                        exportSessionToTxt(activeSession),
                        "text/plain;charset=utf-8"
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 whitespace-nowrap hover:bg-slate-50"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    TXT
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      triggerDownload(
                        `${activeSession.id}.srt`,
                        exportSessionToSrt(activeSession),
                        "application/x-subrip;charset=utf-8"
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 whitespace-nowrap hover:bg-slate-50"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    SRT
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      triggerDownload(
                        `${activeSession.id}.json`,
                        JSON.stringify(activeSession, null, 2),
                        "application/json;charset=utf-8"
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 whitespace-nowrap hover:bg-slate-50"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    JSON
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete '${activeSession.title}'`}
                    onClick={() => onDeleteSession(activeSession.id)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-[#DC2626] whitespace-nowrap hover:bg-red-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Delete
                  </button>
                </div>
              </div>

              <div className="divide-y divide-slate-100">
                {activeSession.segments.map((seg) => (
                  <div key={seg.id} className="space-y-2 px-5 py-4">
                    <div className="flex items-center gap-2 text-xs text-slate-500">
                      <span className="font-mono tabular-nums">
                        {formatClock(seg.offsetSeconds)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {LANGUAGES[seg.sourceLang].name} →{" "}
                        {LANGUAGES[seg.targetLang].name}
                      </span>
                    </div>
                    <p className="text-sm leading-relaxed text-slate-700">
                      {seg.sourceText}
                    </p>
                    <p className="text-sm font-medium leading-relaxed text-slate-900">
                      {seg.translatedText}
                    </p>
                    {seg.phoneticGuide && (
                      <p className="text-xs text-slate-500">
                        Pronunciation: {seg.phoneticGuide}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
