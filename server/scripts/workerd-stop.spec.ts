import { execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it } from 'vitest';

import { startServer } from './workerd-server';

const REQUEST_MS = 1500;
// The realtime object drops its sockets as src/cloudflare/realtime-durable-object.ts does.
const api = `import { DurableObject } from 'cloudflare:workers';
  export class RealtimeDurableObject extends DurableObject {
    fetch(request) {
      if (new URL(request.url).pathname === '/disconnect' && request.method === 'POST') {
        setTimeout(() => this.ctx.abort('The server is stopping'), 200);
        return new Response(null, { status: 204 });
      }
      const pair = new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1]);
      return new Response(null, { status: 101, webSocket: pair[0] });
    }
  }
  const realtime = (env) => env.REALTIME_SERVICE ?? env.REALTIME.get(env.REALTIME.idFromName('global'));
  export const RealtimeProxy = { fetch: (request, env) => realtime(env).fetch(request) };
  export const JobRunner = { fetch: () => new Response() };
  export default {
    async fetch(request, env) {
      const { pathname } = new URL(request.url);
      if (pathname === '/events') return realtime(env).fetch('https://realtime.internal/connect', request);
      if (pathname === '/slow') await new Promise((done) => setTimeout(done, ${REQUEST_MS}));
      return new Response('api answers');
    },
  };`;

describe('stopping the self-hosted server', () => {
  const cleanups: (() => Promise<unknown>)[] = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).toReversed()) {
      await cleanup();
    }
  });

  const start = async (processes: number) => {
    const server = await startServer(cleanups, { processes, api });
    // Resolves once the socket is open, with a promise of the code it closes with.
    const connect = async () => {
      const options = { headers: { authorization: 'Bearer token' } };
      const socket = new WebSocket(`ws://127.0.0.1:${server.port}/api/v1/events`, options as never);
      const closed = new Promise<number>((done) => socket.addEventListener('close', ({ code }) => done(code)));
      await new Promise((open, failed) => {
        socket.addEventListener('open', open);
        socket.addEventListener('error', failed);
      });
      return { closed };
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
