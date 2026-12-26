import { isRedirect } from "@sveltejs/kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ secret: undefined as string | undefined }));
vi.mock("$app/env/private", () => ({
  KONDIS_API_URL: "http://api.internal:2293",
  get KONDIS_WEB_PROXY_SECRET() {
    return env.secret;
  },
}));

import { handle, handleError } from "./hooks.server";
import { RequestTimeoutError } from "./lib/request-timeout";
import { POST as proxy } from "./routes/api/[...path]/+server";
import { actions } from "./routes/login/+page.server";

const SECRET = "s".repeat(64);
const ORIGIN = "https://kondis.example";

type HandleInput = Parameters<typeof handle>[0];
type Upstream = { url: string; headers: Headers };

const event = (request: Request, address: string, platform?: unknown) => {
  const url = new URL(request.url);
  return {
    request,
    url,
    platform,
    params: { path: url.pathname.replace(/^\/api\//, "") },
    locals: {},
    cookies: { get: () => undefined, set: vi.fn() },
    getClientAddress: () => address,
    setHeaders: vi.fn(),
  };
};

/**
 * Posts the login form as a browser at `address`. SvelteKit runs the action's
 * fetch as an internal subrequest with its own synthetic request, which keeps
 * only getClientAddress from the browser, and sends it through handle and the
 * /api proxy to the API.
 */
const browserLogin = async (
  address: string,
  runtime: "node" | "worker",
): Promise<Upstream> => {
  const upstream: Upstream[] = [];
  const api = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    upstream.push({ url: request.url, headers: request.headers });
    return Promise.resolve(Response.json({ accessToken: "session-token" }));
  });
  const platform =
    runtime === "worker" ? { env: { KONDIS_API: { fetch: api } } } : undefined;
  if (runtime === "node") vi.stubGlobal("fetch", api);

  const internalFetch = async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    const subrequest = new Request(new URL(String(input), ORIGIN), init);
    return handle({
      event: event(subrequest, address, platform) as never,
      resolve: ((resolved: Parameters<typeof proxy>[0]) =>
        proxy(resolved)) as never,
    });
  };
  const form = new FormData();
  form.set("email", "user@example.com");
  form.set("password", "long enough password");
  const browserRequest = new Request(`${ORIGIN}/login?/login`, {
    method: "POST",
    body: form,
    // A browser cannot pick its own rate-limit identity.
    headers: {
      "x-kondis-client-address": "192.0.2.1",
      "x-kondis-web-proxy-secret": SECRET,
    },
  });

  try {
    await actions.login({
      request: browserRequest,
      cookies: { set: vi.fn() },
      fetch: internalFetch,
      url: new URL(browserRequest.url),
    } as never);
  } catch (error) {
    if (!isRedirect(error)) throw error;
  }

  expect(upstream).toHaveLength(1);
  return upstream[0]!;
};

describe("web-to-API client address", () => {
  beforeEach(() => {
    env.secret = SECRET;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("forwards each browser's address from form-action logins on Node", async () => {
    const first = await browserLogin("203.0.113.7", "node");
    const second = await browserLogin("198.51.100.20", "node");

    expect(first.url).toBe("http://api.internal:2293/api/v1/auth/login");
    expect(first.headers.get("x-kondis-client-address")).toBe("203.0.113.7");
    expect(second.headers.get("x-kondis-client-address")).toBe("198.51.100.20");
    expect(first.headers.get("x-kondis-web-proxy-secret")).toBe(SECRET);
  });

  it("forwards each browser's address from form-action logins on Workers", async () => {
    vi.stubEnv("DEV", false);
    const first = await browserLogin("203.0.113.7", "worker");
    const second = await browserLogin("198.51.100.20", "worker");

    expect(first.url).toBe("http://api.internal:2293/auth/login");
    expect(first.headers.get("x-kondis-client-address")).toBe("203.0.113.7");
    expect(second.headers.get("x-kondis-client-address")).toBe("198.51.100.20");
    expect(first.headers.get("x-kondis-web-proxy-secret")).toBe(SECRET);
  });

  it("replaces client-supplied identity headers on the public /api proxy", async () => {
    const upstream: Headers[] = [];
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      upstream.push(new Request(input, init).headers);
      return Promise.resolve(new Response(null, { status: 204 }));
    });
    const browserRequest = new Request(`${ORIGIN}/api/v1/auth/login`, {
      method: "POST",
      body: "{}",
      headers: {
        "x-kondis-client-address": "192.0.2.1",
        "x-kondis-web-proxy-secret": "guessed-secret",
      },
    });
    const send = () =>
      handle({
        event: event(browserRequest.clone(), "203.0.113.7") as never,
        resolve: ((resolved: Parameters<typeof proxy>[0]) =>
          proxy(resolved)) as never,
      });

    await send();
    env.secret = undefined;
    await send();

    expect(upstream[0]!.get("x-kondis-client-address")).toBe("203.0.113.7");
    expect(upstream[0]!.get("x-kondis-web-proxy-secret")).toBe(SECRET);
    // Without a configured secret the web tier sends neither header.
    expect(upstream[1]!.has("x-kondis-client-address")).toBe(false);
    expect(upstream[1]!.has("x-kondis-web-proxy-secret")).toBe(false);
  });
});

describe("preload links", () => {
  it("adds the latin font to SvelteKit's scripts and stylesheets", async () => {
    const resolve = vi.fn(async (..._: Parameters<HandleInput["resolve"]>) => {
      return new Response();
    });
    await handle({
      event: event(new Request(`${ORIGIN}/login`), "203.0.113.7") as never,
      resolve,
    });

    const preload = resolve.mock.calls[0]![1]!.preload!;
    const font = (name: string) => ({
      type: "font" as const,
      path: `_app/immutable/assets/${name}.hash.woff2`,
      filename: `src/lib/fonts/${name}.woff2`,
    });
    expect(preload({ type: "js", path: "a.js" })).toBe(true);
    expect(preload({ type: "css", path: "a.css" })).toBe(true);
    expect(preload({ type: "asset", path: "a.png" })).toBe(false);
    expect(preload(font("familjen-grotesk-latin"))).toBe(true);
    expect(preload(font("familjen-grotesk-latin-ext"))).toBe(false);
  });
});

describe("the head of a page", () => {
  const transform = async (html: string) => {
    const resolve = vi.fn(async (..._: Parameters<HandleInput["resolve"]>) => {
      return new Response();
    });
    await handle({
      event: event(new Request(`${ORIGIN}/`), "203.0.113.7") as never,
      resolve,
    });
    return resolve.mock.calls[0]![1]!.transformPageChunk!({ html, done: true });
  };

  it("asks for the font, then the stylesheets, then the scripts", async () => {
    const body = `<body><link href="./x.js" rel="modulepreload"><link href="./x.css" rel="stylesheet"></body></html>`;
    const page = await transform(`<!doctype html>
<html lang="en">
  <head>
    <link rel="icon" href="/favicon.svg" />
    <script>theme();</script>
    <link href="./font.woff2" rel="preload" as="font" type="font/woff2" crossorigin>
    <link href="./start.js" rel="modulepreload">
    <link href="./app.js" rel="modulepreload">
    <title>Kondis</title>
    <link href="./shell.css" rel="stylesheet">
    <link href="./page.css" rel="stylesheet">
  </head>
  ${body}`);

    expect(page).toBe(`<!doctype html>
<html lang="en">
  <head>
    <link rel="icon" href="/favicon.svg" />
    <script>theme();</script>
    <link href="./font.woff2" rel="preload" as="font" type="font/woff2" crossorigin>
    <link href="./shell.css" rel="stylesheet">
    <link href="./page.css" rel="stylesheet">
  <link href="./start.js" rel="modulepreload">
    <link href="./app.js" rel="modulepreload">
    <title>Kondis</title>
    </head>
  ${body}`);
  });

  it("leaves a page without scripts as it is", async () => {
    const page = `<html lang="en"><head><link href="./a.css" rel="stylesheet"></head><body><link href="./b.js" rel="modulepreload"><link href="./b.css" rel="stylesheet"></body></html>`;
    await expect(transform(page)).resolves.toBe(page);
  });
});

describe("server error hook", () => {
  it("tells the reader when the API did not answer a page's request in time", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const event = { locals: { locale: "sv" } } as never;

    expect(
      handleError({
        kind: "unknown",
        error: new RequestTimeoutError(20_000),
        event,
      }),
    ).toEqual({ message: "Servern svarade inte i tid. Försök igen." });
    expect(
      handleError({ kind: "unknown", error: new Error("boom"), event }),
    ).toBeUndefined();
    expect(console.error).toHaveBeenCalledTimes(2);
    vi.mocked(console.error).mockRestore();
  });
});
