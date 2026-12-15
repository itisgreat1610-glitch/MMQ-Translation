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
    <div className="mx-auto w-full max-w-6xl space-y-6 p-5 lg:p-6">
      {/* Interactive Workload Sliders & Executive Summary */}
      <section
        aria-label="Workload estimator"
        className="rounded-xl border border-slate-200 bg-white p-5"
      >
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              Hosting, Cloudflare & Translation API Architecture
            </h2>
            <p className="mt-1 max-w-2xl text-sm text-slate-600">
              Tailored for Khmer ↔ Vietnamese, Khmer ↔ English, Khmer ↔ Chinese, and Chinese ↔ English live sessions up to 1 hour long. Adjust your expected workload below to recalculate hosting and API totals.
            </p>
          </div>
          <div className="shrink-0 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-right">
            <p className="text-xs text-slate-500">
              Recommended stack estimate
            </p>
            <p
              data-testid="recommended-total-cost"
              className="mt-0.5 font-mono text-2xl font-semibold tabular-nums text-[#0F766E]"
            >
              ${combinedRecommended.toFixed(2)}
              <span className="text-xs font-normal text-slate-500"> / mo</span>
            </p>
            <p className="mt-0.5 text-xs text-slate-500">
              Cloud Run (${topHost.monthlyCostUsd.toFixed(2)}) + Gemini Live (${topApi.totalMonthlyCostUsd.toFixed(2)})
            </p>
          </div>
        </div>

        <div className="mt-6 grid grid-cols-1 gap-5 border-t border-slate-100 pt-5 md:grid-cols-3">
          <div>
            <div className="flex items-center justify-between text-xs">
              <label
                htmlFor="hours-per-month"
                className="font-medium text-slate-700"
              >
                Live translation hours / month
              </label>
              <span className="font-mono font-semibold tabular-nums text-slate-900">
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
              className="mt-2 w-full accent-[#0F766E]"
            />
            <div className="mt-1 flex justify-between font-mono text-[11px] text-slate-400">
              <span>2 hrs</span>
              <span>10 hrs (default)</span>
              <span>100 hrs</span>
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between text-xs">
              <label
                htmlFor="max-session-minutes"
                className="font-medium text-slate-700"
              >
                Max session length
              </label>
              <span className="font-mono font-semibold tabular-nums text-slate-900">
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
              className="mt-2 w-full accent-[#0F766E]"
            />
            <div className="mt-1 flex justify-between font-mono text-[11px] text-slate-400">
              <span>10 min</span>
              <span>60 min (1 hr)</span>
              <span>120 min</span>
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between text-xs">
              <label
                htmlFor="concurrent-sessions"
                className="font-medium text-slate-700"
              >
                Concurrent live rooms
              </label>
              <span className="font-mono font-semibold tabular-nums text-slate-900">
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
              className="mt-2 w-full accent-[#0F766E]"
            />
            <div className="mt-1 flex justify-between font-mono text-[11px] text-slate-400">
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
        className="rounded-xl border border-slate-200 bg-white p-5"
      >
        <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
          <div>
            <p className="text-xs font-medium text-[#D97706]">
              Cloudflare Check · {cloudflare.tierRequired}
            </p>
            <h3 className="mt-1 text-base font-semibold text-slate-900">
              {cloudflare.headline}
            </h3>
          </div>
          <div className="shrink-0 font-mono text-sm font-semibold tabular-nums text-slate-900">
            Est. ${cloudflare.monthlyCostUsd.toFixed(2)} / mo
          </div>
        </div>

        <p className="mt-3 text-sm leading-relaxed text-slate-600">
          {cloudflare.explanation}
        </p>

        <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3">
          <p className="text-xs font-medium text-slate-500">
            Required Cloudflare topology for {scenario.maxSessionMinutes}-minute WebSockets
          </p>
          <p className="mt-1 font-mono text-xs text-slate-800">
            {cloudflare.architecturePattern}
          </p>
        </div>

        <ul className="mt-4 grid grid-cols-1 gap-2.5 md:grid-cols-2">
          {cloudflare.checklist.map((item) => (
            <li
              key={item}
              className="flex items-start gap-2 text-xs leading-relaxed text-slate-700"
            >
              <AlertTriangle
                className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#D97706]"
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
        className="rounded-xl border border-slate-200 bg-white"
      >
        <div className="border-b border-slate-100 px-5 py-4">
          <h3 className="text-base font-semibold text-slate-900">
            Hosting Platform Recommendation
          </h3>
          <p className="mt-0.5 text-xs text-slate-500">
            Evaluated for 60-minute continuous WebSocket audio relays serving Cambodia, Vietnam, and regional users.
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="px-5 py-3">Platform</th>
                <th className="px-4 py-3">Best Region</th>
                <th className="px-4 py-3">Verdict</th>
                <th className="px-4 py-3 text-right">Max WebSocket</th>
                <th className="px-5 py-3 text-right">Est. Monthly Cost</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {hostingOptions.map((host) => (
                <tr
                  key={host.id}
                  className={
                    host.verdict === "Recommended"
                      ? "bg-[#0F766E]/[0.03]"
                      : "hover:bg-slate-50/60"
                  }
                >
                  <td className="px-5 py-4 align-top">
                    <p className="font-semibold text-slate-900">{host.name}</p>
                    <p className="mt-0.5 text-xs text-slate-500">
                      {host.coldStartNote}
                    </p>
                    <ul className="mt-2 space-y-1 text-xs text-slate-600">
                      {host.strengths.slice(0, 2).map((s) => (
                        <li key={s}>+ {s}</li>
                      ))}
                      {host.caveats.slice(0, 1).map((c) => (
                        <li key={c} className="text-slate-500">
                          − {c}
                        </li>
                      ))}
                    </ul>
                  </td>
                  <td className="px-4 py-4 align-top font-mono text-xs text-slate-700">
                    {host.regionRecommendation}
                  </td>
                  <td className="px-4 py-4 align-top">
                    <span
                      className={`inline-flex items-center gap-1.5 text-xs font-medium ${
                        host.verdict === "Recommended"
                          ? "text-[#16A34A]"
                          : host.verdict === "Not suitable for WebSocket relay"
                            ? "text-[#DC2626]"
                            : "text-[#D97706]"
                      }`}
                    >
                      {host.verdict === "Recommended" ? (
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      ) : host.verdict === "Not suitable for WebSocket relay" ? (
                        <XCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      ) : (
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      )}
                      {host.verdict}
                    </span>
                  </td>
                  <td className="px-4 py-4 text-right align-top font-mono text-xs tabular-nums text-slate-700">
                    {host.supportsDirectWs
                      ? `${host.maxWsDurationMinutes} min`
                      : "Unsupported"}
                  </td>
                  <td className="px-5 py-4 text-right align-top font-mono text-sm font-semibold tabular-nums text-slate-900">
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
        className="rounded-xl border border-slate-200 bg-white"
      >
        <div className="border-b border-slate-100 px-5 py-4">
          <h3 className="text-base font-semibold text-slate-900">
            Translation API Recommendation (Khmer, Vietnamese, Chinese, English)
          </h3>
          <p className="mt-0.5 text-xs text-slate-500">
            Khmer (km) spoken accuracy and single-hop speech-to-speech latency are the primary bottlenecks across providers.
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="px-5 py-3">Translation API</th>
                <th className="px-4 py-3">Khmer Support</th>
                <th className="px-4 py-3">End-to-End Latency</th>
                <th className="px-4 py-3 text-right">Live Audio Cost</th>
                <th className="px-5 py-3 text-right">Est. Monthly Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {apiOptions.map((api) => (
                <tr
                  key={api.id}
                  className={
                    api.recommended
                      ? "bg-[#0F766E]/[0.03]"
                      : "hover:bg-slate-50/60"
                  }
                >
                  <td className="px-5 py-4 align-top">
                    <div className="flex items-center gap-2">
                      <p className="font-semibold text-slate-900">{api.name}</p>
                      {api.recommended && (
                        <span className="text-xs font-medium text-[#16A34A]">
                          · Recommended
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-xs text-slate-500">
                      {api.architecture}
                    </p>
                    <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
                      {api.notes}
                    </p>
                  </td>
                  <td className="px-4 py-4 align-top">
                    <span
                      className={`text-xs font-medium ${
                        api.khmerSupport === "Native Speech + Text"
                          ? "text-[#16A34A]"
                          : api.khmerSupport === "Unsupported"
                            ? "text-[#DC2626]"
                            : "text-slate-700"
                      }`}
                    >
                      {api.khmerSupport}
                    </span>
                  </td>
                  <td className="px-4 py-4 align-top font-mono text-xs tabular-nums text-slate-700">
                    {api.estimatedLatencyMs}
                  </td>
                  <td className="px-4 py-4 text-right align-top font-mono text-xs tabular-nums text-slate-700">
                    ${api.monthlyAudioCostUsd.toFixed(2)}
                  </td>
                  <td className="px-5 py-4 text-right align-top font-mono text-sm font-semibold tabular-nums text-slate-900">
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
