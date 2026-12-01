import * as Effect from "effect/Effect";
import * as Either from "effect/Either";

/** Keep HTTP status and response data available to SvelteKit's error handlers. */
export async function runRequest<A, E>(
  request: Effect.Effect<A, E>,
): Promise<A> {
  const result = await Effect.runPromise(Effect.either(request));
  if (Either.isLeft(result)) throw result.left;
  return result.right;
}

export function fromPromise<A>(operation: () => PromiseLike<A>) {
  return Effect.tryPromise({ try: operation, catch: (cause) => cause });
}

/** Fetch through the host's adapter and keep non-success responses available to callers. */
export function fetchResponse(
  fetchImpl: typeof fetch,
  input: RequestInfo | URL,
  init?: RequestInit,
) {
  return Effect.tryPromise({
    try: (signal) => {
      const requestedSignal =
        init?.signal === undefined && input instanceof Request
          ? input.signal
          : init?.signal;
      return fetchImpl(input, {
        ...init,
        signal: requestedSignal
          ? AbortSignal.any([requestedSignal, signal])
          : signal,
      });
    },
    catch: (cause) => cause,
  });
}
