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
const enabledAt = Date.now();
config.vars = {
  MAINTENANCE_SESSION: `${enabledAt}-${process.pid}`,
  MAINTENANCE_ENABLED_AT: String(enabledAt),
};
await runCf(["deploy"], { cwd: await writeCfProject(config, demoDirectory) });
