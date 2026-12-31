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
    try: () => timedFetch(input, init),
    catch: (cause) => cause,
  });
}
