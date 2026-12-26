import * as Micro from "effect/Micro";
import * as Either from "effect/Either";
import { forgettingFeed } from "#lib/kept-feed.ts";
import {
  withRequestTimeout,
  type RequestTimeoutOptions,
} from "#lib/request-timeout.ts";

/** Keep HTTP status and response data available to SvelteKit's error handlers. */
export async function runRequest<A, E>(request: Micro.Micro<A, E>): Promise<A> {
  const result = await Micro.runPromise(Micro.either(request));
  if (Either.isLeft(result)) throw result.left;
  return result.right;
}

export function fromPromise<A>(operation: () => PromiseLike<A>) {
  return Micro.tryPromise({ try: operation, catch: (cause) => cause });
}

/**
 * Fetch through the host's adapter and keep non-success responses available to callers.
 * The request gives up after its time limit (see `withRequestTimeout`); pass
 * `{ timeoutMs: null }` for a pass-through that must not be cut short.
 */
export function fetchResponse(
  fetchImpl: typeof fetch,
  input: RequestInfo | URL,
  init?: RequestInit,
  timeout?: RequestTimeoutOptions,
) {
  const timedFetch = forgettingFeed(withRequestTimeout(fetchImpl, timeout));
  return Micro.tryPromise({
    try: (signal) => {
      const requestedSignal =
        init?.signal === undefined && input instanceof Request
          ? input.signal
          : init?.signal;
      return timedFetch(input, {
        ...init,
        signal: requestedSignal
          ? AbortSignal.any([requestedSignal, signal])
          : signal,
      });
    },
    catch: (cause) => cause,
  });
}
