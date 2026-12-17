import { strengthControllerStart } from "@kondis/sdk/effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getSdkRequestOptions } from "./api";
import { fetchResponse, runRequest } from "./effect";
import { requestErrorMessage, translate } from "./i18n";
import {
  DEFAULT_REQUEST_TIMEOUT_MS,
  RequestTimeoutError,
  UPLOAD_REQUEST_TIMEOUT_MS,
  anySignal,
  isRequestTimeout,
  requestTimeoutFor,
  withRequestTimeout,
} from "./request-timeout";

/** A server that never answers: the request ends only when its signal aborts. */
const hanging = vi.fn<typeof fetch>(
  (_input, init) =>
    new Promise<Response>((_, reject) => {
      const signal = init?.signal;
      signal?.addEventListener("abort", () => reject(signal.reason), {
        once: true,
      });
    }),
);

const nativeTimeout = AbortSignal.timeout.bind(AbortSignal);
/** Shorten every time limit, recording the one each request asked for. */
const shortenTimeouts = () =>
  vi.spyOn(AbortSignal, "timeout").mockImplementation(() => nativeTimeout(10));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  hanging.mockClear();
});

describe("withRequestTimeout", () => {
  it("gives up on a request the server never answers", async () => {
    const error = await withRequestTimeout(hanging, { timeoutMs: 10 })(
      "/api/v1/strength/workouts",
      { method: "POST" },
    ).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(RequestTimeoutError);
    expect((error as RequestTimeoutError).timeoutMs).toBe(10);
    expect(isRequestTimeout(error)).toBe(true);
  });

  it("returns the response when the server answers in time", async () => {
    const response = await withRequestTimeout(
      () => Promise.resolve(new Response("ok")),
      { timeoutMs: 1_000 },
    )("/api/v1/auth/me");

    expect(await response.text()).toBe("ok");
  });

  it("lets the caller cancel and passes the caller's abort error through", async () => {
    const controller = new AbortController();
    const request = withRequestTimeout(hanging, { timeoutMs: 60_000 })(
      "/api/v1/auth/me",
      { signal: controller.signal },
    );
    controller.abort();
    const error = await request.catch((cause: unknown) => cause);

    expect((error as Error).name).toBe("AbortError");
    expect(isRequestTimeout(error)).toBe(false);
  });

  it("uses the default limit for an ordinary request", async () => {
    const timeout = shortenTimeouts();
    await withRequestTimeout(hanging)("/api/v1/strength/workouts", {
      method: "POST",
      body: "{}",
    }).catch(() => undefined);

    expect(timeout).toHaveBeenCalledWith(DEFAULT_REQUEST_TIMEOUT_MS);
  });

  it("gives uploads the long limit", async () => {
    const timeout = shortenTimeouts();
    const body = new FormData();
    body.append("file", new Blob(["fit"]), "ride.fit");
    await withRequestTimeout(hanging)("/api/v1/upload/activity", {
      method: "POST",
      body,
    }).catch(() => undefined);

    expect(timeout).toHaveBeenCalledWith(UPLOAD_REQUEST_TIMEOUT_MS);
  });

  it("adds no limit when it is turned off", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const inner = vi.fn<typeof fetch>(() => Promise.resolve(new Response()));
    const init = { method: "POST" };
    await withRequestTimeout(inner, { timeoutMs: null })("/mcp", init);

    expect(inner).toHaveBeenCalledWith("/mcp", init);
    expect(timeout).not.toHaveBeenCalled();
  });

  it("works where AbortSignal.timeout and AbortSignal.any are missing", async () => {
    vi.stubGlobal(
      "AbortSignal",
      Object.assign(Object.create(AbortSignal), {
        timeout: undefined,
        any: undefined,
      }),
    );
    const timedOut = await withRequestTimeout(hanging, { timeoutMs: 10 })(
      "/api/v1/auth/me",
      { signal: new AbortController().signal },
    ).catch((cause: unknown) => cause);
    expect(timedOut).toBeInstanceOf(RequestTimeoutError);

    const controller = new AbortController();
    const cancelled = withRequestTimeout(hanging, { timeoutMs: 60_000 })(
      "/api/v1/auth/me",
      { signal: controller.signal },
    );
    controller.abort();
    expect(
      ((await cancelled.catch((cause: unknown) => cause)) as Error).name,
    ).toBe("AbortError");
  });
});

describe("requestTimeoutFor", () => {
  const post = (body?: BodyInit) => ({ method: "POST", body });

  it("uses the default limit for JSON API calls and status polls", () => {
    expect(requestTimeoutFor("/api/v1/strength/workouts", post("{}"))).toBe(
      DEFAULT_REQUEST_TIMEOUT_MS,
    );
    expect(requestTimeoutFor("/api/v1/upload/strava/imports/abc")).toBe(
      DEFAULT_REQUEST_TIMEOUT_MS,
    );
    expect(
      requestTimeoutFor(new URL("https://kondis.example/api/v1/auth/me")),
    ).toBe(DEFAULT_REQUEST_TIMEOUT_MS);
  });

  it("gives file bodies the long limit", () => {
    for (const body of [
      new FormData(),
      new Blob(["x"]),
      new ArrayBuffer(1),
      new Uint8Array(1),
      new ReadableStream(),
    ])
      expect(requestTimeoutFor("/api/v1/users/me/avatar", post(body))).toBe(
        UPLOAD_REQUEST_TIMEOUT_MS,
      );
  });

  it("gives takeout and StrengthLog imports the long limit", () => {
    for (const path of [
      "/api/v1/upload/strava/imports",
      "/api/v1/upload/strava/imports/abc/archive?offset=0",
      "/api/v1/upload/strava/imports/abc/cancel",
      "/api/v1/strength/import/strengthlog",
    ])
      expect(requestTimeoutFor(path, post("{}"))).toBe(
        UPLOAD_REQUEST_TIMEOUT_MS,
      );
  });

  it("adds no limit to server-sent event streams", () => {
    expect(
      requestTimeoutFor("/mcp", { headers: { accept: "text/event-stream" } }),
    ).toBeNull();
  });
});

describe("isRequestTimeout", () => {
  it("recognises a time-out wrapped in another error", () => {
    const platform = new DOMException("timed out", "TimeoutError");
    expect(isRequestTimeout(new Error("failed", { cause: platform }))).toBe(
      true,
    );
    expect(isRequestTimeout(new Error("failed"))).toBe(false);
    expect(isRequestTimeout(undefined)).toBe(false);
  });
});

describe("anySignal", () => {
  it("aborts with the reason of the first signal that aborts", () => {
    const first = new AbortController();
    const second = new AbortController();
    const signal = anySignal([first.signal, second.signal]);
    second.abort("stop");
    expect(signal.aborted).toBe(true);
    expect(signal.reason).toBe("stop");
  });
});

describe("API helpers", () => {
  it("time out SDK calls made with the browser request options", async () => {
    shortenTimeouts();
    const error = await runRequest(
      strengthControllerStart(
        {
          workoutCreateDto: {
            id: crypto.randomUUID(),
            startedAt: new Date().toISOString(),
          },
        },
        getSdkRequestOptions(hanging),
      ),
    ).catch((cause: unknown) => cause);

    expect(hanging).toHaveBeenCalledOnce();
    expect(isRequestTimeout(error)).toBe(true);
  });

  it("time out SDK calls that use the global fetch", async () => {
    shortenTimeouts();
    vi.stubGlobal("fetch", hanging);
    const error = await runRequest(
      strengthControllerStart(
        {
          workoutCreateDto: {
            id: crypto.randomUUID(),
            startedAt: new Date().toISOString(),
          },
        },
        getSdkRequestOptions(),
      ),
    ).catch((cause: unknown) => cause);

    expect(hanging).toHaveBeenCalledOnce();
    expect(isRequestTimeout(error)).toBe(true);
  });

  it("time out direct fetches and let a pass-through opt out", async () => {
    const timedOut = await runRequest(
      fetchResponse(hanging, "/api/v1/auth/me", undefined, { timeoutMs: 10 }),
    ).catch((cause: unknown) => cause);
    expect(timedOut).toBeInstanceOf(RequestTimeoutError);

    const inner = vi.fn<typeof fetch>(() => Promise.resolve(new Response()));
    await runRequest(fetchResponse(inner, "/mcp", {}, { timeoutMs: null }));
    const signal = inner.mock.calls[0][1]?.signal;
    expect(signal?.aborted).toBe(false);
  });

  it("explain a time-out in the user's language", () => {
    expect(
      requestErrorMessage(new RequestTimeoutError(10), "strength_start_failed"),
    ).toBe(translate("en", "error_timeout"));
    expect(requestErrorMessage(new Error("500"), "strength_start_failed")).toBe(
      translate("en", "strength_start_failed"),
    );
    expect(translate("sv", "error_timeout")).not.toBe(
      translate("en", "error_timeout"),
    );
  });
});
