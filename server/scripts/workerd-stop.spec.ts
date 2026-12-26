import { execFile, execFileSync } from 'node:child_process';
import { readdirSync, rmSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { connect as connectTcp } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { startServer } from './workerd-server';

const REQUEST_MS = 1500;

// The server as it is deployed, with some paths for these tests.
const bundle = async (directory: string): Promise<string> => {
  const vite = resolve(createRequire(import.meta.url).resolve('vite/package.json'), '../bin/vite.js');
  const config = join(import.meta.dirname, 'workerd-stop.vite.mjs');
  await promisify(execFile)(process.execPath, [vite, 'build', '--config', config, '--outDir', directory], {
    // It starts a thread for each CPU otherwise.
    env: { PATH: process.env.PATH, RAYON_NUM_THREADS: '2', TOKIO_WORKER_THREADS: '2' },
  });
  return readFile(join(directory, 'index.js'), 'utf8');
};

// A server that does not answer on its private socket, with a realtime connection that nothing drops.
const deaf = `import { DurableObject } from 'cloudflare:workers';
  export class RealtimeDurableObject extends DurableObject {}
  export const RealtimeProxy = { fetch: () => new Promise((done) => setTimeout(done, 60_000)) };
  export const JobRunner = RealtimeProxy;
  export default {
    async fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname === '/events') {
        const pair = new WebSocketPair();
        pair[1].accept();
        pair[1].addEventListener('close', () => pair[1].close());
        return new Response(null, { status: 101, webSocket: pair[0] });
      }
      if (pathname === '/slow') await new Promise((done) => setTimeout(done, ${REQUEST_MS}));
      return new Response('api answers');
    },
  };`;

describe('stopping the self-hosted server', () => {
  let api: string;
  beforeAll(async () => {
    const directory = await mkdtemp(join(tmpdir(), 'kondis-workerd-stop-'));
    try {
      api = await bundle(directory);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 180_000);

  const cleanups: (() => Promise<unknown>)[] = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).toReversed()) {
      await cleanup();
    }
  });

  const start = async (processes: number, code = api) => {
    const server = await startServer(cleanups, { processes, api: code });
    // Resolves once the socket is open, with a promise of the code it closes with.
    const connect = async () => {
      const options = { headers: { authorization: 'Bearer token' } };
      const socket = new WebSocket(`ws://127.0.0.1:${server.port}/api/v1/events`, options as never);
      const closed = new Promise<number>((done) => socket.addEventListener('close', ({ code }) => done(code)));
      await new Promise((open, failed) => {
        socket.addEventListener('open', open);
        socket.addEventListener('error', failed);
      });
      return { closed, socket };
    };
    // The workerd processes, not the shell or Node.js process that watches over them.
    const workerds = () =>
      execFileSync('ps', ['-A', '-o', 'pid=,pgid=,args='], { encoding: 'utf8' })
        .split('\n')
        .map((line) => line.trim().split(/\s+/))
        .filter(([, group, command]) => Number(group) === server.child.pid && command.endsWith('/workerd'))
        .map(([pid, , ...args]) => ({ pid: Number(pid), args: args.join(' ') }));
    return { ...server, connect, workerds };
  };

  it.each([1, 2])(
    'drops realtime connections and finishes the requests under way, with %i process(es)',
    async (processes) => {
      const { child, connect, exited, get } = await start(processes);
      // Enough of each for every process to have some.
      const sockets = await Promise.all(Array.from({ length: 8 }, connect));
      const started = performance.now();
      const requests = Promise.all(Array.from({ length: 8 }, () => get('/api/v1/slow')));
      await sleep(300);

      child.kill('SIGTERM');

      // No close frame: the apps see what they see when a server is killed.
      expect(new Set(await Promise.all(sockets.map(({ closed }) => closed)))).toEqual(new Set([1006]));
      expect(performance.now() - started).toBeLessThan(REQUEST_MS);
      expect(new Set(await requests)).toEqual(new Set(['api answers']));
      await expect(exited).resolves.toBe(0);
    },
    20_000,
  );

  it('cannot be told from outside to drop connections', async () => {
    const { connect, port } = await start(1);
    const { socket } = await connect();
    const paths = ['/disconnect', '/api/v1/disconnect', '/api/v1//disconnect', '/api/v1/%64isconnect'].concat(
      ['/api/v1/../disconnect', '/api/v1/%2e%2e/disconnect', '//disconnect', '/%2fdisconnect', '/disconnect/'],
      ['http://realtime.internal/disconnect', '/api/v1/events/disconnect', '/publish', '/api/v1/publish'],
    );
    const hosts = ['127.0.0.1', 'realtime.internal', 'job-runner.internal', 'api.internal'];
    const credentials = ['', 'Authorization: Bearer token\r\n'];
    const send = (path: string, host: string, credential: string) =>
      new Promise<string>((done, failed) => {
        let answer = '';
        const connection = connectTcp(port, '127.0.0.1');
        connection.on('data', (chunk) => (answer += chunk));
        connection.once('error', failed);
        connection.once('close', () => done(answer));
        connection.write(
          `POST ${path} HTTP/1.1\r\nHost: ${host}\r\n${credential}Connection: close\r\nContent-Length: 0\r\n\r\n`,
        );
      });
    const answers = await Promise.all(
      paths.flatMap((path) => hosts.flatMap((host) => credentials.map((credential) => send(path, host, credential)))),
    );

    expect(answers).toHaveLength(104);
    // The private path answers 204, and the stand-in for the web app 200.
    expect(answers.filter((answer) => !/^HTTP\/1\.1 (200|4\d\d) /.test(answer))).toEqual([]);
    // Longer than it takes to drop a connection.
    await sleep(500);
    expect(socket.readyState).toBe(WebSocket.OPEN);
    socket.close();
  }, 20_000);

  it.each([1, 2])(
    'stops as it did before when the server does not answer on its private socket, with %i process(es)',
    async (processes) => {
      const { child, connect, exited, get } = await start(processes, deaf);
      const { closed, socket } = await connect();
      const request = get('/api/v1/slow');
      await sleep(300);

      child.kill('SIGTERM');

      await expect(request).resolves.toBe('api answers');
      // Told to stop, workerd leaves new connections unanswered.
      const answers = () => Promise.race([get('/api/v1/ping').then(Boolean, () => false), sleep(1000, false)]);
      while (await answers()) {
        await sleep(50);
      }
      // It has its signal, and waits for the connection.
      expect(socket.readyState).toBe(WebSocket.OPEN);
      expect(child.exitCode).toBeNull();
      socket.close();
      await closed;
      await expect(exited).resolves.toBe(0);
    },
    20_000,
  );

  it.each([1, 2])(
    'stops when its private socket is gone, with %i process(es)',
    async (processes) => {
      const { child, directory, exited } = await start(processes);
      const run = readdirSync(directory).find((name) => name.startsWith('kondis-workerd-'))!;
      rmSync(join(directory, run, 'realtime.sock'));

      child.kill('SIGTERM');

      await expect(exited).resolves.toBe(0);
    },
    20_000,
  );

  it('keeps nothing but a shell beside a single process, and exits as workerd does when it crashes', async () => {
    const { child, exited, workerds } = await start(1);
    const [workerd, ...others] = workerds();
    expect(others).toEqual([]);
    expect(execFileSync('ps', ['-o', 'args=', '-p', String(child.pid)], { encoding: 'utf8' })).toMatch(/^\/bin\/sh /);

    process.kill(workerd.pid, 'SIGKILL');

    await expect(exited).resolves.toBe(128 + 9);
  }, 20_000);

  it('ends with an error when one of several processes crashes, even with a realtime connection open', async () => {
    const { connect, exited, workerds } = await start(2);
    const sockets = await Promise.all(Array.from({ length: 8 }, connect));
    // The other process owns the connections and keeps running.
    const replica = workerds().find(({ args }) => args.includes('config.replica-1.capnp'))!;

    process.kill(replica.pid, 'SIGKILL');

    await expect(exited).resolves.toBe(1);
    await Promise.all(sockets.map(({ closed }) => closed));
  }, 20_000);

  it('ends at once on SIGINT', async () => {
    const { child, exited, get } = await start(1);
    const request = get('/api/v1/slow').catch(() => 'cut off');
    await sleep(300);

    child.kill('SIGINT');

    await expect(exited).resolves.toBe(130);
    await expect(request).resolves.toBe('cut off');
  }, 20_000);
});
