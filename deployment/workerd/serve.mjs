import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { rmSync } from 'node:fs';
import { access, constants, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { availableParallelism, tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';

import { memoryLimit, readCgroup, v8Flags } from './memory.mjs';
import { dropRealtimeConnections } from './stop.mjs';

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
}

const processes = workerdProcesses(env.KONDIS_WORKERD_PROCESSES ?? 'auto');
const addresses = await lookup(postgres.hostname.replace(/^\[|\]$/g, ''), { all: true });
if (env.KONDIS_DATABASE_POOL_ADDRESS) {
  // Each request connects anew and would look the name up again. Only the addresses found here are allowed
  // below, so with a single one the name adds nothing.
  if (addresses.length === 1) {
    const [{ address, family }] = addresses;
    postgres.hostname = family === 6 ? `[${address}]` : address;
  }
  env.KONDIS_DATABASE_URL = postgres.href;
}
const databaseNetwork = addresses.map(({ address, family }) => `${address}/${family === 6 ? 128 : 32}`);
// The API reaches those addresses and its helpers. The one thing on the internet it needs is Strava, for people who send
// their activities there. An allowed network goes by address and not by name, so it would have to hold all of the
// internet. This is a service instead that connects to this host over HTTPS and checks its certificate, whatever host
// a request or a redirect names.
const stravaHost = 'www.strava.com';
await mkdir(state, { recursive: true });
// Docker creates a missing bind-mounted folder owned by root, which this process cannot write to.
await access(state, constants.W_OK).catch(() => {
  const uid = process.getuid?.() ?? 'the server user';
  throw new Error(`Kondis cannot write to its data folder ${state}. On the host, give it to user ${uid}: chown -R ${uid}:${uid} <KONDIS_DATA_LOCATION>`);
});
const imageProcessor = env.KONDIS_IMAGE_PROCESSOR_ADDRESS || (await findImageProcessor());
console.log(`Image processor at ${imageProcessor}`);
const videoProcessor = await findVideoProcessor(env.KONDIS_VIDEO_PROCESSOR_ADDRESS);
console.log(videoProcessor ? `Video processor at ${videoProcessor}` : 'No video processor: videos are turned off');

// The Sharp helper: the kondis-images service under Compose, else this host.
async function findImageProcessor() {
  const compose = await lookup('kondis-images').then(() => true, () => false);
  return compose ? 'kondis-images:2294' : '127.0.0.1:2294';
}

// The ffmpeg helper: the address given, the kondis-video service under Compose, or none. Without one the
// server takes no videos. "off" turns videos off even under Compose.
async function findVideoProcessor(address) {
  if (address === 'off') {
    return undefined;
  }
  if (address) {
    return address;
  }
  const compose = await lookup('kondis-video').then(() => true, () => false);
  return compose ? 'kondis-video:2296' : undefined;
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

function modules(entries, directory) {
  const sorted = [...entries].sort((a, b) => Number(b.path === 'index.js') - Number(a.path === 'index.js'));
  if (sorted[0]?.path !== 'index.js') throw new Error(`Missing Worker entrypoint in ${directory}`);
  return sorted.map(({ path, type }) => `(name = ${quote(path)}, ${type} = embed ${quote(`${directory}/${path}`)})`).join(',\n');
}

const json = (value) => quote(quote(value));
const bucket = json({ bucket: 'kondis' });
const queues = manifest.queues.producers.map(({ binding, queue }, index) => ({ binding, props: json({ queue }), index }));
// A message here names no job. It wakes its queue, and the API then takes the queue's ready jobs from PostgreSQL
// and runs them until none is left (server/src/cloudflare/queue-runs.ts). So every waiting message goes out at
// once, in one batch, and there is no concurrency limit: with one, workerd holds back a wake-up until the run
// that an earlier one started has ended, and the queue's other processes would sit idle meanwhile.
// A delivery lasts as long as the run it starts, and workerd gives it ten minutes. Once workerd has been
// delivering for five, it also starts no new delivery until those it has are over. So the server ends a run after
// a few minutes and wakes the queue for the next (QUEUE_RUN_BUDGET_MS).
const consumers = Object.fromEntries(manifest.queues.consumers.map((queue) => [queue.queue, {
  consumer: 'API',
  maxBatchSize: 100,
  maxBatchTimeout: 0,
  maxRetries: queue.max_retries,
  retryDelay: queue.retry_delay,
  deadLetterQueue: queue.dead_letter_queue,
}]));
const forwardedProtocol = env.KONDIS_TRUST_PROXY_HEADERS === 'true'
  ? '(forwardedProtoHeader = "X-Forwarded-Proto")' : '()';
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
// The gateway answers these paths first, with the compressed copies that build.mjs made.
const assetConfig = { headers, redirects, ignore, run_worker_first: ['/_app/immutable/*'] };

// Durable Objects, queues and cron live in one process, the primary. With more than one process,
// the primary also serves them to the replicas over Unix sockets in a private directory, and the
// replicas bind to those sockets instead of to local state. Each replica in turn serves a socket on
// which the primary asks it to run jobs, so background work uses every process and not only the
// primary's one thread.
//
// Stored files are the exception: every process opens the store on disk itself. It is made for
// that, with writes renamed into place and records swapped under a file lock, and it keeps the
// primary's thread out of the way of every file a replica reads.
//
// The primary has its realtime socket even without replicas: it is also how this deployment has the
// realtime connections dropped when it stops (stop.mjs).
const internal = (run) => ({
  realtime: `unix:${run}/realtime.sock`,
  queue: (index) => `unix:${run}/queue-${index}.sock`,
  jobs: (replica) => `unix:${run}/jobs-${replica}.sock`,
});

const flags = v8Flags({ limit: memoryLimit(), total: totalmem(), processes: processes.count });

// `replica` is the replica's number, from 1; `replicas` is how many the primary has.
function config({ role, run, replica, replicas = 0 }) {
  const primary = role === 'primary';
  const sockets = [`(name = "http", address = ${quote(listen)}, http = ${forwardedProtocol}, service = "assets")`];
  const runners = primary ? Array.from({ length: replicas }, (_, index) => index + 1) : [];
  if (primary) {
    sockets.push(
      `(name = "realtime", address = ${quote(internal(run).realtime)}, http = (), service = (name = "api", entrypoint = "RealtimeProxy"))`,
    );
  }
  if (runners.length > 0) {
    sockets.push(
      ...queues.map(({ props, index }) =>
        `(name = "queue-${index}", address = ${quote(internal(run).queue(index))}, http = (), service = (name = "queues", props = (json = ${props})))`),
    );
  }
  if (!primary) {
    sockets.push(
      `(name = "jobs", address = ${quote(internal(run).jobs(replica))}, http = (), service = (name = "api", entrypoint = "JobRunner"))`,
    );
  }
  const stateBindings = primary
    ? [
        '(name = "REALTIME", durableObjectNamespace = "RealtimeDurableObject")',
        ...queues.map(({ binding, props }) => `(name = ${quote(binding)}, queue = (name = "queues", props = (json = ${props})))`),
        ...runners.map((number) => `(name = "JOB_RUNNER_${number}", service = "replica-jobs-${number}")`),
      ]
    : [
        '(name = "REALTIME_SERVICE", service = "primary-realtime")',
        ...queues.map(({ binding, index }) => `(name = ${quote(binding)}, queue = "primary-queue-${index}")`),
      ];
  const stateServices = primary
    ? `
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
    )),${runners.map((number) => `
    (name = "replica-jobs-${number}", external = (address = ${quote(internal(run).jobs(number))}, http = ())),`).join('')}`
    : `
    (name = "primary-realtime", external = (address = ${quote(internal(run).realtime)}, http = ())),
    ${queues.map(({ index }) => `(name = "primary-queue-${index}", external = (address = ${quote(internal(run).queue(index))}, http = ()))`).join(',\n    ')},`;
  return `
using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (${flags.length > 0 ? `
  v8Flags = [${flags.map(quote).join(', ')}],` : ''}
  sockets = [${sockets.join(',\n             ')}],
  services = [
    (name = "gateway", worker = (
      compatibilityDate = ${quote(manifest.web.compatibilityDate)},
      modules = [(name = "gateway.mjs", esModule = embed "gateway.mjs")],
      bindings = [
        (name = "ASSETS", service = (name = "assets", entrypoint = "AssetWorker")),
        (name = "WEB", service = "web"),
        (name = "API", service = "api"),
        (name = "KONDIS_TRUST_PROXY_HEADERS", fromEnvironment = "KONDIS_TRUST_PROXY_HEADERS"),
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
        (name = "KONDIS_TRUST_PROXY_HEADERS", fromEnvironment = "KONDIS_TRUST_PROXY_HEADERS"),
        (name = "KONDIS_WEB_PROXY_SECRET", fromEnvironment = "KONDIS_WEB_PROXY_SECRET"),
        (name = "KONDIS_MCP_PUBLIC_URL", fromEnvironment = "KONDIS_MCP_PUBLIC_URL"),
        (name = "IMAGE_PROCESSOR", service = "images"),${videoProcessor ? `
        (name = "VIDEO_PROCESSOR", service = "videos"),` : ''}
        (name = "STRAVA", service = "strava"),
        (name = "STORAGE_BUCKET", r2Bucket = (name = "r2", props = (json = ${bucket}))),
        ${stateBindings.join(',\n        ')}
      ],
    )),
    (name = "assets", assets = (path = ${quote(assets)}, userWorker = "gateway",
                                config = ${json(assetConfig)})),
    (name = "database-network", network = (allow = ${quote(databaseNetwork)})),
    (name = "strava", external = (address = "${stravaHost}:443", https = (
      certificateHost = "${stravaHost}",
      tlsOptions = (trustBrowserCas = true),
    ))),
    (name = "state", disk = (path = ${quote(state)}, writable = true)),
    (name = "objects", bucket = (path = "objects", localDisk = "state")),
    (name = "r2", worker = (
      compatibilityDate = ${quote(manifest.api.compatibilityDate)},
      modules = [(name = "r2.js", bundled = "/workerd/r2.js")],
      bindings = [(name = "BLOBS", service = "objects")],
    )),
    (name = "images", external = (address = ${quote(imageProcessor)}, http = ())),${videoProcessor ? `
    (name = "videos", external = (address = ${quote(videoProcessor)}, http = ())),` : ''}${stateServices}
  ],
);
`;
}

const require = createRequire(new URL('../../server/package.json', import.meta.url));
const binary = env.KONDIS_WORKERD_BIN ?? require.resolve('workerd/bin/workerd');
const serve = (configPath) => [binary, 'serve', '--experimental', configPath, ...process.argv.slice(2)];
console.log(`Starting ${processes.count} workerd ${processes.count === 1 ? 'process' : 'processes'} (${processes.reason})`);

// A read-only container may have no temporary folder. The build folder is written to in any case.
const run = await mkdtemp(join(tmpdir(), 'kondis-workerd-')).catch(() => mkdtemp(join(output, 'run-')));
const realtime = internal(run).realtime.slice('unix:'.length);
const primaryConfig = resolve(output, 'config.capnp');

// Watches over a single workerd process: a shell, because this process would keep some 40 MB for as long as the
// server runs. It has the realtime connections dropped before it passes SIGTERM on, ends workerd at once on SIGINT
// as workerd itself does, and exits as workerd did. A trap interrupts `wait`, which then has to be called again.
const superviseOne = `
node=$1 stop=$2 realtime=$3
shift 3
"$@" & child=$!
trap 'again=1; "$node" "$stop" "$realtime"; kill -TERM $child' TERM
trap 'again=1; interrupted=130; kill -KILL $child' INT
again=1
while [ "$again" ]; do again=; wait $child; code=$?; done
rm -rf "\${realtime%/*}"
exit \${interrupted:-$code}`;

if (processes.count === 1) {
  await writeFile(primaryConfig, config({ role: 'primary', run }));
  process.execve('/bin/sh', [
    '/bin/sh', '-c', superviseOne, 'kondis',
    process.execPath, resolve(import.meta.dirname, 'stop.mjs'), realtime,
    ...serve(primaryConfig),
  ], env);
}

const replicaConfig = (replica) => resolve(output, `config.replica-${replica}.capnp`);
await writeFile(primaryConfig, config({ role: 'primary', run, replicas: processes.count - 1 }));
for (let replica = 1; replica < processes.count; replica++) {
  await writeFile(replicaConfig(replica), config({ role: 'replica', run, replica }));
}

// Each process gets its own listening socket on the same address, and the kernel spreads new
// connections across them (SO_REUSEPORT). With one shared socket, the process that is already
// awake tends to accept everything, and keep-alive connections then stay with it. The supervisor
// binds the sockets and hands each child one as fd 3.
const { hostname: host, port } = new URL(`http://${listen}`);
const servers = await Promise.all(Array.from({ length: processes.count }, () => new Promise((resolveListen, reject) => {
  const server = createServer();
  server.once('error', reject);
  server.listen({ host: host.replace(/^\[|\]$/g, ''), port: Number(port || 80), backlog: 1024, reusePort: true }, () =>
    resolveListen(server));
})));

const children = new Set();
let stopping = false;
const stop = async (signal) => {
  stopping = true;
  if (signal === 'SIGTERM') await dropRealtimeConnections(realtime);
  for (const child of children) child.kill(signal);
};
const start = (args, name, server) => {
  const child = spawn(args[0], args.slice(1), { env, stdio: ['ignore', 'inherit', 'inherit', server._handle.fd] });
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

// Spawning every child before this callback returns means the supervisor itself never accepts a
// connection. Replicas wait for the primary's sockets so that their first requests can reach it.
start([...serve(primaryConfig), '--socket-fd', 'http=3'], 'primary', servers[0]);
for (let index = 1; index < processes.count; index++) {
  start([
    '/bin/sh', '-c', 'until [ -S "$0" ]; do sleep 0.1; done; exec "$@"', realtime,
    ...serve(replicaConfig(index)), '--socket-fd', 'http=3',
  ], `replica ${index}`, servers[index]);
}
for (const server of servers) server.close();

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
