import cloudflareAdapter from "@sveltejs/adapter-cloudflare";
import { readFileSync, writeFileSync } from "node:fs";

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
      const worker = readFileSync(workerPath, "utf8");
      if (!worker.includes(respondCall)) {
        throw new Error(
          "Could not pass the Worker environment to SvelteKit as event.platform",
        );
      }
      writeFileSync(
        workerPath,
        worker.replace(respondCall, respondWithPlatform),
      );
    },
  };
}
