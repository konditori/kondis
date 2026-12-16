/**
 * Give up on API requests that the server never answers, so a hung request
 * ends in an error the UI can show instead of an endless spinner.
 */

/** How long an ordinary API request may take, response body included. */
export const DEFAULT_REQUEST_TIMEOUT_MS = 20_000;

/** How long an upload or import may take: large bodies on slow connections. */
export const UPLOAD_REQUEST_TIMEOUT_MS = 10 * 60_000;

/** A request time limit in milliseconds, or null for no limit. */
export type RequestTimeout = number | null;

export interface RequestTimeoutOptions {
  /** Overrides the limit chosen from the request. null turns it off. */
  timeoutMs?: RequestTimeout;
}

/** The server did not answer within the request's time limit. */
export class RequestTimeoutError extends Error {
  override readonly name = "RequestTimeoutError";
  readonly timeoutMs: number;

  constructor(timeoutMs: number, options?: ErrorOptions) {
    super(`The server did not respond within ${timeoutMs} ms`, options);
    this.timeoutMs = timeoutMs;
  }
}

/**
 * Whether an error, or one it wraps, is a request time-out. A time-out that
 * fires while the response body is read surfaces as the platform's
 * `TimeoutError` DOMException, so that counts as well.
 */
export function isRequestTimeout(error: unknown): boolean {
  let current = error;
  for (let depth = 0; current && depth < 5; depth += 1) {
    if (current instanceof RequestTimeoutError) return true;
    if ((current as { name?: unknown }).name === "TimeoutError") return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

// Uploads, takeout imports and the StrengthLog CSV import send large bodies.
const LONG_RUNNING_PATH = /(?:^|\/)(?:upload|strength\/import)(?:\/|$)/;

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : input.url;
}

function isUploadBody(body: unknown): boolean {
  return (
    (typeof FormData !== "undefined" && body instanceof FormData) ||
    (typeof Blob !== "undefined" && body instanceof Blob) ||
    body instanceof ArrayBuffer ||
    ArrayBuffer.isView(body) ||
    (typeof ReadableStream !== "undefined" && body instanceof ReadableStream)
  );
}

/**
 * The time limit for a request: none for server-sent event streams, a long
 * one for uploads and imports, and the default for everything else.
 */
export function requestTimeoutFor(
  input: RequestInfo | URL,
  init?: RequestInit,
): RequestTimeout {
  const request = input instanceof Request ? input : undefined;
  const headers = new Headers(init?.headers ?? request?.headers);
  if (headers.get("accept")?.includes("text/event-stream")) return null;
  if (isUploadBody(init?.body)) return UPLOAD_REQUEST_TIMEOUT_MS;
  const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
  const { pathname } = new URL(requestUrl(input), "http://localhost");
  if (method !== "GET" && method !== "HEAD" && LONG_RUNNING_PATH.test(pathname))
    return UPLOAD_REQUEST_TIMEOUT_MS;
  return DEFAULT_REQUEST_TIMEOUT_MS;
}

function timeoutSignal(timeoutMs: number): AbortSignal {
  if (typeof AbortSignal.timeout === "function")
    return AbortSignal.timeout(timeoutMs);
  const controller = new AbortController();
  setTimeout(
    () =>
      controller.abort(
        new DOMException("The operation timed out.", "TimeoutError"),
      ),
    timeoutMs,
  );
  return controller.signal;
}

/** An AbortSignal that aborts as soon as any of the given signals does. */
export function anySignal(signals: AbortSignal[]): AbortSignal {
  if (typeof AbortSignal.any === "function") return AbortSignal.any(signals);
  const controller = new AbortController();
  for (const signal of signals) {
    if (signal.aborted) {
      controller.abort(signal.reason);
      return controller.signal;
    }
  }
  for (const signal of signals) {
    signal.addEventListener("abort", () => controller.abort(signal.reason), {
      once: true,
      signal: controller.signal,
    });
  }
  return controller.signal;
}

/**
 * Wrap a fetch so each request gives up after its time limit with a
 * {@link RequestTimeoutError}. A signal the caller passes still cancels the
 * request, and its abort error is passed through unchanged.
 */
export function withRequestTimeout(
  fetchImpl?: typeof fetch,
  options: RequestTimeoutOptions = {},
): typeof fetch {
  return (input, init) => {
    // Resolve the global lazily, so a fetch stubbed after import is used.
    const call = fetchImpl ?? globalThis.fetch;
    const timeoutMs =
      options.timeoutMs === undefined
        ? requestTimeoutFor(input, init)
        : options.timeoutMs;
    if (timeoutMs === null) return call(input, init);
    const callerSignal =
      init?.signal ?? (input instanceof Request ? input.signal : undefined);
    const timeout = timeoutSignal(timeoutMs);
    const signal = callerSignal ? anySignal([callerSignal, timeout]) : timeout;
    return call(input, { ...init, signal }).catch((error: unknown) => {
      if (timeout.aborted && !callerSignal?.aborted)
        throw new RequestTimeoutError(timeoutMs, { cause: error });
      throw error;
    });
  };
}
