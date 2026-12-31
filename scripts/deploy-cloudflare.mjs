import { runCf, writeCfProject } from "../server/scripts/cf-deployment.mjs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const serverDir = resolve(rootDir, "server");
const webDir = resolve(rootDir, "web");
const pnpmCommand = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
const environmentPattern = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;
const hyperdrivePattern = /^[a-f0-9]{32}$/i;
const hostnamePattern =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;

const usage =
  () => `Usage: mise run deploy:cloudflare -- <environment> [--dry-run]

Required environment:
  KONDIS_HYPERDRIVE_ID  Hyperdrive ID for this deployment

Examples:
  mise run deploy:cloudflare -- worker-name
  mise run deploy:cloudflare -- worker-name --dry-run
`;

const run = (cwd, args, { env = process.env } = {}) =>
  new Promise((resolvePromise, reject) => {
    const child = spawn(pnpmCommand, args, {
      cwd,
      env: Object.fromEntries(
        Object.entries(env).filter(([key]) => key !== "CLOUDFLARE_ENV"),
      ),
      stdio: "inherit",
    });

    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolvePromise();
        return;
      }
      reject(new Error(`pnpm ${args.join(" ")} failed with exit code ${code}`));
    });
  });

const isAlreadyExistsError = (error) =>
  /already exists|already been created|already in use|already taken|code:\s*(?:10004|11009)/i.test(
    String(error?.message ?? error),
  );

const createResource = async (kind, name, args) => {
  console.log(`Creating ${kind}: ${name}`);
  try {
    await runCf(args, { capture: true });
    console.log(`${kind} created: ${name}`);
  } catch (error) {
    if (!isAlreadyExistsError(error)) throw error;
    console.log(`${kind} already exists: ${name}`);
  }
};

const readJsonc = async (path, parseJsonc) =>
  parseJsonc(await readFile(path, "utf8"));

const parseArguments = () => {
  const argumentsList = process.argv.slice(2);
  const dryRun = argumentsList.includes("--dry-run");
  const positional = argumentsList.filter(
    (argument) => argument !== "--dry-run",
  );

  if (positional.includes("--help") || positional.includes("-h")) {
    console.log(usage());
    process.exit(0);
  }
  if (positional.length > 1)
    throw new Error(`Expected one environment name.\n\n${usage()}`);

  const environment = positional[0] || process.env.CLOUDFLARE_ENV;
  if (!environment || !environmentPattern.test(environment)) {
    throw new Error(
      `Invalid or missing environment. Use a lowercase name such as "worker-name".\n\n${usage()}`,
    );
  }

  const hyperdriveId = process.env.KONDIS_HYPERDRIVE_ID;
  if (!hyperdriveId || !hyperdrivePattern.test(hyperdriveId)) {
    throw new Error(
      "KONDIS_HYPERDRIVE_ID must be a 32-character Hyperdrive ID. " +
        "Hyperdrive and Cloudflare Access are not provisioned by this script.",
    );
  }

  const nodeProcessorEnabled =
    process.env.KONDIS_CLOUD_NODE_PROCESSOR_ENABLED || "false";
  if (!["true", "false"].includes(nodeProcessorEnabled)) {
    throw new Error(
      "KONDIS_CLOUD_NODE_PROCESSOR_ENABLED must be either true or false.",
    );
  }

  const webHostname = process.env.KONDIS_WEB_HOSTNAME;
  const webRouteMode = process.env.KONDIS_WEB_ROUTE_MODE || "custom-domain";
  const webZoneName = process.env.KONDIS_WEB_ZONE_NAME;
  if (webHostname && !hostnamePattern.test(webHostname)) {
    throw new Error(`KONDIS_WEB_HOSTNAME is invalid: ${webHostname}`);
  }
  if (!["custom-domain", "route"].includes(webRouteMode)) {
    throw new Error("KONDIS_WEB_ROUTE_MODE must be custom-domain or route.");
  }
  if (
    webRouteMode === "route" &&
    (!webZoneName || !hostnamePattern.test(webZoneName))
  ) {
    throw new Error("KONDIS_WEB_ZONE_NAME is required for a Worker route.");
  }
  return {
    environment,
    dryRun,
    hyperdriveId,
    nodeProcessorEnabled: nodeProcessorEnabled === "true",
    webHostname,
    webRouteMode,
    webZoneName,
  };
};

const main = async () => {
  const {
    environment,
    dryRun,
    hyperdriveId,
    nodeProcessorEnabled,
    webHostname,
    webRouteMode,
    webZoneName,
  } = parseArguments();
  const require = createRequire(
    resolve(serverDir, "scripts/generate-cloudflare-config.cjs"),
  );
  const {
    generateCloudflareConfig,
    generateQueueExecutorConfig,
    parseJsonc,
  } = require(resolve(serverDir, "scripts/generate-cloudflare-config.cjs"));

  const apiBaseConfig = await readJsonc(
    resolve(serverDir, "wrangler.jsonc"),
    parseJsonc,
  );
  const webBaseConfig = await readJsonc(
    resolve(webDir, "wrangler.jsonc"),
    parseJsonc,
  );
  const apiConfig = generateCloudflareConfig({
    baseConfig: apiBaseConfig,
    environment,
    hyperdriveId,
    nodeProcessorEnabled,
  });
  const executorConfig = generateQueueExecutorConfig({
    baseConfig: apiBaseConfig,
    environment,
    hyperdriveId,
  });
  const apiWorkerName = apiConfig.name;
  const webConfig = {
    ...webBaseConfig,
    name: `${webBaseConfig.name}-${environment}`,
    ...(webHostname
      ? {
          routes: [
            webRouteMode === "route"
              ? { pattern: `${webHostname}/*`, zone_name: webZoneName }
              : { pattern: webHostname, custom_domain: true },
          ],
        }
      : {}),
    services: (webBaseConfig.services || []).map((service) =>
      service.binding === "KONDIS_API"
        ? { ...service, service: apiWorkerName }
        : service,
    ),
  };

  const apiProject = await writeCfProject(apiConfig, serverDir);
  const executorProject = await writeCfProject(executorConfig, serverDir);
  const webBuildDir = resolve(webDir, ".svelte-kit/cloudflare");
  webConfig.main = resolve(webBuildDir, "worker/index.js");
  webConfig.assets = {
    ...webConfig.assets,
    directory: resolve(webBuildDir, "client"),
  };
  const webProject = await writeCfProject(webConfig, webDir);

  const bucketNames = (apiConfig.r2_buckets || [])
    .map(({ bucket_name }) => bucket_name)
    .filter(Boolean);
  const queueNames = [
    ...new Set(
      (apiConfig.queues?.consumers || [])
        .map(({ queue }) => queue)
        .filter(Boolean),
    ),
  ];

  console.log(`Cloudflare environment: ${environment}`);
  console.log(`API Worker: ${apiWorkerName}`);
  console.log(`Queue executor: ${executorConfig.name}`);
  console.log(`Web Worker: ${webConfig.name}`);
  console.log(
    `Hyperdrive: ${hyperdriveId.slice(0, 6)}…${hyperdriveId.slice(-4)}`,
  );
  console.log(`R2 buckets: ${bucketNames.join(", ") || "none"}`);
  console.log(`Queues: ${queueNames.join(", ") || "none"}`);
  console.log(`Generated API config: ${apiProject}`);
  console.log(`Generated queue executor config: ${executorProject}`);
  console.log(`Generated web config: ${webProject}`);

  if (dryRun) {
    console.log(
      "Dry run: skipping resource provisioning, build, and deployment.",
    );
    return;
  }

  for (const name of bucketNames) {
    await createResource("R2 bucket", name, [
      "r2",
      "buckets",
      "create",
      "--name",
      name,
    ]);
  }
  for (const name of queueNames) {
    await createResource("Queue", name, [
      "queues",
      "create",
      "--queue-name",
      name,
    ]);
  }

  console.log(`Deploying queue executor first: ${executorConfig.name}`);
  await runCf(["deploy"], { cwd: executorProject });

  console.log(`Deploying API Worker: ${apiWorkerName}`);
  await runCf(["deploy"], { cwd: apiProject });

  console.log("Building SDK");
  await run(rootDir, ["--filter", "@kondis/sdk", "run", "build"]);

  console.log(`Building web Worker: ${webConfig.name}`);
  await run(webDir, ["run", "build"], {
    env: { ...process.env, KONDIS_DEPLOY_TARGET: "cloudflare" },
  });

  console.log(`Deploying web Worker: ${webConfig.name}`);
  await runCf(["deploy"], { cwd: webProject });
  console.log("Cloudflare deployment complete.");
};

main().catch((error) => {
  console.error(`[deploy:cloudflare] ${error.message}`);
  process.exitCode = 1;
});
