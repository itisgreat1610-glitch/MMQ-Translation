import { useMemo, useState } from "react";
import { CheckCircle2, AlertTriangle, XCircle } from "lucide-react";
import {
  DEFAULT_SCENARIO,
  calculateHostingOptions,
  calculateTranslationApis,
  evaluateCloudflare,
  type UsageScenario,
} from "../utils/costCalculator";

export function ArchitectureAdvisorView() {
  const [scenario, setScenario] = useState<UsageScenario>(DEFAULT_SCENARIO);

  const cloudflare = useMemo(() => evaluateCloudflare(scenario), [scenario]);
  const hostingOptions = useMemo(
    () => calculateHostingOptions(scenario),
    [scenario]
  );
  const apiOptions = useMemo(
    () => calculateTranslationApis(scenario),
    [scenario]
  );

  const topHost = hostingOptions[0];
  const topApi = apiOptions[0];
  const combinedRecommended = Number(
    (topHost.monthlyCostUsd + topApi.totalMonthlyCostUsd).toFixed(2)
  );

  return (
    <div className="space-y-6">
      {/* Interactive Workload Sliders & Executive Summary */}
      <section
        aria-label="Workload estimator"
        className="surface-card rounded-3xl p-6 sm:p-7"
      >
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div>
            <h1 className="font-editorial text-3xl text-[#181613] sm:text-4xl">
              Hosting, Cloudflare &amp; Translation API Cost
            </h1>
            <p className="mt-2 max-w-2xl text-base leading-relaxed text-[#524E46]">
              Tailored for Khmer ↔ Vietnamese, Khmer ↔ English, Khmer ↔ Chinese, and Chinese ↔ English live sessions up to 1 hour long.
            </p>
          </div>
          <div className="shrink-0 rounded-2xl border border-[#0D5C4B]/15 bg-[#FAF8F4] px-5 py-4 text-left lg:text-right">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#635D54]">
              Recommended stack estimate
            </p>
            <p
              data-testid="recommended-total-cost"
              className="mt-1 font-mono text-3xl font-semibold tabular-nums text-[#0D5C4B]"
            >
              ${combinedRecommended.toFixed(2)}
              <span className="text-sm font-normal text-[#524E46]"> / mo</span>
            </p>
            <p className="mt-1 text-xs text-[#524E46]">
              Cloud Run (${topHost.monthlyCostUsd.toFixed(2)}) + Gemini Live (${topApi.totalMonthlyCostUsd.toFixed(2)})
            </p>
          </div>
        </div>

        <div className="mt-6 grid grid-cols-1 gap-5 border-t border-[#181613]/[0.07] pt-5 lg:grid-cols-3">
          <div>
            <div className="flex items-center justify-between gap-2 text-sm">
              <label
                htmlFor="hours-per-month"
                className="font-semibold text-[#181613]"
              >
                Live translation hours / month
              </label>
              <span className="shrink-0 font-mono font-semibold tabular-nums text-[#0D5C4B]">
                {scenario.hoursPerMonth} hrs
              </span>
            </div>
            <input
              id="hours-per-month"
              type="range"
              min={2}
              max={100}
              step={2}
              value={scenario.hoursPerMonth}
              onChange={(e) =>
                setScenario((s) => ({
                  ...s,
                  hoursPerMonth: Number(e.target.value),
                }))
              }
              className="mt-2.5 w-full accent-[#0D5C4B]"
            />
            <div className="mt-1 flex justify-between font-mono text-xs text-[#635D54]">
              <span>2 hrs</span>
              <span>10 hrs (rec.)</span>
              <span>100 hrs</span>
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between gap-2 text-sm">
              <label
                htmlFor="max-session-minutes"
                className="font-semibold text-[#181613]"
              >
                Max session length
              </label>
              <span className="shrink-0 font-mono font-semibold tabular-nums text-[#0D5C4B]">
                {scenario.maxSessionMinutes} min
              </span>
            </div>
            <input
              id="max-session-minutes"
              type="range"
              min={10}
              max={120}
              step={5}
              value={scenario.maxSessionMinutes}
              onChange={(e) =>
                setScenario((s) => ({
                  ...s,
                  maxSessionMinutes: Number(e.target.value),
                }))
              }
              className="mt-2.5 w-full accent-[#0D5C4B]"
            />
            <div className="mt-1 flex justify-between font-mono text-xs text-[#635D54]">
              <span>10 min</span>
              <span>60 min</span>
              <span>120 min</span>
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between gap-2 text-sm">
              <label
                htmlFor="concurrent-sessions"
                className="font-semibold text-[#181613]"
              >
                Concurrent live rooms
              </label>
              <span className="shrink-0 font-mono font-semibold tabular-nums text-[#0D5C4B]">
                {scenario.concurrentSessions}
              </span>
            </div>
            <input
              id="concurrent-sessions"
              type="range"
              min={1}
              max={10}
              step={1}
              value={scenario.concurrentSessions}
              onChange={(e) =>
                setScenario((s) => ({
                  ...s,
                  concurrentSessions: Number(e.target.value),
                }))
              }
              className="mt-2.5 w-full accent-[#0D5C4B]"
            />
            <div className="mt-1 flex justify-between font-mono text-xs text-[#635D54]">
              <span>1 room</span>
              <span>5 rooms</span>
              <span>10 rooms</span>
            </div>
          </div>
        </div>
      </section>

      {/* Dedicated Cloudflare Assessment */}
      <section
        aria-label="Cloudflare suitability check"
        className="surface-card rounded-3xl p-6 sm:p-7"
      >
        <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-[#B45309]">
              Cloudflare Check · {cloudflare.tierRequired}
            </p>
            <h2 className="mt-1 text-xl font-bold text-[#181613]">
              {cloudflare.headline}
            </h2>
          </div>
          <div className="shrink-0 font-mono text-base font-semibold tabular-nums text-[#181613]">
            Est. ${cloudflare.monthlyCostUsd.toFixed(2)} / mo
          </div>
        </div>

        <p className="mt-3 text-base leading-relaxed text-[#524E46]">
          {cloudflare.explanation}
        </p>

        <div className="mt-4 rounded-2xl border border-[#181613]/[0.07] bg-[#FAF8F4] px-4 py-3.5">
          <p className="text-xs font-semibold uppercase tracking-wider text-[#787268]">
            Required Cloudflare topology for {scenario.maxSessionMinutes}-minute WebSockets
          </p>
          <p className="mt-1 font-mono text-xs text-[#181613]">
            {cloudflare.architecturePattern}
          </p>
        </div>

        <ul className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
          {cloudflare.checklist.map((item) => (
            <li
              key={item}
              className="flex items-start gap-2.5 text-sm leading-relaxed text-[#3A3731]"
            >
              <AlertTriangle
                className="mt-0.5 h-4 w-4 shrink-0 text-[#B45309]"
                aria-hidden="true"
              />
              <span>{item}</span>
            </li>
          ))}
        </ul>
      </section>

      {/* Hosting Platform Comparison */}
      <section
        aria-label="Hosting platform comparison"
        className="surface-card rounded-3xl overflow-hidden"
      >
        <div className="border-b border-[#181613]/[0.07] px-6 py-5">
          <h2 className="text-xl font-bold text-[#181613]">
            Hosting Platform Comparison
          </h2>
          <p className="mt-1 text-sm text-[#524E46]">
            Evaluated for 60-minute continuous WebSocket audio relays serving Cambodia, Vietnam, and regional users.
          </p>
          <p className="mt-1.5 text-xs font-medium text-[#635D54] lg:hidden">
            Swipe table horizontally to compare all columns →
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-[#181613]/[0.07] bg-[#FAF8F4] text-xs font-semibold uppercase tracking-wider text-[#787268]">
                <th className="px-6 py-3.5">Platform</th>
                <th className="px-4 py-3.5">Best Region</th>
                <th className="px-4 py-3.5">Verdict</th>
                <th className="px-4 py-3.5 text-right">Max WebSocket</th>
                <th className="px-6 py-3.5 text-right">Est. Monthly Cost</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#181613]/[0.06]">
              {hostingOptions.map((host) => (
                <tr
                  key={host.id}
                  className={
                    host.verdict === "Recommended"
                      ? "bg-[#E8F3EF]/35"
                      : "hover:bg-[#FAF8F4]"
                  }
                >
                  <td className="px-6 py-4 align-top">
                    <p className="text-base font-bold text-[#181613]">{host.name}</p>
                    <p className="mt-0.5 text-sm text-[#524E46]">
                      {host.coldStartNote}
                    </p>
                    <ul className="mt-2 space-y-1 text-xs text-[#524E46]">
                      {host.strengths.slice(0, 2).map((s) => (
                        <li key={s}>+ {s}</li>
                      ))}
                      {host.caveats.slice(0, 1).map((c) => (
                        <li key={c} className="text-[#787268]">
                          − {c}
                        </li>
                      ))}
                    </ul>
                  </td>
                  <td className="px-4 py-4 align-top font-mono text-xs text-[#3A3731]">
                    {host.regionRecommendation}
                  </td>
                  <td className="px-4 py-4 align-top">
                    <span
                      className={`inline-flex items-center gap-1.5 text-sm font-semibold ${
                        host.verdict === "Recommended"
                          ? "text-[#0D5C4B]"
                          : host.verdict === "Not suitable for WebSocket relay"
                            ? "text-[#C92A2A]"
                            : "text-[#B45309]"
                      }`}
                    >
                      {host.verdict === "Recommended" ? (
                        <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                      ) : host.verdict === "Not suitable for WebSocket relay" ? (
                        <XCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                      ) : (
                        <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                      )}
                      {host.verdict}
                    </span>
                  </td>
                  <td className="px-4 py-4 text-right align-top font-mono text-xs tabular-nums text-[#3A3731]">
                    {host.supportsDirectWs
                      ? `${host.maxWsDurationMinutes} min`
                      : "Unsupported"}
                  </td>
                  <td className="px-6 py-4 text-right align-top font-mono text-base font-semibold tabular-nums text-[#181613]">
                    ${host.monthlyCostUsd.toFixed(2)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Translation API Comparison */}
      <section
        aria-label="Translation API comparison"
        className="surface-card rounded-3xl overflow-hidden"
      >
        <div className="border-b border-[#181613]/[0.07] px-6 py-5">
          <h2 className="text-xl font-bold text-[#181613]">
            Translation API Comparison (Khmer, Vietnamese, Chinese, English)
          </h2>
          <p className="mt-1 text-sm text-[#524E46]">
            Khmer (km) spoken accuracy and single-hop speech-to-speech latency are the primary bottlenecks across providers.
          </p>
          <p className="mt-1.5 text-xs font-medium text-[#635D54] lg:hidden">
            Swipe table horizontally to compare all columns →
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-[#181613]/[0.07] bg-[#FAF8F4] text-xs font-semibold uppercase tracking-wider text-[#787268]">
                <th className="px-6 py-3.5">Translation API</th>
                <th className="px-4 py-3.5">Khmer Support</th>
                <th className="px-4 py-3.5">End-to-End Latency</th>
                <th className="px-4 py-3.5 text-right">Live Audio Cost</th>
                <th className="px-6 py-3.5 text-right">Est. Monthly Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#181613]/[0.06]">
              {apiOptions.map((api) => (
                <tr
                  key={api.id}
                  className={
                    api.recommended
                      ? "bg-[#E8F3EF]/35"
                      : "hover:bg-[#FAF8F4]"
                  }
                >
                  <td className="px-6 py-4 align-top">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-base font-bold text-[#181613]">{api.name}</p>
                      {api.recommended && (
                        <span className="rounded-full bg-[#E8F3EF] px-2.5 py-0.5 text-xs font-semibold text-[#0D5C4B]">
                          Recommended
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-xs font-medium text-[#787268]">
                      {api.architecture}
                    </p>
                    <p className="mt-1.5 text-sm leading-relaxed text-[#524E46]">
                      {api.notes}
                    </p>
                  </td>
                  <td className="px-4 py-4 align-top">
                    <span
                      className={`text-sm font-semibold ${
                        api.khmerSupport === "Native Speech + Text"
                          ? "text-[#0D5C4B]"
                          : api.khmerSupport === "Unsupported"
                            ? "text-[#C92A2A]"
                            : "text-[#3A3731]"
                      }`}
                    >
                      {api.khmerSupport}
                    </span>
                  </td>
                  <td className="px-4 py-4 align-top font-mono text-xs tabular-nums text-[#3A3731]">
                    {api.estimatedLatencyMs}
                  </td>
                  <td className="px-4 py-4 text-right align-top font-mono text-xs tabular-nums text-[#3A3731]">
                    ${api.monthlyAudioCostUsd.toFixed(2)}
                  </td>
                  <td className="px-6 py-4 text-right align-top font-mono text-base font-semibold tabular-nums text-[#181613]">
                    ${api.totalMonthlyCostUsd.toFixed(2)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
