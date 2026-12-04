import { lookup } from 'node:dns/promises';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const env = process.env;
const output = resolve(env.KONDIS_WORKERD_BUILD_DIR ?? resolve(import.meta.dirname, 'dist'));
const state = resolve(env.KONDIS_WORKERD_DATA_DIR ?? resolve(import.meta.dirname, 'data'));
const manifest = JSON.parse(await readFile(resolve(output, 'manifest.json'), 'utf8'));
const quote = JSON.stringify;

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

const addresses = await lookup(postgres.hostname.replace(/^\[|\]$/g, ''), { all: true });
const databaseNetwork = addresses.map(({ address, family }) => `${address}/${family === 6 ? 128 : 32}`);
await mkdir(state, { recursive: true });

function modules(entries, directory) {
  const sorted = [...entries].sort((a, b) => Number(b.path === 'index.js') - Number(a.path === 'index.js'));
  if (sorted[0]?.path !== 'index.js') throw new Error(`Missing Worker entrypoint in ${directory}`);
  return sorted.map(({ path, type }) => `(name = ${quote(path)}, ${type} = embed ${quote(`${directory}/${path}`)})`).join(',\n');
}

const json = (value) => quote(quote(value));
const queueBindings = manifest.queues.producers.map(({ binding, queue }) =>
  `(name = ${quote(binding)}, queue = (name = "queues", props = (json = ${json({ queue })})))`
);
const consumers = Object.fromEntries(manifest.queues.consumers.map((queue) => [queue.queue, {
  consumer: 'API',
  maxBatchSize: queue.max_batch_size,
  maxBatchTimeout: queue.max_batch_timeout,
  maxRetries: queue.max_retries,
  retryDelay: queue.retry_delay,
  maxConcurrency: queue.max_concurrency,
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
const config = `
using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  sockets = [(name = "http", address = ${quote(env.KONDIS_WORKERD_LISTEN ?? '127.0.0.1:8787')},
              http = ${forwardedProtocol}, service = "assets")],
  services = [
    (name = "gateway", worker = (
      compatibilityDate = ${quote(manifest.web.compatibilityDate)},
      modules = [(name = "gateway.mjs", esModule = embed "gateway.mjs")],
      bindings = [(name = "WEB", service = "web"), (name = "API", service = "api")],
    )),
    (name = "web", worker = (
      compatibilityDate = ${quote(manifest.web.compatibilityDate)},
      modules = [${modules(manifest.web.modules, 'web/worker')}],
      bindings = [
        (name = "ASSETS", service = (name = "assets", entrypoint = "AssetWorker")),
        (name = "KONDIS_API", service = "api"),
        (name = "KONDIS_API_URL", text = "https://api.internal"),
      ],
    )),
    (name = "api", worker = (
      compatibilityDate = ${quote(manifest.api.compatibilityDate)},
      modules = [${modules(manifest.api.modules, 'api')}],
      globalOutbound = "database-network",
      durableObjectNamespaces = [(className = "RealtimeDurableObject", uniqueKey = "kondis-realtime", enableSql = true)],
      durableObjectStorage = (localDisk = "state"),
      bindings = [
        (name = "KONDIS_DATABASE_URL", fromEnvironment = "KONDIS_DATABASE_URL"),
        (name = "KONDIS_SETUP_TOKEN", fromEnvironment = "KONDIS_SETUP_TOKEN"),
        (name = "KONDIS_REGISTRATION_ENABLED", fromEnvironment = "KONDIS_REGISTRATION_ENABLED"),
        (name = "KONDIS_TRUST_PROXY_HEADERS", fromEnvironment = "KONDIS_TRUST_PROXY_HEADERS"),
        (name = "KONDIS_MCP_PUBLIC_URL", fromEnvironment = "KONDIS_MCP_PUBLIC_URL"),
        (name = "REALTIME", durableObjectNamespace = "RealtimeDurableObject"),
        (name = "IMAGE_PROCESSOR", service = "images"),
        (name = "STORAGE_BUCKET", r2Bucket = (name = "r2", props = (json = ${json({ bucket: 'kondis' })}))),
        ${queueBindings.join(',\n')}
      ],
    )),
    (name = "assets", assets = (path = ${quote(assets)}, userWorker = "gateway",
                                config = ${json({ headers, redirects, ignore })})),
    (name = "database-network", network = (allow = ${quote(databaseNetwork)})),
    (name = "images", external = (address = ${quote(env.KONDIS_IMAGE_PROCESSOR_ADDRESS ?? '127.0.0.1:2294')}, http = ())),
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
    )),
  ],
);
`;
const configPath = resolve(output, 'config.capnp');
await writeFile(configPath, config);
const require = createRequire(new URL('../../server/package.json', import.meta.url));
const binary = env.KONDIS_WORKERD_BIN ?? require.resolve('workerd/bin/workerd');
process.execve(binary, [binary, 'serve', '--experimental', configPath, ...process.argv.slice(2)], env);
