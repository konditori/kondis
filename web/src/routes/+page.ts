import { browser } from "$app/env";
import { fetchResponse, runRequest } from "#lib/effect.ts";
import { API_BASE, FEED_PAGE_SIZE } from "#lib/api.ts";
import {
  forgetFeed,
  keepFeed,
  keptFeed,
  keptFeedIsFresh,
} from "#lib/kept-feed.ts";
import type { ActivityPage, LiveActivity } from "#lib/types.ts";
import type { PageLoad } from "./$types";

/** Runs in the browser too, so that going back to the feed shows it from memory instead of waiting for the server. */
export const load: PageLoad = async ({ fetch, setHeaders }) => {
  const fromMemory = () => {
    const last = keptFeed();
    return last && { ...last, unavailable: false, kept: true };
  };
  const last = keptFeedIsFresh() && fromMemory();
  if (last) return last;
  // Not with the SDK: it reads a header that SvelteKit leaves out of the page.
  const get = (path: string) =>
    runRequest(fetchResponse(fetch, `${API_BASE}/${path}`));
  try {
    const [live, page] = await Promise.all([
      get("live-activities"),
      get(`feed?limit=${FEED_PAGE_SIZE}`),
    ]);
    // The session has ended.
    if (page.status === 401) forgetFeed();
    if (!page.ok) throw new Error(`Feed failed (${page.status})`);
    const { activities, nextCursor } = (await page.json()) as ActivityPage;
    const liveActivities = live.ok
      ? ((await live.json()) as LiveActivity[])
      : [];
    const feed = { activities, nextCursor, liveActivities };
    keepFeed(feed);
    return { ...feed, unavailable: false, kept: false };
  } catch {
    const last = fromMemory();
    if (last) return last;
    // Don't cache this error page, next reload should come from origin
    if (!browser) setHeaders({ "x-kondis-cache-bypass": "1" });
    return {
      activities: [],
      nextCursor: null,
      liveActivities: [],
      unavailable: true,
      kept: false,
    };
  }
};
