import assert from 'node:assert/strict';
import test from 'node:test';

import { activityImageControllerFile, defaults } from '../build/index.js';

test('accepts partial content responses', async () => {
  const previousBaseUrl = defaults.baseUrl;
  const previousFetch = defaults.fetch;
  defaults.baseUrl = 'http://localhost/api/v1';
  defaults.fetch = () => Promise.resolve(new Response(new Blob(['image bytes']), { status: 206 }));

  try {
    const result = await activityImageControllerFile({ imageId: 'image-id', variant: 'original' });
    assert.equal(await result.text(), 'image bytes');
  } finally {
    defaults.baseUrl = previousBaseUrl;
    defaults.fetch = previousFetch;
  }
});

test('the Micro client defers fetching and forwards cancellation', async () => {
  const { activityImageControllerFile } = await import('../build/effect-client.js');
  const Micro = await import('effect/Micro');
  let started;
  const fetching = new Promise((resolve) => {
    started = resolve;
  });
  const calls = [];
  const request = activityImageControllerFile(
    { imageId: 'image-id', variant: 'original' },
    {
      baseUrl: 'http://localhost/api/v1',
      fetch: (url, { signal }) => {
        calls.push(url);
        started(signal);
        return new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      },
    },
  );

  assert.deepEqual(calls, []);
  const fiber = Micro.runFork(request);
  const signal = await fetching;
  assert.equal(signal.aborted, false);
  await Micro.runPromise(Micro.fiberInterrupt(fiber));
  assert.equal(signal.aborted, true);
});

test('a request with a signal works where AbortSignal.any is missing', async () => {
  const { activityImageControllerFile } = await import('../build/effect-client.js');
  const Micro = await import('effect/Micro');
  const { any } = AbortSignal;
  AbortSignal.any = undefined;
  try {
    const caller = new AbortController();
    let sent;
    const answer = Micro.runPromise(
      activityImageControllerFile(
        { imageId: 'image-id', variant: 'original' },
        {
          baseUrl: 'http://localhost/api/v1',
          signal: caller.signal,
          fetch: (_url, { signal }) => {
            sent = signal;
            return new Promise((_resolve, reject) => {
              signal.addEventListener('abort', () => reject(signal.reason));
              caller.abort(new Error('left the page'));
            });
          },
        },
      ),
    );
    await assert.rejects(answer);
    assert.equal(sent.reason.message, 'left the page');
  } finally {
    AbortSignal.any = any;
  }
});
