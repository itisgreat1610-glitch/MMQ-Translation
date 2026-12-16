import { useMemo, useState } from "react";
import { Download, Search, Trash2 } from "lucide-react";
import { LANGUAGE_PAIRS, type PairId } from "../utils/languagePairs";
import {
  exportSessionToSrt,
  exportSessionToTxt,
  formatClock,
  type TranslationSession,
} from "../utils/transcriptExport";
import { useI18n } from "../i18n/context";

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
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function SessionsView({
  sessions,
  onDeleteSession,
  onStartNewLive,
}: SessionsViewProps) {
  const { t, tLang, localeTag } = useI18n();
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
    <div className="space-y-6">
      {/* Filter & Search Bar */}
      <div className="surface-card flex flex-col gap-4 rounded-3xl px-6 py-4 xl:flex-row xl:items-center xl:justify-between">
        <div
          role="group"
          aria-label={t("saved.filterAria")}
          className="flex max-w-full flex-wrap items-center gap-1.5 rounded-2xl bg-[#F6F3EC] p-1"
        >
          <button
            type="button"
            aria-pressed={pairFilter === "all"}
            onClick={() => setPairFilter("all")}
            className={`min-h-[44px] max-w-full rounded-xl px-4 py-1.5 text-sm font-semibold transition-colors ${
              pairFilter === "all"
                ? "bg-white text-[#181613] shadow-xs"
                : "text-[#524E46] hover:text-[#181613]"
            }`}
          >
            {t("saved.allNotes")}
          </button>
          {LANGUAGE_PAIRS.map((p) => (
            <button
              key={p.id}
              type="button"
              aria-pressed={pairFilter === p.id}
              onClick={() => setPairFilter(p.id)}
              className={`min-h-[44px] max-w-full rounded-xl px-3.5 py-1.5 text-sm font-semibold transition-colors ${
                pairFilter === p.id
                  ? "bg-white text-[#181613] shadow-xs"
                  : "text-[#524E46] hover:text-[#181613]"
              }`}
            >
              {tLang(p.langA)} ↔ {tLang(p.langB)}
            </button>
          ))}
        </div>

        <div className="relative w-full xl:w-72">
          <Search
            className="pointer-events-none absolute top-1/2 left-4 h-4 w-4 -translate-y-1/2 text-[#635D54]"
            aria-hidden="true"
          />
          <input
            type="search"
            aria-label={t("saved.searchAria")}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t("saved.searchPlaceholder")}
            className="min-h-[46px] w-full rounded-2xl border border-[#181613]/15 bg-[#FAF8F4] py-2 pr-4 pl-10 text-base text-[#181613] placeholder:text-[#6E685E] focus:border-[#0D5C4B] focus:bg-white focus:outline-none"
          />
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="surface-card flex flex-col items-center justify-center rounded-3xl px-6 py-16 text-center">
          <p className="font-editorial text-2xl text-[#181613]">
            {t("saved.emptyTitle")}
          </p>
          <p className="mt-2 max-w-md text-base text-[#524E46]">
            {t("saved.emptyBody")}
          </p>
          <button
            type="button"
            onClick={onStartNewLive}
            className="mt-6 min-h-[52px] rounded-2xl bg-[#0D5C4B] px-6 py-3 text-base font-semibold text-white transition-colors hover:bg-[#094538]"
          >
            {t("saved.openSpeakBtn")}
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Session List */}
          <div className="surface-card h-fit min-w-0 rounded-3xl overflow-hidden lg:col-span-5">
            <div className="border-b border-[#181613]/[0.07] px-6 py-4">
              <h2 className="text-base font-bold text-[#181613]">
                {t("saved.listTitle", { count: filtered.length })}
              </h2>
            </div>
            <ul className="divide-y divide-[#181613]/[0.06]">
              {filtered.map((session) => {
                const isSelected = activeSession?.id === session.id;
                return (
                  <li key={session.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedId(session.id)}
                      className={`w-full px-6 py-4 text-left transition-colors focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-[#0D5C4B] ${
                        isSelected
                          ? "bg-[#E8F3EF]/60 border-l-4 border-l-[#0D5C4B]"
                          : "hover:bg-[#FAF8F4]"
                      }`}
                    >
                      <p className="text-base font-semibold text-[#181613]">
                        {session.title}
                      </p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-sm text-[#524E46]">
                        <span>
                          {tLang(session.sourceLang)} →{" "}
                          {tLang(session.targetLang)}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          {session.mode === "live"
                            ? formatClock(session.durationSeconds)
                            : t("saved.modeText")}
                        </span>
                        {session.isSample && (
                          <span className="rounded-full bg-[#F6F3EC] px-2.5 py-0.5 text-xs font-medium text-[#635D54]">
                            {t("saved.exampleBadge")}
                          </span>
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
            <div className="surface-card min-w-0 rounded-3xl overflow-hidden lg:col-span-7">
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#181613]/[0.07] px-6 py-5">
                <div>
                  <h3 className="font-editorial text-2xl text-[#181613] sm:text-3xl">
                    {activeSession.title}
                  </h3>
                  <p className="mt-1.5 text-sm text-[#524E46]">
                    {tLang(activeSession.sourceLang)} →{" "}
                    {tLang(activeSession.targetLang)} ·{" "}
                    {new Date(activeSession.createdAt).toLocaleDateString(
                      localeTag,
                      { year: "numeric", month: "short", day: "numeric" }
                    )}{" "}
                    ·{" "}
                    <span className="font-mono tabular-nums">
                      {activeSession.mode === "live"
                        ? formatClock(activeSession.durationSeconds)
                        : t("saved.modeTextNote")}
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
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#181613]/12 bg-white px-3.5 py-2 text-sm font-semibold text-[#181613] hover:bg-[#F6F3EC]"
                  >
                    <Download className="h-4 w-4 shrink-0 text-[#0D5C4B]" aria-hidden="true" />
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
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#181613]/12 bg-white px-3.5 py-2 text-sm font-semibold text-[#181613] hover:bg-[#F6F3EC]"
                  >
                    <Download className="h-4 w-4 shrink-0 text-[#0D5C4B]" aria-hidden="true" />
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
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#181613]/12 bg-white px-3.5 py-2 text-sm font-semibold text-[#181613] hover:bg-[#F6F3EC]"
                  >
                    <Download className="h-4 w-4 shrink-0 text-[#0D5C4B]" aria-hidden="true" />
                    JSON
                  </button>
                  <button
                    type="button"
                    aria-label={t("saved.deleteAria", { title: activeSession.title })}
                    onClick={() => onDeleteSession(activeSession.id)}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-red-200 bg-red-50/60 px-3.5 py-2 text-sm font-semibold text-[#C92A2A] hover:bg-red-100/70"
                  >
                    <Trash2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{t("saved.delete")}</span>
                  </button>
                </div>
              </div>

              <div className="divide-y divide-[#181613]/[0.06]">
                {activeSession.segments.map((seg) => (
                  <div key={seg.id} className="space-y-3 p-6">
                    <div className="flex items-center gap-2 text-sm text-[#635D54]">
                      <span className="font-mono tabular-nums">
                        {formatClock(seg.offsetSeconds)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {tLang(seg.sourceLang)} →{" "}
                        {tLang(seg.targetLang)}
                      </span>
                    </div>
                    <p className="break-words text-lg leading-relaxed text-[#3A3731]">
                      {seg.sourceText}
                    </p>
                    <p className="break-words rounded-2xl bg-[#FAF8F4] p-4 text-xl font-semibold leading-relaxed text-[#181613] border border-[#0D5C4B]/10">
                      {seg.translatedText}
                    </p>
                    {seg.phoneticGuide && (
                      <p className="text-sm text-[#524E46]">
                        {t("saved.pronunciationPrefix")} {seg.phoneticGuide}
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
