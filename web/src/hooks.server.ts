import type { Handle, HandleServerError } from "@sveltejs/kit/hooks";
import type { RequestEvent } from "@sveltejs/kit";
import { KONDIS_WEB_PROXY_SECRET } from "$app/env/private";
import { fetchResponse, runRequest } from "#lib/effect.ts";
import { apiUrl } from "#lib/server/api.ts";
import { resolveLocale } from "#lib/locale.ts";
import { translate } from "#lib/i18n.ts";
import { isRequestTimeout } from "#lib/request-timeout.ts";

const CLIENT_ADDRESS_HEADER = "x-kondis-client-address";
const WEB_PROXY_SECRET_HEADER = "x-kondis-web-proxy-secret";

const clientAddress = (event: RequestEvent): string | undefined => {
  try {
    return event.getClientAddress() || undefined;
  } catch {
    return undefined;
  }
};

/**
 * Tell the API which browser it is serving. Every hop to the API drops the
 * browser's address, so the API would otherwise count all web users against
 * one rate-limit bucket. The API trusts the address only with the shared
 * secret, and client-supplied copies of either header are always removed.
 * SvelteKit carries getClientAddress into form-action subrequests.
 */
const setWebClientHeaders = (headers: Headers, event: RequestEvent) => {
  headers.delete(CLIENT_ADDRESS_HEADER);
  headers.delete(WEB_PROXY_SECRET_HEADER);
  const address = KONDIS_WEB_PROXY_SECRET ? clientAddress(event) : undefined;
  if (KONDIS_WEB_PROXY_SECRET && address) {
    headers.set(CLIENT_ADDRESS_HEADER, address);
    headers.set(WEB_PROXY_SECRET_HEADER, KONDIS_WEB_PROXY_SECRET);
  }
};

/**
 * A page can be read without its scripts, but it stays blank until its last stylesheet is there.
 * SvelteKit lists the stylesheets after some 35 scripts, and a slow line then carries those first.
 * The font stays ahead of both: text that is drawn before it is there moves when it arrives.
 */
const stylesFirst = (html: string) => {
  const end = html.indexOf("</head>");
  const start = html.search(/<link [^>]*rel="modulepreload"/);
  if (start < 0 || start > end) return html;
  let styles = "";
  const rest = html
    .slice(start, end)
    .replace(/<link [^>]*rel="stylesheet"[^>]*>\s*/g, (link) => {
      styles += link;
      return "";
    });
  return html.slice(0, start) + styles + rest + html.slice(end);
};

export const handle: Handle = async ({ event, resolve }) => {
  event.locals.locale = resolveLocale(
    event.request.headers.get("accept-language"),
    event.cookies.get("kondis_locale"),
  );
  const token = event.cookies.get("kondis_session");
  const service = import.meta.env.DEV
    ? undefined
    : event.platform?.env?.KONDIS_API;
  const pathname = new URL(event.request.url).pathname;
  if (
    pathname === "/mcp" ||
    pathname.startsWith("/mcp/") ||
    pathname.startsWith("/oauth/") ||
    pathname.startsWith("/.well-known/oauth-")
  ) {
    if (service) {
      const headers = new Headers(event.request.headers);
      setWebClientHeaders(headers, event);
      return service.fetch(new Request(event.request, { headers }));
    }
    const target = apiUrl(pathname);
    target.search = event.url.search;
    const headers = new Headers(event.request.headers);
    setWebClientHeaders(headers, event);
    // Overwrite client-supplied forwarding headers at the trusted proxy boundary.
    headers.set("x-forwarded-host", event.url.host);
    headers.set("x-forwarded-proto", event.url.protocol.slice(0, -1));
    headers.set("x-forwarded-for", event.getClientAddress());
    headers.delete("host");
    headers.delete("connection");
    const init: RequestInit & { duplex?: "half" } = {
      method: event.request.method,
      headers,
      body: ["GET", "HEAD"].includes(event.request.method)
        ? undefined
        : event.request.body,
      redirect: "manual",
      signal: event.request.signal,
    };
    if (init.body) init.duplex = "half";
    // A transparent proxy: MCP streams responses and the client sets its own limits.
    return runRequest(
      fetchResponse(globalThis.fetch, target, init, { timeoutMs: null }),
    );
  }
  const isRealtimeUpgrade =
    (pathname === "/events" || pathname === "/api/v1/events") &&
    event.request.headers.get("Upgrade")?.toLowerCase() === "websocket";
  if (service && isRealtimeUpgrade) {
    console.log("Forwarding realtime WebSocket upgrade to API Worker", {
      method: event.request.method,
      pathname,
    });
    const response = await service.fetch(event.request);
    console.log("API Worker realtime response", {
      pathname,
      status: response.status,
    });
    return response;
  }
  const upstreamFetch: typeof fetch = service
    ? service.fetch.bind(service)
    : globalThis.fetch.bind(globalThis);
  event.locals.kondisFetch = (input, requestInit) => {
    const request = new Request(input, requestInit);
    const url = new URL(request.url);
    if (service && url.pathname.startsWith("/api/v1/")) {
      url.pathname = url.pathname.slice("/api/v1".length);
    }
    const headers = new Headers(request.headers);
    setWebClientHeaders(headers, event);
    if (token) headers.set("authorization", `Bearer ${token}`);
    const upstreamInit: RequestInit & { duplex?: "half" } = {
      method: request.method,
      signal: request.signal,
      headers,
      body: ["GET", "HEAD"].includes(request.method) ? undefined : request.body,
    };
    if (request.body) upstreamInit.duplex = "half";
    return upstreamFetch(url.toString(), upstreamInit);
  };
  const isDemoPage =
    event.platform?.env?.KONDIS_DEMO_MODE === "true" &&
    event.request.method === "GET" &&
    !pathname.startsWith("/api/") &&
    pathname !== "/events";
  const isAuthenticationPage =
    pathname === "/login" ||
    pathname.startsWith("/login/") ||
    pathname === "/register" ||
    pathname.startsWith("/register/");
  const translatedPage =
    event.locals.locale !== "en" || Boolean(event.cookies.get("kondis_locale"));
  if (!pathname.startsWith("/api/")) {
    event.setHeaders({ vary: "Accept-Language, Cookie" });
  }
  if (isAuthenticationPage || (isDemoPage && translatedPage)) {
    // Let's not cache auth pages
    event.setHeaders({
      "cache-control": "no-store, no-cache, max-age=0, must-revalidate",
    });
  } else if (isDemoPage) {
    // The demo site is heavily cached, so we want different rules than the default
    event.setHeaders({
      "cache-control": "no-cache",
      "cloudflare-cdn-cache-control":
        "public, max-age=86400, stale-while-revalidate=604800",
    });
  }
  const response = await resolve(event, {
    // SvelteKit's default, and the one font file that every page needs.
    preload: (input) =>
      input.type === "font"
        ? input.filename.endsWith("/familjen-grotesk-latin.woff2")
        : input.type !== "asset",
    transformPageChunk: ({ html }) =>
      stylesFirst(
        html.replace(
          '<html lang="en">',
          `<html lang="${event.locals.locale}">`,
        ),
      ),
  });
  if (response.headers.get("x-kondis-cache-bypass") !== "1") {
    return response;
  }
  const headers = new Headers(response.headers);
  headers.delete("x-kondis-cache-bypass");
  headers.delete("cloudflare-cdn-cache-control");
  headers.set(
    "cache-control",
    "no-store, no-cache, max-age=0, must-revalidate",
  );
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
};

/** Show a page whose API call timed out with a message that says so. */
export const handleError: HandleServerError = ({ kind, error, event }) => {
  // This hook replaces SvelteKit's default, which logs only unexpected errors.
  if (kind !== "unknown") return;
  console.error(error);
  if (isRequestTimeout(error))
    return { message: translate(event.locals.locale ?? "en", "error_timeout") };
};
