import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_KEEP_AWAKE_INTERVAL_MS,
  DEFAULT_KEEP_AWAKE_TIMEOUT_MS,
  startKeepAwake,
  type KeepAwakeLogger,
} from "./keepAwake";

function createTestLogger() {
  const logs: string[] = [];
  const errors: string[] = [];
  const logger: KeepAwakeLogger = {
    log: (msg) => logs.push(msg),
    error: (msg) => errors.push(msg),
  };
  return { logger, logs, errors };
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test("defaults use 10-minute interval and 10-second timeout", () => {
  assert.equal(DEFAULT_KEEP_AWAKE_INTERVAL_MS, 10 * 60 * 1000);
  assert.equal(DEFAULT_KEEP_AWAKE_TIMEOUT_MS, 10_000);
});

test("enabled: pings <RENDER_EXTERNAL_URL>/api/health via GET and logs only startup line on success", async () => {
  const { logger, logs, errors } = createTestLogger();
  const calls: Array<{ url: string; method?: string; hasSignal: boolean }> = [];

  let resolvePing: (() => void) | null = null;
  const firstPingDone = new Promise<void>((resolve) => {
    resolvePing = resolve;
  });

  const fakeFetch: typeof fetch = async (input, init) => {
    calls.push({
      url: String(input),
      method: init?.method,
      hasSignal: init?.signal instanceof AbortSignal,
    });
    resolvePing?.();
    resolvePing = null;
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  const stop = startKeepAwake({
    env: { RENDER_EXTERNAL_URL: "https://mmq-translator.onrender.com/" },
    fetchImpl: fakeFetch,
    intervalMs: 15,
    timeoutMs: 500,
    logger,
  });

  try {
    assert.equal(logs.length, 1);
    assert.match(logs[0], /enabled/i);
    assert.match(logs[0], /https:\/\/mmq-translator\.onrender\.com\/api\/health/);

    await firstPingDone;
    await wait(5);

    assert.ok(calls.length >= 1);
    assert.equal(calls[0].url, "https://mmq-translator.onrender.com/api/health");
    assert.equal(calls[0].method, "GET");
    assert.equal(calls[0].hasSignal, true);
    assert.equal(errors.length, 0);
    assert.equal(logs.length, 1);
  } finally {
    stop();
  }
});

test("disabled: does not ping when RENDER_EXTERNAL_URL is missing, invalid, or KEEP_AWAKE is false", async () => {
  const cases: Array<Record<string, string | undefined>> = [
    {},
    { RENDER_EXTERNAL_URL: "   " },
    { RENDER_EXTERNAL_URL: "not-a-valid-url" },
    {
      RENDER_EXTERNAL_URL: "https://mmq-translator.onrender.com",
      KEEP_AWAKE: "false",
    },
    {
      RENDER_EXTERNAL_URL: "https://mmq-translator.onrender.com",
      KEEP_AWAKE: " FALSE ",
    },
  ];

  for (const env of cases) {
    const { logger, logs, errors } = createTestLogger();
    let fetchCalled = false;
    const fakeFetch: typeof fetch = async () => {
      fetchCalled = true;
      return new Response("ok", { status: 200 });
    };

    const stop = startKeepAwake({
      env,
      fetchImpl: fakeFetch,
      intervalMs: 10,
      timeoutMs: 100,
      logger,
    });

    await wait(35);
    stop();

    assert.equal(fetchCalled, false);
    assert.equal(logs.length, 1);
    assert.match(logs[0], /disabled/i);
    assert.equal(errors.length, 0);
  }
});

test("failed request: logs network errors, non-2xx responses, and timeouts without crashing", async () => {
  // 1. Network failure
  {
    const { logger, errors } = createTestLogger();
    let failedOnce: (() => void) | null = null;
    const done = new Promise<void>((resolve) => {
      failedOnce = resolve;
    });

    const fakeFetch: typeof fetch = async () => {
      failedOnce?.();
      failedOnce = null;
      throw new Error("network down");
    };

    const stop = startKeepAwake({
      env: { RENDER_EXTERNAL_URL: "https://mmq-translator.onrender.com" },
      fetchImpl: fakeFetch,
      intervalMs: 15,
      timeoutMs: 200,
      logger,
    });

    try {
      await done;
      await wait(10);
      assert.ok(errors.length >= 1);
      assert.match(errors[0], /network down/);
    } finally {
      stop();
    }
  }

  // 2. Non-2xx HTTP status
  {
    const { logger, errors } = createTestLogger();
    let respondedOnce: (() => void) | null = null;
    const done = new Promise<void>((resolve) => {
      respondedOnce = resolve;
    });

    const fakeFetch: typeof fetch = async () => {
      respondedOnce?.();
      respondedOnce = null;
      return new Response("unavailable", { status: 503 });
    };

    const stop = startKeepAwake({
      env: { RENDER_EXTERNAL_URL: "https://mmq-translator.onrender.com" },
      fetchImpl: fakeFetch,
      intervalMs: 15,
      timeoutMs: 200,
      logger,
    });

    try {
      await done;
      await wait(10);
      assert.ok(errors.length >= 1);
      assert.match(errors[0], /HTTP 503/);
    } finally {
      stop();
    }
  }

  // 3. Request timeout via AbortSignal
  {
    const { logger, errors } = createTestLogger();
    let abortedOnce: (() => void) | null = null;
    const done = new Promise<void>((resolve) => {
      abortedOnce = resolve;
    });

    const fakeFetch: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => {
            abortedOnce?.();
            abortedOnce = null;
            reject(init.signal?.reason ?? new Error("Aborted"));
          },
          { once: true }
        );
      });

    const stop = startKeepAwake({
      env: { RENDER_EXTERNAL_URL: "https://mmq-translator.onrender.com" },
      fetchImpl: fakeFetch,
      intervalMs: 15,
      timeoutMs: 25,
      logger,
    });

    try {
      await done;
      await wait(15);
      assert.ok(errors.length >= 1);
      assert.match(errors[0], /timed out/i);
    } finally {
      stop();
    }
  }
});

test("stop: cancels future pings, aborts in-flight request silently, and is idempotent", async () => {
  const { logger, errors } = createTestLogger();
  let calls = 0;
  let inFlightAborted = false;
  let startedResolve: (() => void) | null = null;
  const started = new Promise<void>((resolve) => {
    startedResolve = resolve;
  });

  const fakeFetch: typeof fetch = (_input, init) => {
    calls += 1;
    startedResolve?.();
    startedResolve = null;
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener(
        "abort",
        () => {
          inFlightAborted = true;
          reject(init.signal?.reason ?? new Error("Aborted"));
        },
        { once: true }
      );
    });
  };

  const stop = startKeepAwake({
    env: { RENDER_EXTERNAL_URL: "https://mmq-translator.onrender.com" },
    fetchImpl: fakeFetch,
    intervalMs: 15,
    timeoutMs: 5_000,
    logger,
  });

  await started;
  stop();
  stop(); // Idempotent second call

  const callsAtStop = calls;
  await wait(50);

  assert.equal(inFlightAborted, true);
  assert.equal(calls, callsAtStop);
  assert.equal(errors.length, 0);
});
