import type { RequestOpts } from '@oazapfts/runtime';
import * as Micro from 'effect/Micro';
import { defaults } from './index.js';

// Safari has AbortSignal.any since 17.4.
function anySignal(signals: AbortSignal[]): AbortSignal {
  if (typeof AbortSignal.any === 'function') return AbortSignal.any(signals);
  const controller = new AbortController();
  for (const signal of signals) {
    if (signal.aborted) controller.abort(signal.reason);
    signal.addEventListener('abort', () => controller.abort(signal.reason), { once: true, signal: controller.signal });
  }
  return controller.signal;
}

function request<A>(fetch: (options: RequestOpts) => Promise<A>, options?: RequestOpts) {
  return Micro.tryPromise({
    try: (signal) => {
      const callerSignal = options?.signal === undefined ? defaults.signal : options.signal;
      return fetch({ ...options, signal: callerSignal ? anySignal([callerSignal, signal]) : signal });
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
