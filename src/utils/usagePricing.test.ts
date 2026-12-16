import test from "node:test";
import assert from "node:assert/strict";
import {
  aggregateUsageEvents,
  buildUsageCsv,
  estimateUsageCostUsd,
  formatTokenCount,
  formatUsd,
  formatVoiceDuration,
  type UsageEventRecord,
} from "./usagePricing";

test("estimateUsageCostUsd calculates token-based and live-duration fallback costs", () => {
  const hydrogenCost = estimateUsageCostUsd({
    model: "gemini-4-hydrogen",
    inputTokens: 1_000_000,
    outputTokens: 1_000_000,
  });
  assert.equal(hydrogenCost, 2.8);

  const ttsCost = estimateUsageCostUsd({
    model: "gemini-3.8-flash-lite-tts",
    inputTokens: 100_000,
    outputTokens: 100_000,
  });
  assert.equal(ttsCost, 1.05);

  // Live stream fallback when token counts are 0 uses per-minute audio estimate
  const liveFallback = estimateUsageCostUsd({
    model: "gemini-4-live-translate",
    inputTokens: 0,
    outputTokens: 0,
    durationSeconds: 120,
  });
  assert.equal(liveFallback, 0.03);
});

test("format helpers produce clean human-readable USD, tokens, and durations", () => {
  assert.equal(formatUsd(0), "$0.00");
  assert.equal(formatUsd(0.002), "<$0.01");
  assert.equal(formatUsd(0.145), "$0.145");
  assert.equal(formatUsd(4.25), "$4.25");

  assert.equal(formatTokenCount(850), "850");
  assert.equal(formatTokenCount(14_250), "14.3K");
  assert.equal(formatTokenCount(1_500_000), "1.50M");

  assert.equal(formatVoiceDuration(0), "0m");
  assert.equal(formatVoiceDuration(42), "42s");
  assert.equal(formatVoiceDuration(185), "3m 5s");
  assert.equal(formatVoiceDuration(3720), "1h 2m");
});

test("aggregateUsageEvents filters by range, groups by user/model/feature/day, and exports CSV", () => {
  const now = Date.parse("2026-12-16T12:00:00.000Z");
  const events: UsageEventRecord[] = [
    {
      id: "u1",
      userId: "usr_admin",
      userEmail: "gladtidingsstudents2026@gmail.com",
      userDisplayName: "Admin",
      feature: "live_turn",
      model: "gemini-4-hydrogen",
      inputTokens: 10_000,
      outputTokens: 2_000,
      durationSeconds: 30,
      estimatedCostUsd: 0.008,
      createdAt: "2026-12-16T10:00:00.000Z",
    },
    {
      id: "u2",
      userId: "usr_s1",
      userEmail: "student01",
      userDisplayName: "Sokha",
      feature: "live_stream",
      model: "gemini-4-live-translate",
      inputTokens: 0,
      outputTokens: 0,
      durationSeconds: 120,
      estimatedCostUsd: 0.03,
      createdAt: "2026-12-15T09:00:00.000Z",
    },
    {
      id: "u3",
      userId: "usr_s1",
      userEmail: "student01",
      userDisplayName: "Sokha",
      feature: "direct_text",
      model: "gemini-4-hydrogen",
      inputTokens: 1_000,
      outputTokens: 500,
      durationSeconds: 0,
      estimatedCostUsd: 0.00155,
      createdAt: "2026-11-01T09:00:00.000Z", // Older than 30d
    },
  ];

  const summary30d = aggregateUsageEvents(events, "30d", now);
  assert.equal(summary30d.totals.requests, 2);
  assert.equal(summary30d.totals.durationSeconds, 150);
  assert.equal(summary30d.totals.estimatedCostUsd, 0.038);
  assert.equal(summary30d.byUser.length, 2);
  assert.equal(summary30d.byUser[0].email, "student01"); // Highest estimated cost first
  assert.equal(summary30d.byModel.length, 2);
  assert.equal(summary30d.daily.length, 2);

  const summary24h = aggregateUsageEvents(events, "24h", now);
  assert.equal(summary24h.totals.requests, 1);
  assert.equal(summary24h.byUser[0].email, "gladtidingsstudents2026@gmail.com");

  const summaryAll = aggregateUsageEvents(events, "all", now);
  assert.equal(summaryAll.totals.requests, 3);

  const csv = buildUsageCsv(summary30d);
  assert.match(csv, /^Account,Display Name,Requests,Voice Seconds/);
  assert.match(csv, /student01,Sokha,1,120/);
});
