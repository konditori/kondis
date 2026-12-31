import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer as createHttpServer, type RequestListener } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import type { AddressInfo, Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { startServer } from './workerd-server';

// Makes the request it is told to, by the way it is told to, and answers with what came of it.
const api = `import { connect } from 'cloudflare:sockets';
  import { DurableObject } from 'cloudflare:workers';
  export class RealtimeDurableObject extends DurableObject {}
  export const RealtimeProxy = { fetch: () => new Response() };
  export const JobRunner = RealtimeProxy;
  export default {
    async fetch(request, env) {
      const { searchParams } = new URL(request.url);
      const [way, target] = [searchParams.get('way'), searchParams.get('target')];
      if (!way) return new Response('api answers');
      try {
        if (way === 'socket' || way === 'strava socket') {
          const socket = way === 'socket' ? connect(target) : env.STRAVA.connect(target);
          await socket.opened;
          return new Response('connected');
        }
        const init = { method: 'POST', body: 'activity', headers: { Authorization: 'Bearer secret' } };
        const response = await (way === 'strava' ? env.STRAVA.fetch(target, init) : fetch(target, init));
        return new Response(response.status + ' ' + (await response.text()));
      } catch (error) {
        return new Response('failed: ' + error.message);
      }
    },
  };`;

const listen = async (server: Server) => {
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  return (server.address() as AddressInfo).port;
};

describe("the self-hosted server's way out", () => {
  const cleanups: (() => Promise<unknown>)[] = [];
  let directory: string;
  let strava: string[];
  let elsewhere: string[];
  let elsewherePort: number;
  let impostorPort: number;
  let stravaPort: number;

  const openssl = (name: string, ...args: string[]) => {
    const files = ['-keyout', join(directory, `${name}.key`), '-out', join(directory, `${name}.pem`)];
    execFileSync('openssl', ['req', '-x509', '-nodes', '-newkey', 'rsa:2048', '-days', '2', ...files, ...args], {
      stdio: 'pipe',
    });
  };
  // A certificate for `host` from an authority that only this test trusts.
  const certificate = async (host: string) => {
    const authority = ['-CA', join(directory, 'ca.pem'), '-CAkey', join(directory, 'ca.key')];
    const names = ['-subj', `/CN=${host}`, '-addext', `subjectAltName=DNS:${host}`];
    openssl(host, ...authority, ...names, '-addext', 'basicConstraints=CA:FALSE');
    const [key, cert] = await Promise.all(['key', 'pem'].map((kind) => readFile(join(directory, `${host}.${kind}`))));
    return { key, cert };
  };

  const start = (port: number, processes = 1) =>
    startServer(cleanups, {
      api,
      processes,
      // Strava's own address stays in the configuration, and workerd is told to look for it here.
      args: ['--external-addr', `strava=127.0.0.1:${port}`],
      env: { SSL_CERT_FILE: join(directory, 'ca.pem') },
    });
  type Way = 'fetch' | 'socket' | 'strava' | 'strava socket';
  const request = (server: Awaited<ReturnType<typeof start>>, way: Way, target: string) =>
    server.get(`/api/v1/out?${new URLSearchParams({ way, target })}`);

  let server: Awaited<ReturnType<typeof start>>;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'kondis-workerd-strava-'));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    openssl('ca', '-subj', '/CN=Kondis test', '-addext', 'basicConstraints=critical,CA:TRUE');
    const answer =
      (log: () => string[]): RequestListener =>
      (incoming, outgoing) => {
        log().push(`${incoming.method} ${incoming.headers.host} ${incoming.url}`);
        incoming.resume();
        const to = new URL(incoming.url!, 'https://www.strava.com').searchParams.get('to');
        outgoing.writeHead(to ? 307 : 200, to ? { location: to } : {}).end('hello');
      };
    const servers = [
      createHttpsServer(
        await certificate('www.strava.com'),
        answer(() => strava),
      ),
      createHttpsServer(
        await certificate('strava.example'),
        answer(() => elsewhere),
      ),
      createHttpServer(answer(() => elsewhere)),
    ];
    cleanups.push(...servers.map((each) => () => Promise.resolve(each.close())));
    [stravaPort, impostorPort, elsewherePort] = await Promise.all(servers.map((each) => listen(each)));
    server = await start(stravaPort);
  }, 30_000);
  beforeEach(() => {
    strava = [];
    elsewhere = [];
  });
  afterAll(async () => {
    for (const cleanup of cleanups.splice(0).toReversed()) {
      await cleanup();
    }
  });

  it('leads to Strava', async () => {
    expect(server.config).toContain('external = (address = "www.strava.com:443", https = (');
    await expect(request(server, 'strava', 'https://www.strava.com/api/v3/uploads')).resolves.toBe('200 hello');
    expect(strava).toEqual(['POST www.strava.com /api/v3/uploads']);
  });

  it.each([
    'http://www.strava.com/',
    'https://www.strava.com:8443/',
    'https://www.strava.com@127.0.0.1:PORT/',
    'https://www.strava.com.evil.example/',
    'https://strava.example/',
    'http://127.0.0.1:PORT/',
    'http://2130706433:PORT/',
    'http://[::ffff:127.0.0.1]:PORT/',
    'http://169.254.169.254/latest/meta-data/',
    // Strava sends the request on, with its body.
    'https://www.strava.com/redirect?to=http://127.0.0.1:PORT/stolen',
    'https://www.strava.com/redirect?to=//127.0.0.1:PORT/stolen',
  ])('leads nowhere but to Strava for %s', async (target) => {
    const answer = await request(server, 'strava', target.replace('PORT', String(elsewherePort)));

    expect(answer).toBe('200 hello');
    expect(strava).not.toEqual([]);
    expect(elsewhere).toEqual([]);
  });

  it.each([
    'https://127.0.0.2/',
    'http://169.254.169.254/latest/meta-data/',
    'http://10.0.0.1/',
    'http://2130706434/',
    'http://[::1]/',
    'https://203.0.113.1/',
  ])('does not open for a plain request to %s', async (target) => {
    const { hostname, port, protocol } = new URL(target);
    const address = `${hostname}:${port || (protocol === 'http:' ? 80 : 443)}`;

    await expect(request(server, 'fetch', target)).resolves.toMatch(/^failed: .* is not allowed$/);
    await expect(request(server, 'socket', address)).resolves.toMatch(/^failed: .* cannot connect/);
  });

  it('carries no sockets', async () => {
    for (const target of ['www.strava.com:443', 'www.strava.com:22', `127.0.0.1:${elsewherePort}`]) {
      await expect(request(server, 'strava socket', target)).resolves.toMatch(/^failed: .* cannot connect/);
    }
    expect([...strava, ...elsewhere]).toEqual([]);
  });

  it('refuses a server that cannot prove to be Strava', async () => {
    const other = await start(impostorPort);
    await expect(request(other, 'strava', 'https://www.strava.com/')).resolves.toMatch(
      /^failed: .* certificate not valid/,
    );
    expect(elsewhere).toEqual([]);
  });

  it('is there in every process', async () => {
    const other = await start(stravaPort, 2);
    const answers = await Promise.all(
      Array.from({ length: 16 }, () => request(other, 'strava', 'https://www.strava.com/')),
    );
    expect(new Set(answers)).toEqual(new Set(['200 hello']));
  });
});
