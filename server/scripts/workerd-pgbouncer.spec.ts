import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const script = resolve(import.meta.dirname, '../../deployment/workerd/pgbouncer.mjs');

// Runs the real pgbouncer.mjs with a stand-in for PgBouncer that prints the configuration it is started with.
describe('PgBouncer settings of the self-hosted server', () => {
  // Accepts any login without a password, so pgbouncer.mjs has no SCRAM parameters to ask for.
  const postgres = createServer((socket) => {
    socket.on('error', () => {});
    socket.once('data', () => socket.write(Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 0])));
  });
  let directory: string;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'kondis-pgbouncer-test-'));
    await writeFile(join(directory, 'pgbouncer'), '#!/bin/sh\nexec cat "$1"\n', { mode: 0o755 });
    await new Promise<void>((ready) => postgres.listen(0, '127.0.0.1', ready));
  });
  afterAll(async () => {
    await new Promise((closed) => postgres.close(closed));
    await rm(directory, { recursive: true, force: true });
  });

  const settings = async (env: NodeJS.ProcessEnv = {}) => {
    const { port } = postgres.address() as AddressInfo;
    const { stdout } = await promisify(execFile)(process.execPath, [script], {
      env: {
        PATH: process.env.PATH,
        TMPDIR: directory,
        KONDIS_DATABASE_URL: `postgresql://kondis:secret@127.0.0.1:${port}/kondis?sslmode=disable`,
        KONDIS_PGBOUNCER_BIN: join(directory, 'pgbouncer'),
        ...env,
      },
    });
    return Object.fromEntries(Array.from(stdout.matchAll(/^(\w+) = (.*)$/gm), ([, name, value]) => [name, value]));
  };

  it('keeps a few connections open through a quiet day', async () => {
    expect(await settings()).toMatchObject({
      pool_mode: 'session',
      default_pool_size: '20',
      min_pool_size: '5',
      server_lifetime: '86400',
      tcp_keepidle: '300',
    });
  });

  it.each([
    { size: '1', kept: '1' },
    { size: '4', kept: '4' },
    { size: '5', kept: '5' },
    { size: '60', kept: '5' },
  ])('keeps $kept of a pool of $size', async ({ size, kept }) => {
    expect(await settings({ KONDIS_PGBOUNCER_POOL_SIZE: size })).toMatchObject({
      default_pool_size: size,
      min_pool_size: kept,
    });
  });
});
