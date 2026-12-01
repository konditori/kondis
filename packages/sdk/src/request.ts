import type { RequestOpts } from '@oazapfts/runtime';
import * as Effect from 'effect/Effect';
import { defaults } from './index.js';

function request<A>(fetch: (options: RequestOpts) => Promise<A>, options?: RequestOpts) {
  return Effect.tryPromise({
    try: (signal) => {
      const callerSignal = options?.signal === undefined ? defaults.signal : options.signal;
      return fetch({ ...options, signal: callerSignal ? AbortSignal.any([callerSignal, signal]) : signal });
    },
    catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause), { cause })),
  });
}

export const endpoint =
  <Input, A>(call: (input: Input, options?: RequestOpts) => Promise<A>) =>
  (input: Input, options?: RequestOpts) =>
    request((opts) => call(input, opts), options);

export const endpointWithoutInput =
  <A>(call: (options?: RequestOpts) => Promise<A>) =>
  (options?: RequestOpts) =>
    request(call, options);
