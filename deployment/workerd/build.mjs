import { execFile } from 'node:child_process';
import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';

import { writeCfProject } from '../../server/scripts/cf-deployment.mjs';

const root = resolve(import.meta.dirname, '../..');
const server = resolve(root, 'server');
const web = resolve(root, 'web');
const output = resolve(process.env.KONDIS_WORKERD_BUILD_DIR ?? resolve(import.meta.dirname, 'dist'));
const require = createRequire(import.meta.url);
const { generateCloudflareConfig, parseJsonc } = require('../../server/scripts/generate-cloudflare-config.cjs');
const apiConfig = parseJsonc(await readFile(resolve(server, 'wrangler.jsonc'), 'utf8'));
const viteProject = await writeCfProject(apiConfig, server);

async function vite(directory, args, env = process.env) {
  const localRequire = createRequire(resolve(directory, 'package.json'));
  const cli = resolve(localRequire.resolve('vite/package.json'), '../bin/vite.js');
  const { stdout, stderr } = await promisify(execFile)(process.execPath, [cli, 'build', ...args], {
    cwd: directory,
    env,
    maxBuffer: 8 * 1024 * 1024,
  });
  process.stdout.write(stdout);
  process.stderr.write(stderr);
}

try {
  await Promise.all([
    vite(viteProject, []),
    vite(web, [], { ...process.env, KONDIS_DEPLOY_TARGET: 'cloudflare' }),
  ]);
} catch (error) {
  process.stderr.write(error.stderr ?? '');
  throw error;
}

const apiOutput = resolve(viteProject, '.cloudflare/output/v1/workers/default/bundle');
const webOutput = resolve(web, '.svelte-kit/cloudflare');
// workerd reads the modules in the manifest and nothing else, so source maps would only make the image larger.
const filter = (file) => !file.endsWith('.map');
await mkdir(output, { recursive: true });
await Promise.all([
  cp(resolve(import.meta.dirname, 'gateway.mjs'), resolve(output, 'gateway.mjs')),
  cp(apiOutput, resolve(output, 'api'), { recursive: true, filter }),
  cp(webOutput, resolve(output, 'web'), { recursive: true, filter }),
]);

// workerd serves files as they are, so the gateway sends these copies to clients that accept them.
const immutable = resolve(output, 'web/client/_app/immutable');
const assets = (await readdir(immutable, { recursive: true })).filter((file) => /\.(css|js|json)$/.test(file));
await Promise.all(assets.map(async (file) => {
  const path = resolve(immutable, file);
  const contents = await readFile(path);
  const [brotli, gzipped] = await Promise.all([
    promisify(brotliCompress)(contents, { params: { [constants.BROTLI_PARAM_SIZE_HINT]: contents.length } }),
    promisify(gzip)(contents, { level: 9 }),
  ]);
  await Promise.all([writeFile(`${path}.br`, brotli), writeFile(`${path}.gz`, gzipped)]);
}));

async function modules(directory) {
  const types = new Map([['.js', 'esModule'], ['.mjs', 'esModule'], ['.wasm', 'wasm']]);
  const files = await readdir(directory, { recursive: true, withFileTypes: true });
  return files.flatMap((file) => {
    const type = types.get(file.name.slice(file.name.lastIndexOf('.')));
    return file.isFile() && type ? [{ path: relative(directory, resolve(file.parentPath, file.name)), type }] : [];
  }).sort((a, b) => a.path.localeCompare(b.path));
}

const webConfig = JSON.parse(await readFile(resolve(webOutput, 'worker/wrangler.json'), 'utf8'));
const { queues, triggers } = generateCloudflareConfig({
  baseConfig: apiConfig,
  environment: 'self-hosted',
  nodeProcessorEnabled: true,
});
await writeFile(resolve(output, 'manifest.json'), JSON.stringify({
  api: { compatibilityDate: apiConfig.compatibility_date, modules: await modules(apiOutput) },
  web: { compatibilityDate: webConfig.compatibility_date, modules: await modules(resolve(webOutput, 'worker')) },
  queues,
  crons: triggers.crons,
}, null, 2));
