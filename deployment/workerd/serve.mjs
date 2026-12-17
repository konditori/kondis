import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { access, constants, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { connect, createServer } from 'node:net';
import { availableParallelism, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { isTrustedProxy, parseTrustedProxies } from './trusted-proxies.mjs';

const env = process.env;
const output = resolve(env.KONDIS_WORKERD_BUILD_DIR ?? resolve(import.meta.dirname, 'dist'));
const state = resolve(env.KONDIS_WORKERD_DATA_DIR ?? resolve(import.meta.dirname, 'data'));
const manifest = JSON.parse(await readFile(resolve(output, 'manifest.json'), 'utf8'));
const quote = JSON.stringify;
const listen = env.KONDIS_WORKERD_LISTEN ?? '127.0.0.1:8787';

let postgres;
try {
  postgres = new URL(env.KONDIS_DATABASE_URL);
  if (!['postgres:', 'postgresql:'].includes(postgres.protocol) || !postgres.hostname) throw new Error();
} catch {
  throw new Error('KONDIS_DATABASE_URL must be a PostgreSQL connection URL');
}
if (env.KONDIS_SETUP_TOKEN && (env.KONDIS_SETUP_TOKEN.length < 32 || env.KONDIS_SETUP_TOKEN.length > 512)) {
  throw new Error('KONDIS_SETUP_TOKEN must contain between 32 and 512 characters');
}
const trustedProxies = parseTrustedProxies(env.KONDIS_TRUSTED_PROXIES);
// The web Worker sends each browser's address to the API with this secret, so login, registration
// and setup are rate limited per browser. Both Workers run from this config, so a fresh secret per
// start is enough. It reaches workerd through the environment, not the config file.
env.KONDIS_WEB_PROXY_SECRET = randomBytes(32).toString('hex');

// Workers cannot keep a PostgreSQL connection between requests. A pooler such as the Compose
// file's PgBouncer keeps server connections open, so each request connects to it instead of
// starting a new PostgreSQL backend. The pooler handles TLS to PostgreSQL itself.
if (env.KONDIS_DATABASE_POOL_ADDRESS) {
  const pool = new URL(`postgres://${env.KONDIS_DATABASE_POOL_ADDRESS}`);
  postgres.hostname = pool.hostname;
  postgres.port = pool.port;
  for (const parameter of ['ssl', 'sslmode', 'sslrootcert', 'sslcert', 'sslkey', 'sslpassword', 'uselibpqcompat']) {
    postgres.searchParams.delete(parameter);
  }
  env.KONDIS_DATABASE_URL = postgres.href;
}

const processes = workerdProcesses(env.KONDIS_WORKERD_PROCESSES ?? 'auto');
const addresses = await lookup(postgres.hostname.replace(/^\[|\]$/g, ''), { all: true });
const databaseNetwork = addresses.map(({ address, family }) => `${address}/${family === 6 ? 128 : 32}`);
await mkdir(state, { recursive: true });
// Docker creates a missing bind-mounted folder owned by root, which this process cannot write to.
await access(state, constants.W_OK).catch(() => {
  const uid = process.getuid?.() ?? 'the server user';
  throw new Error(`Kondis cannot write to its data folder ${state}. On the host, give it to user ${uid}: chown -R ${uid}:${uid} <KONDIS_DATA_LOCATION>`);
});
const imageProcessor = env.KONDIS_IMAGE_PROCESSOR_ADDRESS || (await findImageProcessor());
console.log(`Image processor at ${imageProcessor}`);

// The Sharp helper: the kondis-images service under Compose, else this host.
async function findImageProcessor() {
  const compose = await lookup('kondis-images').then(() => true, () => false);
  return compose ? 'kondis-images:2294' : '127.0.0.1:2294';
}

// Each workerd process runs JavaScript on one thread. `auto` leaves half of the CPUs to
// PostgreSQL, PgBouncer and the rest of the host, and starts no more processes than the
// container's memory limit can hold.
function workerdProcesses(setting) {
  if (setting !== 'auto') {
    const count = Number(setting);
    if (!Number.isInteger(count) || count < 1 || count > 256) {
      throw new Error('KONDIS_WORKERD_PROCESSES must be auto or a whole number from 1 to 256');
    }
    return { count, reason: 'KONDIS_WORKERD_PROCESSES' };
  }
  const cpus = availableCpus();
  const byMemory = Math.max(1, Math.floor(memoryLimit() / (384 * 1024 * 1024)));
  const count = Math.max(1, Math.min(Math.floor(cpus / 2), byMemory));
  return { count, reason: `auto: ${cpus} CPUs${Number.isFinite(byMemory) ? `, memory for ${byMemory}` : ''}` };
}

function availableCpus() {
  let cpus = availableParallelism();
  const quota = readCgroup('cpu.max', (value) => {
    const [limit, period] = value.split(/\s+/);
    return limit === 'max' ? Infinity : Number(limit) / Number(period);
  }) ?? readCgroup('cpu/cpu.cfs_quota_us', (limit) => {
    const period = readCgroup('cpu/cpu.cfs_period_us', Number);
    return Number(limit) > 0 && period ? Number(limit) / period : Infinity;
  });
  if (quota && Number.isFinite(quota)) cpus = Math.min(cpus, Math.max(1, Math.ceil(quota)));
  return cpus;
}

function memoryLimit() {
  const limit = readCgroup('memory.max', (value) => (value === 'max' ? Infinity : Number(value)))
    ?? readCgroup('memory/memory.limit_in_bytes', Number);
  // cgroup v1 reports "no limit" as a number close to 2^63.
  return limit && limit < 2 ** 60 ? limit : Infinity;
}

function readCgroup(file, parse) {
  try {
    return parse(readFileSync(join('/sys/fs/cgroup', file), 'utf8').trim());
  } catch {
    return undefined;
  }
}

function modules(entries, directory) {
  const sorted = [...entries].sort((a, b) => Number(b.path === 'index.js') - Number(a.path === 'index.js'));
  if (sorted[0]?.path !== 'index.js') throw new Error(`Missing Worker entrypoint in ${directory}`);
  return sorted.map(({ path, type }) => `(name = ${quote(path)}, ${type} = embed ${quote(`${directory}/${path}`)})`).join(',\n');
}

const json = (value) => quote(quote(value));
const bucket = json({ bucket: 'kondis' });
const queues = manifest.queues.producers.map(({ binding, queue }, index) => ({ binding, props: json({ queue }), index }));
const consumers = Object.fromEntries(manifest.queues.consumers.map((queue) => [queue.queue, {
  consumer: 'API',
  maxBatchSize: queue.max_batch_size,
  maxBatchTimeout: queue.max_batch_timeout,
  maxRetries: queue.max_retries,
  retryDelay: queue.retry_delay,
  maxConcurrency: queue.max_concurrency,
  deadLetterQueue: queue.dead_letter_queue,
}]));
// Headers that only a reverse proxy may set. The "http" socket removes them, and only connections
// from KONDIS_TRUSTED_PROXIES reach the "proxied" socket, which keeps them. X-Forwarded-Proto there
// sets the protocol of the request URL.
const proxyHeaders = ['Forwarded', 'X-Forwarded-For', 'X-Forwarded-Host', 'X-Forwarded-Proto', 'X-Forwarded-Port',
  'X-Real-IP', 'CF-Connecting-IP', 'CF-Visitor', 'True-Client-IP'];
const directHttp = `(injectRequestHeaders = [${proxyHeaders.map((name) => `(name = ${quote(name)})`).join(', ')}])`;
const proxiedHttp = '(forwardedProtoHeader = "X-Forwarded-Proto")';
const assets = resolve(output, 'web/client');
const assetRules = await Promise.all(['_headers', '_redirects', '.assetsignore'].map(async (name) => {
  try {
    return await readFile(resolve(assets, name), 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  }
}));
const [headers, redirects, ignore] = assetRules;

// Durable Objects, queues, cron and stored files live in one process, the primary. With more
// than one process, the primary also serves them to the replicas over Unix sockets in a private
// directory, and the replicas bind to those sockets instead of to local state.
const internal = (run) => ({
  http: (index) => `${run}/http-${index}.sock`,
  proxied: (index) => `${run}/proxied-${index}.sock`,
  realtime: `unix:${run}/realtime.sock`,
  storage: `unix:${run}/storage.sock`,
  queue: (index) => `unix:${run}/queue-${index}.sock`,
});

// Each process listens on its own sockets in the private directory, and the supervisor passes it
// connections. The addresses here are the primary's; serve() gives each replica its own.
function config({ role, run, shared }) {
  const primary = role === 'primary';
  const address = internal(run);
  const sockets = [`(name = "http", address = ${quote(`unix:${address.http(0)}`)}, http = ${directHttp}, service = "assets")`];
  if (trustedProxies.length > 0) {
    sockets.push(`(name = "proxied", address = ${quote(`unix:${address.proxied(0)}`)}, http = ${proxiedHttp}, service = "assets")`);
  }
  if (primary && shared) {
    sockets.push(
      `(name = "realtime", address = ${quote(address.realtime)}, http = (), service = (name = "api", entrypoint = "RealtimeProxy"))`,
      `(name = "storage", address = ${quote(address.storage)}, http = (), service = (name = "r2", props = (json = ${bucket})))`,
      ...queues.map(({ props, index }) =>
        `(name = "queue-${index}", address = ${quote(address.queue(index))}, http = (), service = (name = "queues", props = (json = ${props})))`),
    );
  }
  const stateBindings = primary
    ? [
        '(name = "REALTIME", durableObjectNamespace = "RealtimeDurableObject")',
        `(name = "STORAGE_BUCKET", r2Bucket = (name = "r2", props = (json = ${bucket})))`,
        ...queues.map(({ binding, props }) => `(name = ${quote(binding)}, queue = (name = "queues", props = (json = ${props})))`),
      ]
    : [
        '(name = "REALTIME_SERVICE", service = "primary-realtime")',
        '(name = "STORAGE_BUCKET", r2Bucket = "primary-storage")',
        ...queues.map(({ binding, index }) => `(name = ${quote(binding)}, queue = "primary-queue-${index}")`),
      ];
  const stateServices = primary
    ? `
    (name = "state", disk = (path = ${quote(state)}, writable = true)),
    (name = "objects", bucket = (path = "objects", localDisk = "state")),
    (name = "r2", worker = (
      compatibilityDate = ${quote(manifest.api.compatibilityDate)},
      modules = [(name = "r2.js", bundled = "/workerd/r2.js")],
      bindings = [(name = "BLOBS", service = "objects")],
    )),
    (name = "queues", worker = (
      compatibilityDate = ${quote(manifest.api.compatibilityDate)},
      compatibilityFlags = ["service_binding_extra_handlers"],
      modules = [(name = "queues.js", bundled = "/workerd/queues.js")],
      durableObjectNamespaces = [(className = "QueueShard", uniqueKey = "kondis-queues", enableSql = true)],
      durableObjectStorage = (localDisk = "state"),
      bindings = [
        (name = "SHARD", durableObjectNamespace = "QueueShard"),
        (name = "CONSUMERS", json = ${json(consumers)}),
        (name = "API", service = "api"),
      ],
    )),
    (name = "cron", worker = (
      compatibilityDate = ${quote(manifest.api.compatibilityDate)},
      compatibilityFlags = ["service_binding_extra_handlers"],
      modules = [(name = "cron.js", bundled = "/workerd/cron.js")],
      durableObjectNamespaces = [(className = "Schedule", uniqueKey = "kondis-cron", enableSql = true)],
      durableObjectStorage = (localDisk = "state"),
      bindings = [
        (name = "SCHEDULE", durableObjectNamespace = "Schedule"),
        (name = "CRONS", json = ${json({ API: manifest.crons })}),
        (name = "API", service = "api"),
      ],
    )),`
    : `
    (name = "primary-realtime", external = (address = ${quote(internal(run).realtime)}, http = ())),
    (name = "primary-storage", external = (address = ${quote(internal(run).storage)}, http = ())),
    ${queues.map(({ index }) => `(name = "primary-queue-${index}", external = (address = ${quote(internal(run).queue(index))}, http = ()))`).join(',\n    ')},`;
  return `
using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  sockets = [${sockets.join(',\n             ')}],
  services = [
    (name = "gateway", worker = (
      compatibilityDate = ${quote(manifest.web.compatibilityDate)},
      modules = [
        (name = "gateway.mjs", esModule = embed "gateway.mjs"),
        (name = "trusted-proxies.mjs", esModule = embed "trusted-proxies.mjs"),
      ],
      bindings = [
        (name = "WEB", service = "web"),
        (name = "API", service = "api"),
        (name = "KONDIS_TRUSTED_PROXIES", text = ${quote(trustedProxies.map(({ entry }) => entry).join(','))}),
      ],
    )),
    (name = "web", worker = (
      compatibilityDate = ${quote(manifest.web.compatibilityDate)},
      modules = [${modules(manifest.web.modules, 'web/worker')}],
      bindings = [
        (name = "ASSETS", service = (name = "assets", entrypoint = "AssetWorker")),
        (name = "KONDIS_API", service = "api"),
        (name = "KONDIS_API_URL", text = "https://api.internal"),
        (name = "KONDIS_WEB_PROXY_SECRET", fromEnvironment = "KONDIS_WEB_PROXY_SECRET"),
      ],
    )),
    (name = "api", worker = (
      compatibilityDate = ${quote(manifest.api.compatibilityDate)},
      modules = [${modules(manifest.api.modules, 'api')}],
      globalOutbound = "database-network",${primary ? `
      durableObjectNamespaces = [(className = "RealtimeDurableObject", uniqueKey = "kondis-realtime", enableSql = true)],
      durableObjectStorage = (localDisk = "state"),` : ''}
      bindings = [
        (name = "KONDIS_DATABASE_URL", fromEnvironment = "KONDIS_DATABASE_URL"),
        (name = "KONDIS_SETUP_TOKEN", fromEnvironment = "KONDIS_SETUP_TOKEN"),
        (name = "KONDIS_REGISTRATION_ENABLED", fromEnvironment = "KONDIS_REGISTRATION_ENABLED"),
        # Requests reach the API only through the gateway, after the sockets have removed the
        # forwarding headers of every client that is not a trusted proxy.
        (name = "KONDIS_TRUST_PROXY_HEADERS", text = "true"),
        (name = "KONDIS_WEB_PROXY_SECRET", fromEnvironment = "KONDIS_WEB_PROXY_SECRET"),
        (name = "KONDIS_MCP_PUBLIC_URL", fromEnvironment = "KONDIS_MCP_PUBLIC_URL"),
        (name = "IMAGE_PROCESSOR", service = "images"),
        ${stateBindings.join(',\n        ')}
      ],
    )),
    (name = "assets", assets = (path = ${quote(assets)}, userWorker = "gateway",
                                config = ${json({ headers, redirects, ignore })})),
    (name = "database-network", network = (allow = ${quote(databaseNetwork)})),
    (name = "images", external = (address = ${quote(imageProcessor)}, http = ())),${stateServices}
  ],
);
`;
}

const require = createRequire(new URL('../../server/package.json', import.meta.url));
const binary = env.KONDIS_WORKERD_BIN ?? require.resolve('workerd/bin/workerd');
const run = await mkdtemp(join(tmpdir(), 'kondis-workerd-'));
const address = internal(run);
const shared = processes.count > 1;
const primaryConfig = resolve(output, 'config.capnp');
const replicaConfig = resolve(output, 'config.replica.capnp');
await writeFile(primaryConfig, config({ role: 'primary', run, shared }));
if (shared) await writeFile(replicaConfig, config({ role: 'replica', run, shared }));
const serve = (configPath, index) => [
  binary, 'serve', '--experimental', configPath,
  '--socket-addr', `http=unix:${address.http(index)}`,
  ...(trustedProxies.length > 0 ? ['--socket-addr', `proxied=unix:${address.proxied(index)}`] : []),
  ...process.argv.slice(2),
];
console.log(`Starting ${processes.count} workerd ${processes.count === 1 ? 'process' : 'processes'} (${processes.reason})`);
if (trustedProxies.length > 0) {
  console.log(`Trusting forwarding headers from ${trustedProxies.map(({ entry }) => entry).join(', ')}`);
}

const children = new Set();
let stopping = false;
let front;
const stop = (signal) => {
  stopping = true;
  front?.close();
  for (const child of children) child.kill(signal);
};
const start = (args, name) => {
  const child = spawn(args[0], args.slice(1), { env, stdio: ['ignore', 'inherit', 'inherit'] });
  children.add(child);
  child.on('exit', (code, signal) => {
    children.delete(child);
    if (!stopping) {
      console.error(`workerd ${name} exited (${signal ?? code}); stopping the others`);
      process.exitCode = 1;
      stop('SIGTERM');
    }
    if (children.size === 0) {
      rmSync(run, { recursive: true, force: true });
      process.exit();
    }
  });
};

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    if (stopping) {
      // A second signal makes workerd drain at once instead of waiting out its shutdown delay.
      for (const child of children) child.kill(signal);
      return;
    }
    stop(signal);
  });
}

// Replicas wait for the primary's sockets so that their first requests can reach it.
start(serve(primaryConfig, 0), 'primary');
const ready = address.realtime.slice('unix:'.length);
for (let index = 1; index < processes.count; index++) {
  start(['/bin/sh', '-c', 'until [ -S "$0" ]; do sleep 0.1; done; exec "$@"', ready, ...serve(replicaConfig, index)],
    `replica ${index}`);
}

// workerd does not see the address a connection comes from, so the supervisor accepts every
// connection, checks that address against KONDIS_TRUSTED_PROXIES, and passes the bytes to the
// "proxied" or "http" socket of the process with the fewest open connections.
const targets = Array.from({ length: processes.count }, (_, index) => ({
  http: address.http(index),
  proxied: address.proxied(index),
  connections: 0,
}));
let turn = 0;
const pick = () => {
  let best;
  for (let offset = 0; offset < targets.length; offset++) {
    const target = targets[(turn + offset) % targets.length];
    if (!best || target.connections < best.connections) best = target;
  }
  turn = (turn + 1) % targets.length;
  return best;
};

// Logged once per address, so that a proxy missing from KONDIS_TRUSTED_PROXIES is easy to find.
// Behind Docker's published port, a proxy on the same host connects from the network's gateway.
const forwardingHeader = /\r\n(?:forwarded|x-forwarded-[a-z]+|x-real-ip|cf-connecting-ip):/i;
const reported = new Set();
const reportForwardingHeaders = (socket) => {
  const peer = socket.remoteAddress?.replace(/^::ffff:(?=\d+\.)/, '');
  if (!peer || reported.has(peer) || reported.size >= 100) return;
  socket.once('data', (chunk) => {
    if (reported.has(peer) || !forwardingHeader.test(chunk.toString('latin1', 0, 16384))) return;
    reported.add(peer);
    console.warn(`Ignoring forwarding headers such as X-Forwarded-For from ${peer}. If it is your reverse proxy, ` +
      'add it to KONDIS_TRUSTED_PROXIES.');
  });
};

const sockets = targets.flatMap(({ http, proxied }) => (trustedProxies.length > 0 ? [http, proxied] : [http]));
while (!sockets.every((path) => existsSync(path))) {
  if (stopping) await new Promise(() => {});
  await sleep(100);
}

front = createServer({ allowHalfOpen: true, noDelay: true }, (client) => {
  const trusted = isTrustedProxy(trustedProxies, client.remoteAddress);
  if (!trusted) reportForwardingHeaders(client);
  const target = pick();
  target.connections++;
  const upstream = connect({ path: trusted ? target.proxied : target.http, allowHalfOpen: true });
  const abort = () => {
    client.destroy();
    upstream.destroy();
  };
  client.on('error', abort);
  upstream.on('error', abort);
  // A closed client cannot take the rest of a response. A closed upstream has sent all of it, so
  // the client gets it before its connection ends.
  client.on('close', () => upstream.destroy());
  upstream.on('close', () => {
    target.connections--;
    client.end();
  });
  client.pipe(upstream);
  upstream.pipe(client);
});
front.on('error', (error) => {
  console.error(`Cannot listen on ${listen}: ${error.message}`);
  process.exitCode = 1;
  stop('SIGTERM');
});
const { hostname: host, port } = new URL(`http://${listen}`);
front.listen({ host: host.replace(/^\[|\]$/g, ''), port: Number(port || 80), backlog: 1024 });
