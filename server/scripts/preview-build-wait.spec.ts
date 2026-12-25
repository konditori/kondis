import { describe, expect, it, vi } from 'vitest';

// @ts-expect-error The demo deployment is plain JavaScript outside this package.
import { findOrStartBuild } from '../../deployment/demo/build-wait.mjs';

const jobStart = 1_766_000_000;
const minute = 60;

// Runs the wait with a fake clock that only sleeping moves. Times are in seconds after the job's start.
const run = async ({
  from,
  buildAt = Infinity,
  jobStartedAt = String(jobStart),
}: {
  from: number;
  buildAt?: number;
  jobStartedAt?: string;
}) => {
  let clock = from;
  const find = vi.fn(() => Promise.resolve(clock >= buildAt ? 'pushed' : undefined));
  const start = vi.fn(() => Promise.resolve('queued'));
  const id = await findOrStartBuild({
    find,
    start,
    jobStartedAt,
    now: () => (jobStart + clock) * 1000,
    sleep: (ms: number) => {
      clock += ms / 1000;
      return Promise.resolve();
    },
  });
  return { id, lookups: find.mock.calls.length, starts: start.mock.calls.length, waited: clock - from };
};

describe('preview build wait', () => {
  it('uses a build that the push started, however late the job looks', async () => {
    expect(await run({ from: 10 * minute, buildAt: 0 })).toEqual({ id: 'pushed', lookups: 1, starts: 0, waited: 0 });
  });

  it('looks once and then starts a build when the job is already 3 minutes old', async () => {
    expect(await run({ from: 4 * minute })).toEqual({ id: 'queued', lookups: 1, starts: 1, waited: 0 });
  });

  it('waits only for what is left of the 3 minutes', async () => {
    expect(await run({ from: 2 * minute })).toEqual({ id: 'queued', lookups: 8, starts: 1, waited: 70 });
  });

  it('uses a build that appears during the wait', async () => {
    expect(await run({ from: 2 * minute, buildAt: 2.5 * minute })).toEqual({
      id: 'pushed',
      lookups: 4,
      starts: 0,
      waited: 30,
    });
  });

  it.each(['', 'yesterday'])('counts from now when the job start is "%s"', async (jobStartedAt) => {
    expect(await run({ from: 10 * minute, jobStartedAt })).toEqual({
      id: 'queued',
      lookups: 20,
      starts: 1,
      waited: 190,
    });
  });
});
