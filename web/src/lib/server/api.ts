import { KONDIS_API_URL } from "$app/env/private";
import { PUBLIC_KONDIS_EVENTS_URL } from "$app/env/public";
import { withRequestTimeout } from "#lib/request-timeout.ts";

const API_PREFIX = "api/v1";

export function apiUrl(path: string): URL {
  const apiBase = KONDIS_API_URL ?? "http://localhost:2293";
  return new URL(path.replace(/^\//, ""), `${apiBase.replace(/\/$/, "")}/`);
}

export function getServerSdkRequestOptions(fetchImpl: typeof fetch) {
  return {
    baseUrl: apiUrl(API_PREFIX).toString(),
    fetch: withRequestTimeout(fetchImpl),
  };
}

export function apiEndpointUrl(path: string): URL {
  return apiUrl(`api/${path.replace(/^\//, "")}`);
}

/**
 * The address of the realtime socket. With `apiBound`, the API is a service
 * binding and this server also answers /events, so a plain HTTP socket keeps
 * the port of the page. Without it, the API listens on its own port 2293.
 */
export function activityEventsUrl(
  requestUrl: URL,
  forwardedProto?: string | null,
  cfVisitor?: string | null,
  demoMode = false,
  apiBound = false,
): string {
  const url = new URL(requestUrl);
  const cloudflareScheme = cfVisitor?.match(/"scheme"\s*:\s*"(https?)"/)?.[1];
  const proxyProto = forwardedProto?.split(",", 1)[0]?.trim().toLowerCase();
  const secure =
    cloudflareScheme === "https" ||
    (cloudflareScheme == null && proxyProto === "https") ||
    (cloudflareScheme == null &&
      proxyProto == null &&
      url.protocol === "https:");
  const insecurePort = apiBound ? requestUrl.port : "2293";
  const configured = PUBLIC_KONDIS_EVENTS_URL;

  if (configured) {
    const eventsUrl = new URL(configured, requestUrl);
    if (eventsUrl.hostname === requestUrl.hostname) {
      eventsUrl.protocol = secure ? "wss:" : "ws:";
      eventsUrl.port = secure ? "" : insecurePort;
    }
    if (demoMode) eventsUrl.searchParams.set("ticket_method", "get");
    return eventsUrl.toString();
  }

  url.protocol = secure ? "wss:" : "ws:";
  if (!secure) url.port = insecurePort;
  url.pathname = "/events";
  url.search = "";
  if (demoMode) url.searchParams.set("ticket_method", "get");
  url.hash = "";
  return url.toString();
}
