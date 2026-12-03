import cloudflareAdapter from "@sveltejs/adapter-cloudflare";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const maintenanceWorkerPath = new URL(
  "../deployment/demo/maintenance-worker.ts",
  import.meta.url,
);

// adapter-cloudflare 9 no longer forwards the Worker environment to SvelteKit as
// `event.platform`. Kondis reads its service binding and demo flag from there and
// also runs on adapter-node, so the generated Worker passes it through explicitly.
const respondCall = "return await server.respond(req, {";
const respondWithPlatform = `${respondCall}\n\t\t\tplatform: { env },`;

/**
 * @param {import("@sveltejs/adapter-cloudflare").AdapterOptions} [options]
 * @returns {import("@sveltejs/kit").Adapter}
 */
export default function kondisCloudflareAdapter(options) {
  const adapter = cloudflareAdapter(options);

  return {
    ...adapter,
    /** @param {import("@sveltejs/kit").Builder} builder */
    async adapt(builder) {
      await adapter.adapt(builder);

      const workerPath = `${builder.getBuildDirectory("cloudflare")}/worker/index.js`;
      let worker = readFileSync(workerPath, "utf8");
      if (!worker.includes(respondCall)) {
        throw new Error(
          "Could not pass the Worker environment to SvelteKit as event.platform",
        );
      }
      worker = worker.replace(respondCall, respondWithPlatform);

      if (process.env.KONDIS_DEMO_MODE === "true") {
        const maintenanceImportPath = path
          .relative(path.dirname(workerPath), maintenanceWorkerPath.pathname)
          .split(path.sep)
          .join("/");
        const normalizedMaintenanceImportPath =
          maintenanceImportPath.startsWith(".")
            ? maintenanceImportPath
            : `./${maintenanceImportPath}`;

        // The maintenance Worker temporarily uses the stable web Worker name.
        // Keep exporting its Durable Object class when the application replaces
        // that Worker, otherwise Cloudflare rejects the new version because the
        // existing Durable Object is still registered to this script.
        worker += `\nexport { MaintenanceTimerDurableObject } from "${normalizedMaintenanceImportPath}";\n`;
      }

      writeFileSync(workerPath, worker);
    },
  };
}
