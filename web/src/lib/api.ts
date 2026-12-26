import { forgettingFeed } from "#lib/kept-feed.ts";
import { withRequestTimeout } from "#lib/request-timeout.ts";

export * from "@kondis/sdk/effect";

export const API_BASE = "/api/v1";

/** Activities per page of the home feed. */
export const FEED_PAGE_SIZE = 20;

/** SDK options for browser requests; each request gives up after its time limit. */
export function getSdkRequestOptions(fetchImpl?: typeof fetch) {
  return {
    baseUrl: API_BASE,
    fetch: forgettingFeed(withRequestTimeout(fetchImpl)),
  };
}
