import type { ServerOptions } from "vite";

const proxy = {
  target: process.env.KONDIS_API_URL ?? "http://localhost:2293",
  changeOrigin: true,
  ws: true,
};

export const proxies = {
  "/events": proxy,
  "/api/v1/events": proxy,
} satisfies ServerOptions["proxy"];

/** Kept apart from the plugins, which take seconds to load, so that a test can start Vite with these alone. */
export const server: ServerOptions = {
  allowedHosts: true,
  proxy: proxies,
  watch:
    process.env.KONDIS_VITE_USE_POLLING === "true"
      ? { usePolling: true, interval: 250 }
      : undefined,
};
