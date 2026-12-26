import { afterEach, describe, expect, it } from 'vitest';

// @ts-expect-error The self-hosted deployment is plain JavaScript outside this package.
import { memoryLimit, v8Flags } from '../../deployment/workerd/memory.mjs';
import { startServer } from './workerd-server';

const MiB = 1024 ** 2;
const GiB = 1024 ** 3;
const options = ['--max-semi-space-size=4', '--memory-saver-mode'];

describe('V8 options of the self-hosted server', () => {
  it.each([
    // A container limit on a computer with plenty of memory.
    { limit: 512 * MiB, total: 32 * GiB, processes: 1, on: true },
    { limit: GiB - 1, total: 32 * GiB, processes: 1, on: true },
    { limit: GiB, total: 32 * GiB, processes: 1, on: false },
    { limit: GiB, total: 32 * GiB, processes: 2, on: true },
    { limit: 2 * GiB - 1, total: 32 * GiB, processes: 2, on: true },
    { limit: 2 * GiB, total: 32 * GiB, processes: 2, on: false },
    { limit: 4 * GiB, total: 32 * GiB, processes: 8, on: true },
    // No limit. A computer reports a little less memory than it was sold with.
    { limit: Infinity, total: 0.95 * GiB, processes: 1, on: true },
    { limit: Infinity, total: 1.9 * GiB, processes: 1, on: false },
    { limit: Infinity, total: 1.9 * GiB, processes: 2, on: true },
    { limit: Infinity, total: 3.8 * GiB, processes: 2, on: false },
    { limit: Infinity, total: 15.2 * GiB, processes: 8, on: false },
    // A limit above what the computer has.
    { limit: 8 * GiB, total: 1.9 * GiB, processes: 2, on: true },
  ])('limit $limit, computer $total, $processes processes: $on', ({ on, ...memory }) => {
    expect(v8Flags(memory)).toEqual(on ? options : []);
  });

  it.each([
    { name: 'a cgroup v2 limit', files: { 'memory.max': '536870912' }, limit: 512 * MiB },
    { name: 'no cgroup v2 limit', files: { 'memory.max': 'max' }, limit: Infinity },
    { name: 'a cgroup v1 limit', files: { 'memory/memory.limit_in_bytes': '536870912' }, limit: 512 * MiB },
    {
      name: 'no cgroup v1 limit',
      files: { 'memory/memory.limit_in_bytes': '9223372036854771712' },
      limit: Infinity,
    },
    { name: 'no cgroup files', files: {}, limit: Infinity },
  ])('reads $name', ({ files, limit }) => {
    const read = (file: string, parse: (value: string) => number) => {
      const value = (files as Record<string, string>)[file];
      return value === undefined ? undefined : parse(value);
    };
    expect(memoryLimit(read)).toBe(limit);
  });
});

describe('the pinned workerd', () => {
  const cleanups: (() => Promise<unknown>)[] = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).toReversed()) {
      await cleanup();
    }
  });

  it('starts and answers with the V8 options', async () => {
    const { config, get } = await startServer(cleanups, { total: 512 * MiB });
    expect(config).toContain(`v8Flags = [${options.map((option) => JSON.stringify(option)).join(', ')}],`);
    expect([await get('/api/v1/ping'), await get('/')]).toEqual(['api answers', 'web answers']);
  }, 30_000);
});
