export interface UsageScenario {
  hoursPerMonth: number;
  maxSessionMinutes: number;
  concurrentSessions: number;
  textCharsPerMonth: number;
}

export interface HostingOption {
  id: "cloud-run" | "cloudflare-do" | "fly-io" | "vercel";
  name: string;
  regionRecommendation: string;
  verdict: "Recommended" | "Viable with caveats" | "Good alternative" | "Not suitable for WebSocket relay";
  maxWsDurationMinutes: number;
  monthlyCostUsd: number;
  supportsDirectWs: boolean;
  coldStartNote: string;
  strengths: string[];
  caveats: string[];
}

export interface TranslationApiOption {
  id: "gemini-live" | "azure-speech" | "google-cloud-suite" | "openai-realtime" | "deepl";
  name: string;
  architecture: string;
  khmerSupport: "Native Speech + Text" | "Cascaded STT + MT + TTS" | "Partial / Lower accuracy" | "Unsupported";
  estimatedLatencyMs: string;
  monthlyAudioCostUsd: number;
  monthlyTextCostUsd: number;
  totalMonthlyCostUsd: number;
  recommended: boolean;
  notes: string;
}

export interface CloudflareAssessment {
  suitable: boolean;
  tierRequired: "Free Tier (Token Minting Only)" | "Workers Paid ($5/mo) + Durable Objects";
  monthlyCostUsd: number;
  headline: string;
  explanation: string;
  architecturePattern: string;
  checklist: string[];
}

export const DEFAULT_SCENARIO: UsageScenario = {
  hoursPerMonth: 10,
  maxSessionMinutes: 60,
  concurrentSessions: 1,
  textCharsPerMonth: 150000,
};

export function evaluateCloudflare(scenario: UsageScenario): CloudflareAssessment {
  const needsLongWs = scenario.maxSessionMinutes > 15;
  const totalMinutes = scenario.hoursPerMonth * 60 * scenario.concurrentSessions;
  const sessionCount = Math.max(
    1,
    Math.ceil(totalMinutes / Math.max(15, scenario.maxSessionMinutes))
  );
  // Cloudflare Workers Paid base is $5/mo; Durable Objects duration + requests for 10-50h/mo fit inside included allowance.
  const extraGbSeconds = Math.max(
    0,
    scenario.hoursPerMonth * scenario.concurrentSessions * 3600 * 0.128 - 400000
  );
  const doOverage = (extraGbSeconds / 1000000) * 12.5;
  const paidMonthly = Number((5 + doOverage).toFixed(2));

  if (!needsLongWs) {
    return {
      suitable: true,
      tierRequired: "Free Tier (Token Minting Only)",
      monthlyCostUsd: 0,
      headline: "Cloudflare Pages + Workers works well for short bursts",
      explanation:
        "For brief translation turns under 15 minutes, Cloudflare Workers can proxy HTTP calls or mint short-lived tokens on the Free Tier.",
      architecturePattern: "Cloudflare Pages (UI) -> Workers (API / Token) -> Translation API",
      checklist: [
        "Keep REST translation calls stateless inside Workers.",
        "Set client reconnect logic in case of edge node recycling.",
      ],
    };
  }

  return {
    suitable: true,
    tierRequired: "Workers Paid ($5/mo) + Durable Objects",
    monthlyCostUsd: paidMonthly,
    headline: `Yes, Cloudflare works for ${scenario.maxSessionMinutes}-minute sessions—only with Durable Objects or Ephemeral Tokens`,
    explanation: `Plain stateless Cloudflare Workers cannot reliably hold a continuous ${scenario.maxSessionMinutes}-minute audio WebSocket proxy. To run ${scenario.hoursPerMonth} hrs/month (~${sessionCount} sessions) cleanly on Cloudflare, pair Cloudflare Pages with either Durable Objects (WebSocket Hibernation API) on the $5/mo Paid plan, or use a Worker strictly to mint ephemeral tokens while streaming audio directly. Compared to Google Cloud Run (which gives native 60-minute WebSocket timeouts at $0/mo inside its free tier), Cloudflare adds extra WebSocket state-management complexity.`,
    architecturePattern:
      "Cloudflare Pages (React UI) -> Worker + Durable Object (Stateful WebSocket Relay) -> Gemini Live Translate",
    checklist: [
      "Do NOT use a plain stateless Worker to relay a 60-minute WebSocket—use a Durable Object with WebSocket Hibernation or switch the relay to Cloud Run.",
      "Implement automatic client-side session handover every 10–15 minutes to handle upstream Live API session limits seamlessly.",
      "Verify Southeast Asia routing (Phnom Penh / Ho Chi Minh City to Singapore SIN edge) for under 60ms audio RTT.",
      "Store API keys exclusively in Cloudflare Worker secrets via Wrangler instead of client environment variables.",
    ],
  };
}

export function calculateHostingOptions(scenario: UsageScenario): HostingOption[] {
  const totalSeconds = scenario.hoursPerMonth * 3600 * scenario.concurrentSessions;
  // Cloud Run free tier: 180,000 vCPU-seconds & 360,000 GiB-seconds/month
  const billableVcpuSec = Math.max(0, totalSeconds - 180000);
  const billableGibSec = Math.max(0, totalSeconds * 0.5 - 360000);
  const cloudRunCost = Number(
    (billableVcpuSec * 0.000024 + billableGibSec * 0.0000025).toFixed(2)
  );

  const cf = evaluateCloudflare(scenario);

  // Fly.io shared-cpu-1x 256MB costs ~$1.94/mo running continuously or ~$0.0027/hr auto-stop; practical minimum ~$2-$3 with IPv4/egress
  const flyCost = Number(
    Math.max(0.5, scenario.hoursPerMonth * scenario.concurrentSessions * 0.02 + 1.5).toFixed(2)
  );

  return [
    {
      id: "cloud-run",
      name: "Google Cloud Run (Node.js / Express)",
      regionRecommendation: "asia-southeast1 (Singapore)",
      verdict: "Recommended",
      maxWsDurationMinutes: 60,
      monthlyCostUsd: cloudRunCost,
      supportsDirectWs: true,
      coldStartNote: "~400ms scale-from-zero; zero idle billing between sessions",
      strengths: [
        "Native 60-minute WebSocket timeout (3,600s) matches 1-hour sessions exactly.",
        "180,000 vCPU-sec/month free tier covers up to 50 hrs/month of single-session streaming at $0/mo.",
        "Runs standard Express and WebSocket server with zero edge-runtime polyfills or Durable Object boilerplate.",
        "Singapore (asia-southeast1) sits ~25–45ms from Phnom Penh and Ho Chi Minh City.",
      ],
      caveats: [
        "Requires enabling session affinity when scaling beyond 1 concurrent container instance.",
        "Client still handles graceful reconnect if a session exceeds 60 minutes.",
      ],
    },
    {
      id: "cloudflare-do",
      name: "Cloudflare Pages + Workers + Durable Objects",
      regionRecommendation: "Global Edge (SIN / HKG / PNH)",
      verdict: "Viable with caveats",
      maxWsDurationMinutes: 60,
      monthlyCostUsd: cf.monthlyCostUsd,
      supportsDirectWs: true,
      coldStartNote: "<10ms edge isolate startup",
      strengths: [
        "Fastest static frontend delivery across Cambodia, Vietnam, and China borders.",
        "Predictable $5/mo Workers Paid flat floor covers 10–100+ hours of Durable Object WebSockets.",
        "Zero egress fees for static assets and transcripts.",
      ],
      caveats: [
        "Plain stateless Workers are NOT reliable for 60-minute WebSockets; Durable Objects are required.",
        "WebSocket binary/JSON relay inside Durable Objects requires custom heartbeat and reconnection glue.",
        "Free plan routes some Cambodia/Vietnam ISPs to distant PoPs during congestion.",
      ],
    },
    {
      id: "fly-io",
      name: "Fly.io Machines (Singapore)",
      regionRecommendation: "sin (Singapore)",
      verdict: "Good alternative",
      maxWsDurationMinutes: 240,
      monthlyCostUsd: flyCost,
      supportsDirectWs: true,
      coldStartNote: "~300ms auto-start microVM",
      strengths: [
        "True persistent Node.js microVMs with unlimited WebSocket duration (no 60-min hard cap).",
        "Simple Dockerfile deployment with auto-stop when idle.",
      ],
      caveats: [
        "No free tier for new accounts (pay-as-you-go billing card required).",
        "Slightly more ops management than Cloud Run.",
      ],
    },
    {
      id: "vercel",
      name: "Vercel Serverless",
      regionRecommendation: "sin1 (Singapore)",
      verdict: "Not suitable for WebSocket relay",
      maxWsDurationMinutes: 5,
      monthlyCostUsd: 0,
      supportsDirectWs: false,
      coldStartNote: "Serverless functions terminate after maxDuration (60s–300s)",
      strengths: [
        "Great for hosting the static React frontend if paired with a separate WebSocket backend.",
      ],
      caveats: [
        "Cannot host persistent 1-hour WebSocket servers.",
        "Would still require Cloud Run or Fly.io for the live audio relay.",
      ],
    },
  ];
}

export function calculateTranslationApis(
  scenario: UsageScenario
): TranslationApiOption[] {
  const audioMinutes = scenario.hoursPerMonth * 60 * scenario.concurrentSessions;
  const textMillionChars = scenario.textCharsPerMonth / 1_000_000;

  // Practical mid-range estimates for continuous bidirectional audio (input + output)
  const geminiAudio = Number((audioMinutes * 0.011).toFixed(2)); // ~$0.66/hr -> ~$6.60 for 10h
  const geminiText = Number((textMillionChars * 0.6).toFixed(2));

  const azureAudio = Number((scenario.hoursPerMonth * scenario.concurrentSessions * 2.1).toFixed(2)); // ~$1.00 STT/Translate + ~$1.10 neural TTS
  const azureText = Number((textMillionChars * 10.0).toFixed(2));

  const gcpAudio = Number((scenario.hoursPerMonth * scenario.concurrentSessions * 2.4).toFixed(2)); // Chirp 2 STT + Cloud Translate v3 + Neural TTS
  const gcpText = Number((textMillionChars * 20.0).toFixed(2));

  const openaiAudio = Number((audioMinutes * 0.30).toFixed(2)); // ~$18/hr for Realtime audio in/out
  const openaiText = Number((textMillionChars * 1.5).toFixed(2));

  return [
    {
      id: "gemini-live",
      name: "Gemini Live Translate + Gemini 4 Hydrogen",
      architecture: "Unified Speech-to-Speech WebSocket + Direct Text LLM",
      khmerSupport: "Native Speech + Text",
      estimatedLatencyMs: "450 – 850 ms",
      monthlyAudioCostUsd: geminiAudio,
      monthlyTextCostUsd: geminiText,
      totalMonthlyCostUsd: Number((geminiAudio + geminiText).toFixed(2)),
      recommended: true,
      notes:
        "Best fit for Khmer ↔ Vietnamese / English / Chinese. Handles speech-to-speech translation and bilingual transcription in a single low-latency WebSocket, supports custom domain glossaries, and costs under $10/mo at 10 hrs/mo.",
    },
    {
      id: "azure-speech",
      name: "Azure AI Speech Translation + Translator",
      architecture: "Cascaded STT -> Neural MT -> Neural TTS",
      khmerSupport: "Cascaded STT + MT + TTS",
      estimatedLatencyMs: "900 – 1,600 ms",
      monthlyAudioCostUsd: azureAudio,
      monthlyTextCostUsd: azureText,
      totalMonthlyCostUsd: Number((azureAudio + azureText).toFixed(2)),
      recommended: false,
      notes:
        "Solid enterprise alternative with official km-KH, vi-VN, zh-CN, and en-US speech models. Higher end-to-end latency than native speech-to-speech and ~3x the monthly cost.",
    },
    {
      id: "google-cloud-suite",
      name: "Google Cloud STT (Chirp 2) + Translate v3 + TTS",
      architecture: "3-Stage Modular Pipeline",
      khmerSupport: "Cascaded STT + MT + TTS",
      estimatedLatencyMs: "1,000 – 1,800 ms",
      monthlyAudioCostUsd: gcpAudio,
      monthlyTextCostUsd: gcpText,
      totalMonthlyCostUsd: Number((gcpAudio + gcpText).toFixed(2)),
      recommended: false,
      notes:
        "Strong Khmer text accuracy and phrase glossaries, but stitching three separate APIs increases code complexity, latency, and hourly cost.",
    },
    {
      id: "openai-realtime",
      name: "OpenAI Realtime API",
      architecture: "Unified Speech-to-Speech WebSocket",
      khmerSupport: "Partial / Lower accuracy",
      estimatedLatencyMs: "500 – 900 ms",
      monthlyAudioCostUsd: openaiAudio,
      monthlyTextCostUsd: openaiText,
      totalMonthlyCostUsd: Number((openaiAudio + openaiText).toFixed(2)),
      recommended: false,
      notes:
        "Strong for Chinese ↔ English, but significantly weaker on spoken Khmer dialects and ~20–25x more expensive per live hour.",
    },
    {
      id: "deepl",
      name: "DeepL API",
      architecture: "Text-only Neural MT",
      khmerSupport: "Unsupported",
      estimatedLatencyMs: "N/A (No Live Audio)",
      monthlyAudioCostUsd: 0,
      monthlyTextCostUsd: Number((5.49 + textMillionChars * 25).toFixed(2)),
      totalMonthlyCostUsd: Number((5.49 + textMillionChars * 25).toFixed(2)),
      recommended: false,
      notes:
        "Cannot be used for this app: DeepL does not support Khmer (km) and offers no real-time speech translation API.",
    },
  ];
}
