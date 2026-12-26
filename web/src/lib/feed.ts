import type { Activity, ActivityPage } from "#lib/types.ts";

/** The loaded part of the home feed: every activity from the newest down to `end`. */
export type Feed = {
  /** Newest first. */
  activities: Activity[];
  /** Null when there is nothing left to load. */
  nextCursor: string | null;
  /**
  The last activity of the pages loaded so far. Older ones are left to scrolling. Not set while the first page is
  the whole feed.
  */
  end?: Activity;
  /** Where the last page loaded by scrolling starts. Not set before the first scroll. */
  pageCursor?: string;
};

const newestFirst = (a: Activity, b: Activity) =>
  b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id);

/** Whether an activity is older than the loaded part of the feed. */
export const isBelowFeed = (feed: Feed, activity: Activity) =>
  feed.end !== undefined && newestFirst(activity, feed.end) > 0;

/** Adds activities, or replaces the ones with the same id, and leaves out what is older than the end. */
function merge(feed: Feed, added: Activity[]): Feed {
  const byId = new Map(feed.activities.map((item) => [item.id, item]));
  for (const activity of added) byId.set(activity.id, activity);
  const activities = [...byId.values()].filter(
    (activity) => !isBelowFeed(feed, activity),
  );
  return {
    ...feed,
    activities: activities.sort(newestFirst),
    // The feed was loaded to its last page, which now has more below it: scrolling loads that page again.
    nextCursor:
      feed.nextCursor ??
      (activities.length < byId.size ? (feed.pageCursor ?? null) : null),
  };
}

export const firstFeedPage = (
  page: Pick<ActivityPage, "activities" | "nextCursor">,
): Feed => ({
  activities: page.activities,
  nextCursor: page.nextCursor,
  end: page.nextCursor ? page.activities.at(-1) : undefined,
});

/** Adds the page that scrolling loaded from `feed.nextCursor`. */
export const addFeedPage = (feed: Feed, page: ActivityPage): Feed =>
  merge(
    {
      ...feed,
      nextCursor: page.nextCursor,
      end: page.activities.at(-1) ?? feed.end,
    },
    page.activities,
  );

/**
Brings in the newest activities again. Before the first scroll the feed ends where they end, so that an import
cannot grow it without limit. After it, nothing that was loaded goes away.
*/
export const refreshFeed = (feed: Feed, newest: ActivityPage): Feed =>
  merge(
    feed.pageCursor === undefined
      ? { ...firstFeedPage(newest), activities: feed.activities }
      : feed,
    newest.activities,
  );

/**
The part of the feed that `first`, the first page it started with, covered: without the pages that scrolling loaded, and
with everything newer that arrived meanwhile.
*/
export function currentFirstPage(
  first: Pick<ActivityPage, "activities" | "nextCursor">,
  feed: Feed,
): Pick<ActivityPage, "activities" | "nextCursor"> {
  const end = first.nextCursor ? first.activities.at(-1) : undefined;
  // New activities can push the end of a feed that was not scrolled up, past the end of the first page.
  if (!end || !feed.end || newestFirst(feed.end, end) < 0)
    return { activities: feed.activities, nextCursor: feed.nextCursor };
  return {
    activities: feed.activities.filter((a) => newestFirst(a, end) <= 0),
    nextCursor: first.nextCursor,
  };
}

/** Adds an activity from an event, which leaves out what depends on the viewer, such as the athlete and the likes. */
export function addFeedActivity(feed: Feed, activity: Activity): Feed {
  const shown = feed.activities.find(({ id }) => id === activity.id);
  if (!shown && feed.nextCursor && isBelowFeed(feed, activity)) return feed;
  return merge(feed, [{ ...shown, ...activity }]);
}

/** The feed after going back to it: the first page as it is now, and what `saved` had loaded below it. */
export function restoreFeed(first: Feed, saved: Feed): Feed {
  const { end } = first;
  // Without an overlap there would be a gap between the two.
  if (
    !end ||
    !saved.end ||
    !saved.activities.some((a) => newestFirst(a, end) <= 0)
  )
    return first;
  const below = saved.activities.filter((a) => isBelowFeed(first, a));
  if (!below.length) return first;
  return { ...saved, activities: [...first.activities, ...below] };
}

/**
The feed after its first page was loaded again. Unlike `refreshFeed` this takes away what the page no longer has, such
as a deleted activity. What scrolling had loaded below it stays.
*/
export const reloadFeed = (feed: Feed, page: ActivityPage): Feed =>
  feed.pageCursor === undefined
    ? firstFeedPage(page)
    : restoreFeed(firstFeedPage(page), feed);
