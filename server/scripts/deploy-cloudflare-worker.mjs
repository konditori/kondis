import { runCf, writeCfProject } from './cf-deployment.mjs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const {
  generateCloudflareConfig,
  generateQueueExecutorConfig,
  parseJsonc,
} = require('./generate-cloudflare-config.cjs');

const environment = process.env.CLOUDFLARE_ENV ?? 'staging';
if (!/^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/.test(environment)) {
  throw new Error('CLOUDFLARE_ENV must be 1-32 lowercase letters, digits, or hyphens');
}
const hyperdriveId = process.env.KONDIS_HYPERDRIVE_ID;
if (!hyperdriveId) {
  throw new Error('KONDIS_HYPERDRIVE_ID is required to deploy the Worker');
}
if (!/^[a-f0-9]{32}$/i.test(hyperdriveId)) {
  throw new Error('KONDIS_HYPERDRIVE_ID must be a 32-character Cloudflare resource ID');
}
const nodeProcessorSetting = process.env.KONDIS_CLOUD_NODE_PROCESSOR_ENABLED;
if (nodeProcessorSetting && !['false', 'true'].includes(nodeProcessorSetting)) {
  throw new Error('KONDIS_CLOUD_NODE_PROCESSOR_ENABLED must be true or false when set');
}
const demoModeSetting = process.env.KONDIS_DEMO_MODE ?? 'false';
if (!['false', 'true'].includes(demoModeSetting)) {
  throw new Error('KONDIS_DEMO_MODE must be false or true when set');
}
const demoMode = demoModeSetting === 'true';

const serverDir = resolve(import.meta.dirname, '..');
const baseConfig = parseJsonc(await readFile(resolve(serverDir, 'wrangler.jsonc'), 'utf8'));
const environmentConfig = generateCloudflareConfig({
  baseConfig,
  environment,
  hyperdriveId,
  nodeProcessorEnabled: nodeProcessorSetting === 'true',
  demoMode,
});
const executorConfig = demoMode ? undefined : generateQueueExecutorConfig({ baseConfig, environment, hyperdriveId });
if (executorConfig) {
  await runCf(['deploy'], { cwd: await writeCfProject(executorConfig, serverDir) });
}
await runCf(['deploy'], { cwd: await writeCfProject(environmentConfig, serverDir) });
