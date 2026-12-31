import { browser } from "$app/env";
import { currentFirstPage, restoreFeed, type Feed } from "#lib/feed.ts";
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

/** Where the browser keeps `scrolled` for when this tab loads the page again. */
const SCROLLED_KEY = "kondis:scrolled-feed";

/**
 * The home feed as far down as this tab has scrolled it, for going back to any earlier visit. There is one for all of
 * them: a copy per visit fills the 5 MB that a tab may store, and then nothing more is saved.
 */
let scrolled: { account?: string; feed: Feed } | undefined;
let unsaved = false;

/** Of this account only: the tab keeps it when someone else signs in. */
export function scrolledFeed(account?: string) {
  scrolled ??= readScrolled();
  return scrolled?.account === account ? scrolled?.feed : undefined;
}

/** Adds what a visit to the feed has loaded. A feed that was not scrolled has nothing to add. */
export function keepScrolledFeed(feed: Feed, account?: string) {
  if (feed.pageCursor === undefined) return;
  const before = scrolledFeed(account);
  if (before === feed) return;
  // An earlier visit can have gone further down.
  scrolled = { account, feed: before ? restoreFeed(feed, before) : feed };
  unsaved = true;
  // Writing takes a while, so not each time the feed is left. SvelteKit can call this after the listeners have run.
  if (document.visibilityState === "hidden") saveScrolled();
  addEventListener("visibilitychange", saveScrolled);
  addEventListener("pagehide", saveScrolled);
}

function saveScrolled() {
  if (!unsaved) return;
  unsaved = false;
  try {
    sessionStorage.setItem(SCROLLED_KEY, JSON.stringify(scrolled));
  } catch {
    // Full or forbidden. Going back still works until the page is loaded again.
  }
}

function readScrolled(): typeof scrolled {
  try {
    return JSON.parse(sessionStorage.getItem(SCROLLED_KEY)!) ?? undefined;
  } catch {
    return undefined;
  }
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
