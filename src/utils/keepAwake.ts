export const DEFAULT_KEEP_AWAKE_INTERVAL_MS = 10 * 60 * 1000;
export const DEFAULT_KEEP_AWAKE_TIMEOUT_MS = 10_000;

export interface KeepAwakeLogger {
  log: (message: string) => void;
  error: (message: string) => void;
}

export interface KeepAwakeOptions {
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  intervalMs?: number;
  timeoutMs?: number;
  logger?: KeepAwakeLogger;
}

function unrefTimer(timer: unknown): void {
  if (
    typeof timer === "object" &&
    timer !== null &&
    "unref" in timer &&
    typeof (timer as { unref?: unknown }).unref === "function"
  ) {
    (timer as { unref: () => void }).unref();
  }
}

function resolveHealthUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return new URL("/api/health", parsed).toString();
  } catch {
    return null;
  }
}

function formatError(err: unknown): string {
  if (err instanceof Error) {
    return err.message || err.name;
  }
  return String(err);
}

export function startKeepAwake(options: KeepAwakeOptions = {}): () => void {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const intervalMs = options.intervalMs ?? DEFAULT_KEEP_AWAKE_INTERVAL_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_KEEP_AWAKE_TIMEOUT_MS;
  const logger = options.logger ?? console;

  const keepAwakeFlag = env.KEEP_AWAKE?.trim().toLowerCase();
  if (keepAwakeFlag === "false") {
    logger.log("[keep-awake] Disabled (KEEP_AWAKE=false).");
    return () => {};
  }

  const rawUrl = env.RENDER_EXTERNAL_URL?.trim() ?? "";
  if (!rawUrl) {
    logger.log("[keep-awake] Disabled (RENDER_EXTERNAL_URL is not set).");
    return () => {};
  }

  const targetUrl = resolveHealthUrl(rawUrl);
  if (!targetUrl) {
    logger.log("[keep-awake] Disabled (invalid RENDER_EXTERNAL_URL).");
    return () => {};
  }

  let stopped = false;
  let activeController: AbortController | null = null;
  let activeTimeout: ReturnType<typeof setTimeout> | null = null;

  const ping = async (): Promise<void> => {
    if (stopped || activeController) return;

    const controller = new AbortController();
    activeController = controller;
    let timedOut = false;

    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error(`Timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    unrefTimer(timeout);
    activeTimeout = timeout;

    try {
      const response = await fetchImpl(targetUrl, {
        method: "GET",
        signal: controller.signal,
      });
      if (response.body && typeof response.body.cancel === "function") {
        void response.body.cancel().catch(() => {});
      }
      if (!response.ok && !stopped) {
        logger.error(`[keep-awake] Ping failed: HTTP ${response.status}`);
      }
    } catch (err) {
      if (!stopped) {
        const reason = timedOut
          ? `timed out after ${timeoutMs}ms`
          : formatError(err);
        logger.error(`[keep-awake] Ping failed: ${reason}`);
      }
    } finally {
      clearTimeout(timeout);
      if (activeTimeout === timeout) {
        activeTimeout = null;
      }
      if (activeController === controller) {
        activeController = null;
      }
    }
  };

  const intervalTimer = setInterval(() => {
    void ping();
  }, intervalMs);
  unrefTimer(intervalTimer);

  logger.log(
    `[keep-awake] Enabled: pinging ${targetUrl} every ${Math.round(intervalMs / 1000)}s.`
  );

  return () => {
    if (stopped) return;
    stopped = true;
    clearInterval(intervalTimer);
    if (activeTimeout !== null) {
      clearTimeout(activeTimeout);
      activeTimeout = null;
    }
    if (activeController) {
      activeController.abort(new Error("Keep-awake stopped"));
      activeController = null;
    }
  };
}
