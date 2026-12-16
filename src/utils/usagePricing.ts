export type UsageFeature =
  | "live_stream"
  | "live_turn"
  | "group_room"
  | "direct_text"
  | "tts";

export type UsageRange = "24h" | "7d" | "30d" | "all";

export interface UsageEventInput {
  userId: string | null;
  userEmail: string;
  userDisplayName: string;
  feature: UsageFeature;
  model: string;
  inputTokens: number;
  outputTokens: number;
  durationSeconds: number;
  estimatedCostUsd?: number;
  createdAt?: string;
}

export interface UsageEventRecord extends UsageEventInput {
  id: string;
  estimatedCostUsd: number;
  createdAt: string;
}

export interface UsageTotals {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  durationSeconds: number;
  estimatedCostUsd: number;
}

export interface UsageByUserRow extends UsageTotals {
  userId: string | null;
  email: string;
  displayName: string;
  lastUsedAt: string;
}

export interface UsageByModelRow extends UsageTotals {
  model: string;
}

export interface UsageByFeatureRow extends UsageTotals {
  feature: UsageFeature;
}

export interface UsageDailyPoint {
  date: string;
  requests: number;
  durationSeconds: number;
  estimatedCostUsd: number;
}

export interface UsageSummaryResponse {
  range: UsageRange;
  totals: UsageTotals;
  byUser: UsageByUserRow[];
  byModel: UsageByModelRow[];
  byFeature: UsageByFeatureRow[];
  daily: UsageDailyPoint[];
  recent: UsageEventRecord[];
}

export interface ModelPricingRate {
  inputPerMillionUsd: number;
  outputPerMillionUsd: number;
  /** Used when a live audio WebSocket stream does not report token counts. */
  fallbackPerMinuteUsd?: number;
}

/**
 * Transparent estimated USD rates per Gemini model.
 * Actual billed totals depend on your Google AI Studio tier (Free Tier = $0).
 */
export const MODEL_PRICING_USD: Record<string, ModelPricingRate> = {
  "gemini-4-hydrogen": {
    inputPerMillionUsd: 0.3,
    outputPerMillionUsd: 2.5,
  },
  "gemini-3.8-flash-lite-tts": {
    inputPerMillionUsd: 0.5,
    outputPerMillionUsd: 10.0,
  },
  "gemini-4-live-translate": {
    inputPerMillionUsd: 3.0,
    outputPerMillionUsd: 12.0,
    fallbackPerMinuteUsd: 0.015,
  },
  "gemini-4-live": {
    inputPerMillionUsd: 3.0,
    outputPerMillionUsd: 12.0,
    fallbackPerMinuteUsd: 0.015,
  },
};

const DEFAULT_MODEL_RATE: ModelPricingRate = {
  inputPerMillionUsd: 0.3,
  outputPerMillionUsd: 2.5,
  fallbackPerMinuteUsd: 0.01,
};

export const FEATURE_LABELS: Record<UsageFeature, string> = {
  live_turn: "Speak & Listen (Accuracy)",
  live_stream: "Speak & Listen (Instant Stream)",
  group_room: "Group Room",
  direct_text: "Write & Read (Text)",
  tts: "Read Aloud (TTS)",
};

export function normalizeUsageRange(raw: unknown): UsageRange {
  if (raw === "24h" || raw === "7d" || raw === "30d" || raw === "all") {
    return raw;
  }
  return "30d";
}

export function getUsageRangeCutoffIso(
  range: UsageRange,
  nowMs = Date.now()
): string | null {
  switch (range) {
    case "24h":
      return new Date(nowMs - 24 * 60 * 60 * 1000).toISOString();
    case "7d":
      return new Date(nowMs - 7 * 24 * 60 * 60 * 1000).toISOString();
    case "30d":
      return new Date(nowMs - 30 * 24 * 60 * 60 * 1000).toISOString();
    case "all":
      return null;
  }
}

export function estimateUsageCostUsd(params: {
  model: string;
  inputTokens: number;
  outputTokens: number;
  durationSeconds?: number;
}): number {
  const rate = MODEL_PRICING_USD[params.model] ?? DEFAULT_MODEL_RATE;
  const inTok = Math.max(0, Number.isFinite(params.inputTokens) ? params.inputTokens : 0);
  const outTok = Math.max(0, Number.isFinite(params.outputTokens) ? params.outputTokens : 0);
  const durSec = Math.max(
    0,
    Number.isFinite(params.durationSeconds ?? 0) ? (params.durationSeconds ?? 0) : 0
  );

  if (inTok > 0 || outTok > 0) {
    const cost =
      (inTok / 1_000_000) * rate.inputPerMillionUsd +
      (outTok / 1_000_000) * rate.outputPerMillionUsd;
    return Number(cost.toFixed(6));
  }

  if (durSec > 0 && rate.fallbackPerMinuteUsd) {
    const cost = (durSec / 60) * rate.fallbackPerMinuteUsd;
    return Number(cost.toFixed(6));
  }

  return 0;
}

export function formatUsd(amount: number): string {
  const safe = Number.isFinite(amount) && amount > 0 ? amount : 0;
  if (safe === 0) return "$0.00";
  if (safe < 0.01) return "<$0.01";
  if (safe < 1) return `$${safe.toFixed(3)}`;
  return `$${safe.toFixed(2)}`;
}

export function formatTokenCount(tokens: number): string {
  const safe = Math.max(0, Math.round(Number.isFinite(tokens) ? tokens : 0));
  if (safe >= 1_000_000) return `${(safe / 1_000_000).toFixed(2)}M`;
  if (safe >= 1_000) return `${(safe / 1_000).toFixed(1)}K`;
  return String(safe);
}

export function formatVoiceDuration(totalSeconds: number): string {
  const secs = Math.max(0, Math.round(Number.isFinite(totalSeconds) ? totalSeconds : 0));
  if (secs === 0) return "0m";
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const remSec = secs % 60;
  if (mins < 60) {
    return remSec > 0 ? `${mins}m ${remSec}s` : `${mins}m`;
  }
  const hrs = Math.floor(mins / 60);
  const remMin = mins % 60;
  return remMin > 0 ? `${hrs}h ${remMin}m` : `${hrs}h`;
}

export function aggregateUsageEvents(
  events: readonly UsageEventRecord[],
  range: UsageRange,
  nowMs = Date.now()
): UsageSummaryResponse {
  const cutoffIso = getUsageRangeCutoffIso(range, nowMs);
  const filtered = cutoffIso
    ? events.filter((e) => e.createdAt >= cutoffIso)
    : [...events];

  const totals: UsageTotals = {
    requests: 0,
    inputTokens: 0,
    outputTokens: 0,
    durationSeconds: 0,
    estimatedCostUsd: 0,
  };

  const userMap = new Map<string, UsageByUserRow>();
  const modelMap = new Map<string, UsageByModelRow>();
  const featureMap = new Map<UsageFeature, UsageByFeatureRow>();
  const dailyMap = new Map<string, UsageDailyPoint>();

  for (const ev of filtered) {
    totals.requests += 1;
    totals.inputTokens += ev.inputTokens;
    totals.outputTokens += ev.outputTokens;
    totals.durationSeconds += ev.durationSeconds;
    totals.estimatedCostUsd += ev.estimatedCostUsd;

    const userKey = ev.userId ?? `anon:${ev.userEmail}`;
    const existingUser = userMap.get(userKey);
    if (existingUser) {
      existingUser.requests += 1;
      existingUser.inputTokens += ev.inputTokens;
      existingUser.outputTokens += ev.outputTokens;
      existingUser.durationSeconds += ev.durationSeconds;
      existingUser.estimatedCostUsd += ev.estimatedCostUsd;
      if (ev.createdAt > existingUser.lastUsedAt) {
        existingUser.lastUsedAt = ev.createdAt;
        existingUser.displayName = ev.userDisplayName;
        existingUser.email = ev.userEmail;
      }
    } else {
      userMap.set(userKey, {
        userId: ev.userId,
        email: ev.userEmail,
        displayName: ev.userDisplayName,
        requests: 1,
        inputTokens: ev.inputTokens,
        outputTokens: ev.outputTokens,
        durationSeconds: ev.durationSeconds,
        estimatedCostUsd: ev.estimatedCostUsd,
        lastUsedAt: ev.createdAt,
      });
    }

    const existingModel = modelMap.get(ev.model);
    if (existingModel) {
      existingModel.requests += 1;
      existingModel.inputTokens += ev.inputTokens;
      existingModel.outputTokens += ev.outputTokens;
      existingModel.durationSeconds += ev.durationSeconds;
      existingModel.estimatedCostUsd += ev.estimatedCostUsd;
    } else {
      modelMap.set(ev.model, {
        model: ev.model,
        requests: 1,
        inputTokens: ev.inputTokens,
        outputTokens: ev.outputTokens,
        durationSeconds: ev.durationSeconds,
        estimatedCostUsd: ev.estimatedCostUsd,
      });
    }

    const existingFeature = featureMap.get(ev.feature);
    if (existingFeature) {
      existingFeature.requests += 1;
      existingFeature.inputTokens += ev.inputTokens;
      existingFeature.outputTokens += ev.outputTokens;
      existingFeature.durationSeconds += ev.durationSeconds;
      existingFeature.estimatedCostUsd += ev.estimatedCostUsd;
    } else {
      featureMap.set(ev.feature, {
        feature: ev.feature,
        requests: 1,
        inputTokens: ev.inputTokens,
        outputTokens: ev.outputTokens,
        durationSeconds: ev.durationSeconds,
        estimatedCostUsd: ev.estimatedCostUsd,
      });
    }

    const dayKey = ev.createdAt.slice(0, 10);
    const existingDay = dailyMap.get(dayKey);
    if (existingDay) {
      existingDay.requests += 1;
      existingDay.durationSeconds += ev.durationSeconds;
      existingDay.estimatedCostUsd += ev.estimatedCostUsd;
    } else {
      dailyMap.set(dayKey, {
        date: dayKey,
        requests: 1,
        durationSeconds: ev.durationSeconds,
        estimatedCostUsd: ev.estimatedCostUsd,
      });
    }
  }

  const roundCost = (n: number) => Number(n.toFixed(6));
  totals.estimatedCostUsd = roundCost(totals.estimatedCostUsd);

  const byUser = Array.from(userMap.values())
    .map((r) => ({ ...r, estimatedCostUsd: roundCost(r.estimatedCostUsd) }))
    .sort((a, b) => b.estimatedCostUsd - a.estimatedCostUsd || b.requests - a.requests);

  const byModel = Array.from(modelMap.values())
    .map((r) => ({ ...r, estimatedCostUsd: roundCost(r.estimatedCostUsd) }))
    .sort((a, b) => b.estimatedCostUsd - a.estimatedCostUsd || b.requests - a.requests);

  const byFeature = Array.from(featureMap.values())
    .map((r) => ({ ...r, estimatedCostUsd: roundCost(r.estimatedCostUsd) }))
    .sort((a, b) => b.requests - a.requests);

  const daily = Array.from(dailyMap.values())
    .map((r) => ({ ...r, estimatedCostUsd: roundCost(r.estimatedCostUsd) }))
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-14);

  const recent = [...filtered]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 20);

  return {
    range,
    totals,
    byUser,
    byModel,
    byFeature,
    daily,
    recent,
  };
}

function escapeCsvCell(value: string | number | null): string {
  const str = value === null ? "" : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildUsageCsv(summary: UsageSummaryResponse): string {
  const header = [
    "Account",
    "Display Name",
    "Requests",
    "Voice Seconds",
    "Input Tokens",
    "Output Tokens",
    "Estimated Cost (USD)",
    "Last Used (UTC)",
  ];
  const rows = summary.byUser.map((u) =>
    [
      u.email,
      u.displayName,
      u.requests,
      u.durationSeconds,
      u.inputTokens,
      u.outputTokens,
      u.estimatedCostUsd.toFixed(6),
      u.lastUsedAt,
    ]
      .map(escapeCsvCell)
      .join(",")
  );
  return [header.join(","), ...rows].join("\n");
}
