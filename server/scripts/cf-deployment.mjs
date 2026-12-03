import { spawn } from 'node:child_process';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const serverDir = resolve(import.meta.dirname, '..');

export function runCf(args, { cwd = serverDir, capture = false } = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [resolve(serverDir, 'node_modules/cf/bin/cf'), ...args], {
      cwd,
      env: process.env,
      stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    });
    let output = '';
    if (capture) {
      child.stdout.on('data', (chunk) => {
        output += chunk;
      });
      child.stderr.on('data', (chunk) => {
        output += chunk;
      });
    }
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`cf ${args.slice(0, 3).join(' ')} failed (${code})${output ? `: ${output.trim()}` : ''}`));
    });
  });
}

// Keep the existing deployment generator as the source for resource names and
// bindings shared with tests. Translate its output at the CLI boundary.
export async function writeCfProject(config, sourceDirectory, { extraExports = [] } = {}) {
  const directory = resolve(serverDir, '.cloudflare/projects', config.name);
  await mkdir(directory, { recursive: true });
  try {
    await symlink(resolve(serverDir, 'node_modules'), resolve(directory, 'node_modules'), 'junction');
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const { devDependencies } = JSON.parse(await readFile(resolve(serverDir, 'package.json'), 'utf8'));
  await writeFile(
    resolve(directory, 'package.json'),
    JSON.stringify({
      private: true,
      type: 'module',
      devDependencies: {
        '@cloudflare/vite-plugin': devDependencies['@cloudflare/vite-plugin'],
        vite: devDependencies.vite,
      },
    }),
  );
  const env = {};
  const add = (name, builder, value) => {
    env[name] = `bindings.${builder}(${JSON.stringify(value) ?? ''})`;
  };
  for (const [name, value] of Object.entries(config.vars ?? {})) {
    add(name, typeof value === 'string' ? 'text' : 'json', value);
  }
  for (const { binding, id } of config.hyperdrive ?? []) add(binding, 'hyperdrive', { id });
  for (const { binding, service, entrypoint } of config.services ?? []) {
    add(binding, 'worker', { worker: service, exportName: entrypoint });
  }
  for (const { binding, bucket_name } of config.r2_buckets ?? []) add(binding, 'r2', { name: bucket_name });
  for (const { binding, queue } of config.queues?.producers ?? []) add(binding, 'queue', { name: queue });
  for (const { name, class_name, script_name } of config.durable_objects?.bindings ?? []) {
    add(name, 'durableObject', { worker: script_name ?? config.name, exportName: class_name });
  }
  if (config.assets?.binding) add(config.assets.binding, 'assets');

  const worker = {
    name: config.name,
    entrypoint: resolve(sourceDirectory, config.main),
    compatibilityDate: config.compatibility_date,
    compatibilityFlags: config.compatibility_flags,
    observability: config.observability,
    cache: config.cache,
    placement: config.placement,
    workersDev: config.workers_dev ?? (config.routes?.length ? false : undefined),
    previewUrls: config.preview_urls,
    domains: config.routes?.filter(({ custom_domain }) => custom_domain).map(({ pattern }) => pattern),
    assets: config.assets && {
      htmlHandling: config.assets.html_handling,
      notFoundHandling: config.assets.not_found_handling,
      runWorkerFirst: config.assets.run_worker_first,
    },
  };
  const triggerCalls = [
    ...(config.routes ?? [])
      .filter(({ custom_domain }) => !custom_domain)
      .map(
        ({ pattern, zone_name, zone_id }) =>
          `triggers.fetch(${JSON.stringify({ pattern, zone: zone_name ?? zone_id })})`,
      ),
    ...(config.triggers?.crons ?? []).map((schedule) => `triggers.scheduled(${JSON.stringify({ schedule })})`),
    ...(config.queues?.consumers ?? []).map(
      (queue) =>
        `triggers.queue(${JSON.stringify({
          name: queue.queue,
          deadLetterQueue: queue.dead_letter_queue,
          maxBatchSize: queue.max_batch_size,
          maxBatchTimeout: queue.max_batch_timeout,
          maxRetries: queue.max_retries,
          retryDelay: queue.retry_delay,
          maxConcurrency: queue.max_concurrency,
        })})`,
    ),
  ];
  const sqliteClasses = [
    ...new Set([
      ...(config.migrations ?? []).flatMap((migration) => migration.new_sqlite_classes ?? []),
      ...extraExports,
    ]),
  ];
  const fields = (entries) =>
    entries.map(([name, expression]) => `      ${JSON.stringify(name)}: ${expression},`).join('\n');
  await writeFile(
    resolve(directory, 'cloudflare.config.ts'),
    `import { bindings, defineConfig, exports, triggers } from "cf/config";

export default defineConfig({
  worker: {
    ...${JSON.stringify(worker, null, 2)},
    env: {
${fields(Object.entries(env))}
    },
    exports: {
${fields(sqliteClasses.map((name) => [name, 'exports.durableObject({ storage: "sqlite" })']))}
    },
    triggers: [${triggerCalls.join(', ')}],
  },
});
`,
  );
  const publicDir = config.assets?.directory ? resolve(sourceDirectory, config.assets.directory) : false;
  await writeFile(
    resolve(directory, 'vite.config.ts'),
    `import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [cloudflare()],
  publicDir: ${JSON.stringify(publicDir)},
  resolve: { alias: { src: ${JSON.stringify(resolve(serverDir, 'src'))} } },
});
`,
  );
  return directory;
}
