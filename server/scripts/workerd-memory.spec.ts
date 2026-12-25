import { spawn } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it } from 'vitest';

// @ts-expect-error The self-hosted deployment is plain JavaScript outside this package.
import { memoryLimit, v8Flags } from '../../deployment/workerd/memory.mjs';

const MiB = 1024 ** 2;
const GiB = 1024 ** 3;
const options = ['--max-semi-space-size=4', '--memory-saver-mode'];
const deployment = resolve(import.meta.dirname, '../../deployment/workerd');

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

// Starts the real serve.mjs and the pinned workerd, with a stand-in for the built app, on a computer that says it
// has `total` bytes of memory.
describe('the pinned workerd', () => {
  const cleanups: (() => Promise<unknown>)[] = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).toReversed()) {
      await cleanup();
    }
  });

  const serve = async (total: number) => {
    const directory = await mkdtemp(join(tmpdir(), 'kondis-workerd-memory-'));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    const build = join(directory, 'build');
    for (const folder of ['api', 'web/worker', 'web/client']) {
      await mkdir(join(build, folder), { recursive: true });
    }
    const worker = { compatibilityDate: '2026-09-04', modules: [{ path: 'index.js', type: 'esModule' }] };
    await writeFile(
      join(build, 'manifest.json'),
      JSON.stringify({ api: worker, web: worker, queues: { producers: [], consumers: [] }, crons: [] }),
    );
    await writeFile(
      join(build, 'api/index.js'),
      `import { DurableObject } from 'cloudflare:workers';
       export class RealtimeDurableObject extends DurableObject {}
       export default { fetch: () => new Response('api answers') };`,
    );
    await writeFile(join(build, 'web/worker/index.js'), `export default { fetch: () => new Response('web answers') };`);
    await copyFile(join(deployment, 'gateway.mjs'), join(build, 'gateway.mjs'));

    const probe = createServer().listen(0, '127.0.0.1');
    await new Promise((ready) => probe.once('listening', ready));
    const { port } = probe.address() as AddressInfo;
    await new Promise((closed) => probe.close(closed));

    const memory = `import os from 'node:os'; import { syncBuiltinESMExports } from 'node:module';
      os.totalmem = () => ${total}; syncBuiltinESMExports();`;
    const child = spawn(
      process.execPath,
      ['--import', `data:text/javascript,${encodeURIComponent(memory)}`, join(deployment, 'serve.mjs')],
      {
        env: {
          PATH: process.env.PATH,
          KONDIS_DATABASE_URL: 'postgresql://kondis@127.0.0.1:5432/kondis',
          KONDIS_WORKERD_BUILD_DIR: build,
          KONDIS_WORKERD_DATA_DIR: join(directory, 'data'),
          KONDIS_WORKERD_LISTEN: `127.0.0.1:${port}`,
          KONDIS_WORKERD_PROCESSES: '1',
          KONDIS_VIDEO_PROCESSOR_ADDRESS: 'off',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    let running = true;
    const exited = new Promise<void>((done) =>
      child.once('close', () => {
        running = false;
        done();
      }),
    );
    cleanups.push(() => {
      child.kill('SIGKILL');
      return exited;
    });

    const get = async (path: string) => {
      // The gateway sends API requests with a bearer token straight to the API.
      const headers = { authorization: 'Bearer token' };
      const response = await fetch(`http://127.0.0.1:${port}${path}`, { headers });
      return response.text();
    };
    while (!(await get('/api/v1/ping').catch(() => undefined))) {
      if (!running) {
        throw new Error(`The server did not start:\n${output}`);
      }
      await sleep(50);
    }
    return {
      answers: [await get('/api/v1/ping'), await get('/')],
      config: await readFile(join(build, 'config.capnp'), 'utf8'),
    };
  };

  it('starts and answers with the V8 options', async () => {
    const { answers, config } = await serve(512 * MiB);
    expect(config).toContain(`v8Flags = [${options.map((option) => JSON.stringify(option)).join(', ')}],`);
    expect(answers).toEqual(['api answers', 'web answers']);
  }, 30_000);
});
