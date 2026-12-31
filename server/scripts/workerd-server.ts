import { spawn } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const deployment = resolve(import.meta.dirname, '../../deployment/workerd');
const API = `import { DurableObject } from 'cloudflare:workers';
  export class RealtimeDurableObject extends DurableObject {}
  export const RealtimeProxy = { fetch: () => new Response() };
  export default { fetch: () => new Response('api answers') };`;

/**
Starts the real serve.mjs and the pinned workerd, with a stand-in for the built app, on a computer that says it has
`total` bytes of memory. serve.mjs passes `args` on to workerd. The caller runs the `cleanups` in reverse when it is
done, also when this throws.
*/
export const startServer = async (
  cleanups: (() => Promise<unknown>)[],
  { total = 32 * 1024 ** 3, processes = 1, api = API, args = [] as string[], env = {} } = {},
) => {
  const directory = await mkdtemp(join(tmpdir(), 'kondis-workerd-test-'));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const build = join(directory, 'build');
  for (const folder of ['api', 'web/worker', 'web/client']) {
    await mkdir(join(build, folder), { recursive: true });
  }
  const worker = { compatibilityDate: '2026-09-04', modules: [{ path: 'index.js', type: 'esModule' }] };
  const queues = {
    producers: [{ binding: 'STORAGE_QUEUE', queue: 'storage' }],
    consumers: [{ queue: 'storage', max_retries: 3, retry_delay: 1, dead_letter_queue: 'storage-dlq' }],
  };
  await writeFile(join(build, 'manifest.json'), JSON.stringify({ api: worker, web: worker, queues, crons: [] }));
  await writeFile(join(build, 'api/index.js'), api);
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
    ['--import', `data:text/javascript,${encodeURIComponent(memory)}`, join(deployment, 'serve.mjs'), ...args],
    {
      env: {
        PATH: process.env.PATH,
        TMPDIR: directory,
        KONDIS_DATABASE_URL: 'postgresql://kondis@127.0.0.1:5432/kondis',
        KONDIS_WORKERD_BUILD_DIR: build,
        KONDIS_WORKERD_DATA_DIR: join(directory, 'data'),
        KONDIS_WORKERD_LISTEN: `127.0.0.1:${port}`,
        KONDIS_WORKERD_PROCESSES: String(processes),
        KONDIS_VIDEO_PROCESSOR_ADDRESS: 'off',
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      // A group of its own, so that what it started ends with it.
      detached: true,
    },
  );
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  let running = true;
  const exited = new Promise<number | null>((done) =>
    child.once('close', (code) => {
      running = false;
      done(code);
    }),
  );
  cleanups.push(() => {
    if (running) {
      process.kill(-child.pid!, 'SIGKILL');
    }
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
    child,
    directory,
    exited,
    get,
    port,
    config: await readFile(join(build, 'config.capnp'), 'utf8'),
  };
};
