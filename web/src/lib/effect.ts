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
