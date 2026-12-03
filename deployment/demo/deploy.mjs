import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { cleanStagedDemoMedia, stageDemoMedia } from "./media.mjs";

const args = process.argv.slice(2).filter((argument) => argument !== "--");
if (args.some((argument) => argument !== "--dry-run")) {
  throw new Error("Usage: mise run deploy:demo -- [--dry-run]");
}
if (!/^[a-f0-9]{32}$/i.test(process.env.KONDIS_HYPERDRIVE_ID ?? "")) {
  throw new Error("KONDIS_HYPERDRIVE_ID must be a 32-character Hyperdrive ID");
}

const root = fileURLToPath(new URL("../../", import.meta.url));
const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
const run = (command, env = process.env) =>
  execFileSync(pnpm, command, { cwd: root, env, stdio: "inherit" });

try {
  await stageDemoMedia();
  run(["--filter", "@kondis/sdk", "run", "build"]);
  run(["--filter", "@kondis/web", "run", "build"], {
    ...process.env,
    KONDIS_DEPLOY_TARGET: "cloudflare",
  });
  run(["--dir", "server/demo-preview", "exec", "cf", "deploy", ...args]);
} finally {
  await cleanStagedDemoMedia();
}
