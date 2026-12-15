import type { LangCode, PairId } from "./languagePairs";

export interface TranscriptSegment {
  id: string;
  offsetSeconds: number;
  sourceText: string;
  translatedText: string;
  sourceLang: LangCode;
  targetLang: LangCode;
  phoneticGuide?: string;
}

export interface TranslationSession {
  id: string;
  title: string;
  mode: "live" | "text";
  pairId: PairId;
  sourceLang: LangCode;
  targetLang: LangCode;
  createdAt: string;
  durationSeconds: number;
  segments: TranscriptSegment[];
  isSample?: boolean;
}

export function formatClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  return [hrs, mins, secs].map((n) => String(n).padStart(2, "0")).join(":");
}

export function formatSrtTime(totalSeconds: number): string {
  const safeMs = Math.max(0, Math.round(totalSeconds * 1000));
  const hrs = Math.floor(safeMs / 3600000);
  const mins = Math.floor((safeMs % 3600000) / 60000);
  const secs = Math.floor((safeMs % 60000) / 1000);
  const ms = safeMs % 1000;
  return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
}

export function exportSessionToTxt(session: TranslationSession): string {
  const header = [
    `Session: ${session.title}`,
    `Mode: ${session.mode === "live" ? "Live Speech Translation" : "Direct Text Translation"}`,
    `Direction: ${session.sourceLang.toUpperCase()} -> ${session.targetLang.toUpperCase()}`,
    `Duration: ${formatClock(session.durationSeconds)}`,
    `Date: ${session.createdAt}`,
    "---",
  ].join("\n");

  const body = session.segments
    .map(
      (seg) =>
        `[${formatClock(seg.offsetSeconds)}] (${seg.sourceLang.toUpperCase()}) ${seg.sourceText}\n` +
        `[${formatClock(seg.offsetSeconds)}] (${seg.targetLang.toUpperCase()}) ${seg.translatedText}`
    )
    .join("\n\n");

  return `${header}\n\n${body}\n`;
}

export function exportSessionToSrt(session: TranslationSession): string {
  let prevEnd = 0;
  return session.segments
    .map((seg, idx) => {
      const start = Math.max(seg.offsetSeconds, prevEnd);
      const next = session.segments[idx + 1]?.offsetSeconds;
      const candidateEnd =
        next !== undefined && next > start ? Math.min(next - 0.1, start + 6) : start + 5;
      const end = Math.max(start + 0.5, candidateEnd);
      prevEnd = end;
      return [
        String(idx + 1),
        `${formatSrtTime(start)} --> ${formatSrtTime(end)}`,
        seg.sourceText,
        seg.translatedText,
      ].join("\n");
    })
    .join("\n\n");
}

export function calculateMonthlyUsageHours(
  sessions: TranslationSession[],
  includeSamples = false
): number {
  const totalSeconds = sessions
    .filter((s) => (includeSamples ? true : !s.isSample))
    .reduce((acc, s) => acc + Math.max(0, s.durationSeconds), 0);
  return Number((totalSeconds / 3600).toFixed(2));
}

export const SEED_SESSIONS: TranslationSession[] = [
  {
    id: "sample-bavet-logistics",
    title: "Bavet–Moc Bai Customs & Cold-Chain Dispatch",
    mode: "live",
    pairId: "km-vi",
    sourceLang: "km",
    targetLang: "vi",
    createdAt: "2026-12-12T09:15:00Z",
    durationSeconds: 1845,
    isSample: true,
    segments: [
      {
        id: "seg-1",
        offsetSeconds: 12,
        sourceLang: "km",
        targetLang: "vi",
        sourceText: "ឡានដឹកទំនិញត្រជាក់លេខ ៣ បានឆ្លងកាត់ច្រកបាវិតហើយ កំពុងធ្វើដំណើរទៅភ្នំពេញ។",
        translatedText: "Xe tải lạnh số 3 đã qua cửa khẩu Bavet và đang trên đường đến Phnom Penh.",
      },
      {
        id: "seg-2",
        offsetSeconds: 48,
        sourceLang: "vi",
        targetLang: "km",
        sourceText: "Đã nhận thông tin. Kho Phnom Penh sẽ mở cổng số 2 lúc 14 giờ để kiểm tra nhiệt độ.",
        translatedText: "បានទទួលព័ត៌មានហើយ។ ឃ្លាំងភ្នំពេញនឹងបើកច្រកលេខ ២ នៅម៉ោង ២ រសៀល ដើម្បីត្រួតពិនិត្យសីតុណ្ហភាព។",
      },
      {
        id: "seg-3",
        offsetSeconds: 115,
        sourceLang: "km",
        targetLang: "vi",
        sourceText: "សូមផ្ញើវិក្កយបត្រ និងបញ្ជីវេចខ្ចប់ចុងក្រោយមកក្រុមគណនេយ្យមុនម៉ោង ៥ ល្ងាច។",
        translatedText: "Vui lòng gửi hóa đơn và phiếu đóng gói cuối cùng cho bộ phận kế toán trước 5 giờ chiều.",
      },
    ],
  },
  {
    id: "sample-shv-factory",
    title: "Sihanoukville Assembly Line QC Review",
    mode: "live",
    pairId: "km-zh",
    sourceLang: "zh",
    targetLang: "km",
    createdAt: "2026-12-10T14:30:00Z",
    durationSeconds: 2610,
    isSample: true,
    segments: [
      {
        id: "seg-4",
        offsetSeconds: 18,
        sourceLang: "zh",
        targetLang: "km",
        sourceText: "请确认今天下午三点前完成所有包装箱的条码抽检。",
        translatedText: "សូមបញ្ជាក់ថាការត្រួតពិនិត្យបាកូដលើប្រអប់វេចខ្ចប់ទាំងអស់នឹងបញ្ចប់មុនម៉ោង ៣ រសៀលថ្ងៃនេះ។",
      },
      {
        id: "seg-5",
        offsetSeconds: 74,
        sourceLang: "km",
        targetLang: "zh",
        sourceText: "ក្រុមត្រួតពិនិត្យគុណភាពបានពិនិត្យរួច ៨០ ភាគរយហើយ គ្មានកំហុសទេ។",
        translatedText: "质检团队已经完成了80%的抽检，目前没有发现异常。",
      },
    ],
  },
];
