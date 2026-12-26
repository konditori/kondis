import { browser } from "$app/env";
import { currentFirstPage, type Feed } from "#lib/feed.ts";
import type { ActivityPage, LiveActivity } from "#lib/types.ts";

type KeptFeed = Pick<ActivityPage, "activities" | "nextCursor"> & {
  liveActivities: LiveActivity[];
};

/** A feed that was on screen this recently is shown at once. An older one only when the server cannot send another. */
const FRESH_MS = 10 * 60_000;

/** More than this is not worth drawing at once, such as when an import went by. */
const KEPT_MAX = 50;

/** The first page of the home feed as this tab last had it. Never on the server, where every account would share it. */
let kept: KeptFeed | undefined;
let keptAt = 0;

export const keptFeed = () => kept;

/** Not performance.now(): that stops in some browsers while the computer sleeps. */
export const keptFeedIsFresh = () => Date.now() - keptAt < FRESH_MS;

export function keepFeed(feed: KeptFeed) {
  if (!browser) return;
  kept = feed;
  keptAt = Date.now();
}

export function forgetFeed() {
  kept = undefined;
}

/** Brings the kept feed up to date with what the page showed, unless a change made it unfit to show meanwhile. */
export function updateKeptFeed(feed: Feed, liveActivities: LiveActivity[]) {
  if (!kept) return;
  const page = currentFirstPage(kept, feed);
  if (page.activities.length > KEPT_MAX) forgetFeed();
  else keepFeed({ ...page, liveActivities });
}

/**
 * Wrap a fetch so the kept feed goes away when this tab changes something, such as a deleted activity or a new name.
 * The next feed then comes from the server, which has the change.
 */
export function forgettingFeed(call: typeof fetch): typeof fetch {
  return async (input, init) => {
    try {
      return await call(input, init);
    } finally {
      if (changesFeed(input, init)) forgetFeed();
    }
  };
}

function changesFeed(input: RequestInfo | URL, init?: RequestInit) {
  const request = input instanceof Request ? input : undefined;
  const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
  if (method === "GET" || method === "HEAD") return false;
  // Tickets for live events and read notifications: these go out on their own and leave the feed as it is.
  return !/\/api\/v1\/(auth|notifications)\//.test(
    request?.url ?? String(input),
  );
}
