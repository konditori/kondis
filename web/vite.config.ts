import nodeAdapter from "@sveltejs/adapter-node";
import { vitePreprocess } from "@sveltejs/vite-plugin-svelte";
import cloudflareAdapter from "./cloudflare-adapter.js";
import { sveltekit } from "@sveltejs/kit/vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, type Plugin } from "vite";

const proxy = {
  target: process.env.KONDIS_API_URL ?? "http://localhost:2293",
  changeOrigin: true,
  ws: true,
};

// kumo-svelte 0.18+ publishes components that import "../../../../dist/...",
// a path that only resolves inside its own repository. Point those imports
// back into the installed package.
const kumoMarker = "/kumo-svelte/dist/";
const kumoDistImports = {
  name: "kondis:kumo-dist-imports",
  resolveId(
    this: {
      resolve: (
        source: string,
        importer?: string,
        options?: { skipSelf?: boolean },
      ) => Promise<unknown>;
    },
    source: string,
    importer: string | undefined,
  ) {
    if (!importer?.includes(kumoMarker) || !/^(\.\.\/)+dist\//.test(source))
      return null;
    const packageRoot = importer.slice(
      0,
      importer.indexOf(kumoMarker) + "/kumo-svelte/".length,
    );
    return this.resolve(
      packageRoot + source.replace(/^(\.\.\/)+/, ""),
      importer,
      { skipSelf: true },
    );
  },
};

const adapter =
  process.env.KONDIS_DEPLOY_TARGET === "cloudflare"
    ? cloudflareAdapter
    : nodeAdapter;

export default defineConfig({
  plugins: [
    { ...kumoDistImports, enforce: "pre" } as Plugin,
    tailwindcss(),
    sveltekit({
      preprocess: vitePreprocess({ script: true }),
      adapter: adapter(),
    }),
  ],
  // The dev dependency optimizer bundles kumo-svelte without Vite plugins.
  optimizeDeps: {
    rolldownOptions: { plugins: [kumoDistImports] },
  },
  environments: {
    client: {
      build: {
        rolldownOptions: {
          output: {
            // Self-hosted servers speak HTTP/1.1, where many small files queue
            // behind each other. Put what most routes share in one file.
            codeSplitting: { groups: [{ name: "shell", minShareCount: 10 }] },
          },
        },
      },
    },
  },
  server: {
    allowedHosts: true,
    proxy: {
      "/events": proxy,
      "/api/v1/events": proxy,
    },
    watch:
      process.env.KONDIS_VITE_USE_POLLING === "true"
        ? { usePolling: true, interval: 250 }
        : undefined,
  },
  preview: {
    proxy: {
      "/events": proxy,
      "/api/v1/events": proxy,
    },
  },
});
