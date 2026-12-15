import {
  LANGUAGES,
  type LangCode,
  type TranslationDirection,
} from "../utils/languagePairs";
import type { TranscriptSegment } from "../utils/transcriptExport";
import { publishVoiceEnergy } from "../utils/voiceEnergy";
import { publishPlayback } from "../utils/playbackProgress";

/**
 * Unique marker used to verify this dev-only harness is completely absent
 * from production bundles (`dist/`).
 */
export const DEMO_HARNESS_MARKER = "__MMQ_DEV_DEMO_HARNESS_SENTINEL__";

export type DemoMode =
  | "idle"
  | "connecting"
  | "live"
  | "paused"
  | "translating"
  | "captions"
  | "speaking";

export type DemoConnectionState =
  | "idle"
  | "connecting"
  | "live"
  | "reconnecting"
  | "error";

export interface DemoOverrideState {
  marker: string;
  mode: DemoMode;
  status: DemoConnectionState;
  statusNote: string;
  isMicPaused: boolean;
  isTranslatingTurn: boolean;
  hasBufferedSpeech: boolean;
  elapsedSeconds: number;
  segments: TranscriptSegment[];
  liveInputDraft: string;
  liveOutputDraft: string;
  speakingSegmentId: string | null;
}

const VALID_DEMO_MODES = new Set<DemoMode>([
  "idle",
  "connecting",
  "live",
  "paused",
  "translating",
  "captions",
  "speaking",
]);

/**
 * Parallel fixture sentences across all four supported languages.
 * Entry 0 is the required greeting; entries 1–3 are realistic domain sentences
 * long enough to wrap to 2–3 lines on 390px mobile viewports.
 */
const FIXTURE_SENTENCES: Record<LangCode, readonly [string, string, string, string]> = {
  km: [
    "សួស្តី តើអ្នកសុខសប្បាយជាទេ?",
    "ទំនិញត្រជាក់របស់យើងបានឆ្លងកាត់ច្រកព្រំដែនរួចរាល់ហើយ ហើយនឹងមកដល់ឃ្លាំងនៅភ្នំពេញមុនម៉ោង ៤ រសៀលថ្ងៃនេះ។",
    "សូមពិសាថ្នាំនេះពីរដងក្នុងមួយថ្ងៃក្រោយពេលបាយ ពិសាទឹកក្តៅឧណ្ហៗឱ្យបានច្រើន ហើយត្រឡប់មកគ្លីនិកវិញនៅព្រឹកថ្ងៃសុក្រដើម្បីពិនិត្យតាមដាន។",
    "តើអ្នកអាចបញ្ជាក់វិក្កយបត្រ និងបញ្ជីវេចខ្ចប់ថ្មីមុនពេលយើងដាក់ទំនិញចូលកុងតឺន័រទីពីរនៅព្រឹកស្អែកបានទេ ដើម្បីឱ្យក្រុមគណនេយ្យបញ្ចប់ឯកសារ?",
  ],
  vi: [
    "Xin chào, bạn khỏe không?",
    "Lô hàng lạnh của chúng tôi đã thông quan tại cửa khẩu biên giới và sẽ đến kho Phnom Penh trước bốn giờ chiều nay.",
    "Vui lòng uống thuốc này hai lần mỗi ngày sau bữa ăn, uống nhiều nước ấm và quay lại phòng khám vào sáng thứ Sáu để tái khám.",
    "Bạn có thể xác nhận hóa đơn và bảng kê đóng gói mới trước khi chúng tôi xếp hàng lên container thứ hai vào sáng mai để bộ phận kế toán hoàn tất không?",
  ],
  zh: [
    "你好，你好吗？",
    "我们的冷链货物已经顺利通过边境口岸清关，预计将在今天下午四点之前抵达金边仓库。",
    "请每天饭后服用两次这种药，多喝温水，并在星期五上午回到诊所进行复查。",
    "明天上午装第二个货柜之前，您能确认一下更新后的发票和装箱单吗？这样财务团队就可以完成全部单据。",
  ],
  en: [
    "Hello, how are you?",
    "Our refrigerated shipment has already cleared the border checkpoint and will arrive at the Phnom Penh warehouse before four o'clock this afternoon.",
    "Please take this medicine twice a day after meals, drink plenty of warm water, and come back to the clinic on Friday morning for a follow-up check.",
    "Could you confirm the updated invoice and packing list before we load the second container tomorrow morning, so the accounting team can finalize everything?",
  ],
};

const GREETING_PHONETICS: Record<LangCode, string> = {
  km: "Suosdei, tae neak sok sabbay chea te?",
  vi: "Sin chao, ban kwe khong?",
  zh: "Nǐ hǎo, nǐ hǎo ma?",
  en: "heh-LOH, how ahr yoo",
};

const SEGMENT_OFFSETS = [12, 48, 106, 174] as const;

export function parseDemoMode(raw: string | null): DemoMode | null {
  if (!raw) return null;
  const normalized = raw.trim().toLowerCase() as DemoMode;
  return VALID_DEMO_MODES.has(normalized) ? normalized : null;
}

export function buildDemoSegments(direction: TranslationDirection): TranscriptSegment[] {
  const { source, target } = direction;
  const sourceLines = FIXTURE_SENTENCES[source];
  const targetLines = FIXTURE_SENTENCES[target];

  return sourceLines.map((sourceText, index) => ({
    id: `demo-${source}-${target}-${index + 1}`,
    offsetSeconds: SEGMENT_OFFSETS[index],
    sourceText,
    translatedText: targetLines[index],
    phoneticGuide: index === 0 ? GREETING_PHONETICS[target] : undefined,
    sourceLang: source,
    targetLang: target,
  }));
}

export function buildDemoState(
  mode: DemoMode,
  direction: TranslationDirection
): DemoOverrideState {
  const sourceMeta = LANGUAGES[direction.source];
  const targetMeta = LANGUAGES[direction.target];
  const allSegments = buildDemoSegments(direction);

  switch (mode) {
    case "idle":
      return {
        marker: DEMO_HARNESS_MARKER,
        mode,
        status: "idle",
        statusNote: "",
        isMicPaused: false,
        isTranslatingTurn: false,
        hasBufferedSpeech: false,
        elapsedSeconds: 0,
        segments: [],
        liveInputDraft: "",
        liveOutputDraft: "",
        speakingSegmentId: null,
      };

    case "connecting":
      return {
        marker: DEMO_HARNESS_MARKER,
        mode,
        status: "connecting",
        statusNote: "Turning on microphone...",
        isMicPaused: false,
        isTranslatingTurn: false,
        hasBufferedSpeech: false,
        elapsedSeconds: 0,
        segments: [],
        liveInputDraft: "",
        liveOutputDraft: "",
        speakingSegmentId: null,
      };

    case "live":
      return {
        marker: DEMO_HARNESS_MARKER,
        mode,
        status: "live",
        statusNote: `Listening in ${sourceMeta.name} — speak naturally and pause after each sentence.`,
        isMicPaused: false,
        isTranslatingTurn: false,
        hasBufferedSpeech: true,
        elapsedSeconds: 42,
        segments: [],
        liveInputDraft: "",
        liveOutputDraft: "",
        speakingSegmentId: null,
      };

    case "paused":
      return {
        marker: DEMO_HARNESS_MARKER,
        mode,
        status: "live",
        statusNote: "Microphone paused — tap Resume Mic when ready.",
        isMicPaused: true,
        isTranslatingTurn: false,
        hasBufferedSpeech: false,
        elapsedSeconds: 42,
        segments: [],
        liveInputDraft: "",
        liveOutputDraft: "",
        speakingSegmentId: null,
      };

    case "translating":
      return {
        marker: DEMO_HARNESS_MARKER,
        mode,
        status: "live",
        statusNote: `Translating into ${targetMeta.name}...`,
        isMicPaused: false,
        isTranslatingTurn: true,
        hasBufferedSpeech: false,
        elapsedSeconds: 65,
        segments: allSegments.slice(0, 1),
        liveInputDraft: "",
        liveOutputDraft: "",
        speakingSegmentId: null,
      };

    case "captions":
      return {
        marker: DEMO_HARNESS_MARKER,
        mode,
        status: "idle",
        statusNote: "",
        isMicPaused: false,
        isTranslatingTurn: false,
        hasBufferedSpeech: false,
        elapsedSeconds: 185,
        segments: allSegments,
        liveInputDraft: "",
        liveOutputDraft: "",
        speakingSegmentId: null,
      };

    case "speaking":
      return {
        marker: DEMO_HARNESS_MARKER,
        mode,
        status: "live",
        statusNote: `Speaking ${targetMeta.name} translation...`,
        isMicPaused: false,
        isTranslatingTurn: false,
        hasBufferedSpeech: false,
        elapsedSeconds: 185,
        segments: allSegments,
        liveInputDraft: "",
        liveOutputDraft: "",
        speakingSegmentId: allSegments[allSegments.length - 1]?.id ?? null,
      };
  }
}

export const DEMO_BAR_COUNT = 44;

function fillDemoWaveformLevels(
  out: number[],
  elapsedSec: number,
  energy: number
): void {
  const count = out.length;
  for (let i = 0; i < count; i++) {
    const pos = count > 1 ? i / (count - 1) : 0.5;
    const envelope = 0.45 + 0.55 * Math.sin(Math.PI * pos);
    const wave1 = 0.5 + 0.5 * Math.sin(pos * Math.PI * 5 - elapsedSec * 6.5);
    const wave2 = 0.5 + 0.5 * Math.sin(pos * Math.PI * 11 + elapsedSec * 4.2);
    const wave3 = 0.5 + 0.5 * Math.cos(pos * Math.PI * 17 - elapsedSec * 9.1);
    const raw =
      (0.12 + energy * 0.85) *
      envelope *
      (0.45 + 0.3 * wave1 + 0.15 * wave2 + 0.1 * wave3);
    out[i] = Math.min(0.96, Math.max(0.1, raw));
  }
}

/**
 * Simulates voice energy (0.1–0.8 sine at ~2 Hz) written directly to `--energy`
 * and 44 per-bar waveform levels delivered via callback without triggering React
 * re-renders. Respects `prefers-reduced-motion`.
 */
export function startDemoEnergySimulation(
  onLevels?: (levels: readonly number[]) => void
): () => void {
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const levels = new Array<number>(DEMO_BAR_COUNT).fill(0.1);

  if (reducedMotion) {
    publishVoiceEnergy(0.45);
    if (onLevels) {
      fillDemoWaveformLevels(levels, 0.25, 0.45);
      onLevels(levels);
    }
    return () => {
      publishVoiceEnergy(0);
    };
  }

  let rafId = 0;
  let lastWritten = -1;
  const startedAt = performance.now();

  const tick = (now: number) => {
    const elapsedSec = (now - startedAt) / 1000;
    const energy = 0.45 + 0.35 * Math.sin(2 * Math.PI * 2 * elapsedSec);
    if (Math.abs(energy - lastWritten) > 0.01) {
      publishVoiceEnergy(energy);
      lastWritten = energy;
    }
    if (onLevels) {
      fillDemoWaveformLevels(levels, elapsedSec, energy);
      onLevels(levels);
    }
    rafId = requestAnimationFrame(tick);
  };

  rafId = requestAnimationFrame(tick);

  return () => {
    cancelAnimationFrame(rafId);
    publishVoiceEnergy(0);
  };
}

/**
 * Simulates a 6-second spoken reply that loops, publishing playback progress
 * for one segment so the karaoke fill is reviewable without audio or an API key.
 */
export function startDemoPlaybackSimulation(segmentId: string): () => void {
  const DURATION_MS = 6000;
  const PAUSE_MS = 1200;
  const startedAt = performance.now();
  let rafId = 0;
  const tick = (now: number) => {
    const t = (now - startedAt) % (DURATION_MS + PAUSE_MS);
    if (t <= DURATION_MS) publishPlayback(segmentId, t / DURATION_MS, true);
    else publishPlayback(segmentId, 1, false);
    rafId = requestAnimationFrame(tick);
  };
  rafId = requestAnimationFrame(tick);
  return () => {
    cancelAnimationFrame(rafId);
    publishPlayback(segmentId, 1, false);
  };
}
