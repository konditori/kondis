import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import {
  runCf,
  writeCfProject,
} from "../../../server/scripts/cf-deployment.mjs";

const require = createRequire(import.meta.url);
const {
  parseJsonc,
} = require("../../../server/scripts/generate-cloudflare-config.cjs");

if (process.argv[2] !== "enable") {
  throw new Error("Usage: maintenance.sh enable");
}

const demoDirectory = resolve(import.meta.dirname, "..");
const config = parseJsonc(
  await readFile(resolve(demoDirectory, "wrangler-maintenance.jsonc"), "utf8"),
);

// The maintenance Worker binds the API Worker, so it cannot deploy before the
// first demo deploy has created it. With nothing deployed there is also nothing
// to put into maintenance.
async function workerExists(name) {
  const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token } =
    process.env;
  if (!account || !token) throw new Error("Missing Cloudflare credentials");
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${account}/workers/scripts/${name}/settings`,
    {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(20_000),
    },
  );
  if (response.status === 404) return false;
  if (!response.ok) {
    throw new Error(`Checking Worker ${name} returned HTTP ${response.status}`);
  }
  return true;
}

for (const { service } of config.services ?? []) {
  if (!(await workerExists(service))) {
    console.log(
      `Worker ${service} is not deployed yet; skipping maintenance mode`,
    );
    process.exit(0);
  }
}
const enabledAt = Date.now();
config.vars = {
  MAINTENANCE_SESSION: `${enabledAt}-${process.pid}`,
  MAINTENANCE_ENABLED_AT: String(enabledAt),
};
await runCf(["deploy"], { cwd: await writeCfProject(config, demoDirectory) });
