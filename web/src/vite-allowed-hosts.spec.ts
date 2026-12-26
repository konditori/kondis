import {
  createServer as createHttpServer,
  request as httpRequest,
} from "node:http";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const findAvailablePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = createHttpServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      if (!address || typeof address === "string") {
        reject(new Error("Could not determine an available port"));
        return;
      }

      probe.close((error) => (error ? reject(error) : resolve(address.port)));
    });
  });

describe("Vite allowed hosts", () => {
  let server: ViteDevServer;

  beforeAll(async () => {
    vi.stubEnv("KONDIS_API_URL", "http://api.example.test:2293");
    const { server: options } = await import("../vite.server.ts");
    const port = await findAvailablePort();

    server = await createServer({
      configFile: false,
      optimizeDeps: { noDiscovery: true },
      server: {
        ...options,
        host: "127.0.0.1",
        port,
        strictPort: true,
      },
    });
    await server.listen();
  });

  afterAll(async () => {
    await server.close();
    vi.unstubAllEnvs();
  });

  const request = (host: string) =>
    new Promise<number>((resolve, reject) => {
      const request = httpRequest({
        host: "127.0.0.1",
        port: server.config.server.port,
        path: "/@vite/client",
        headers: { Host: host },
      });
      request.once("error", reject);
      request.once("response", (response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      });
      request.end();
    });

  it("answers under any hostname", async () => {
    const status = await request("untrusted.example.com");

    expect(status).toBe(200);
  });
});
