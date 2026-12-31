import { describe, expect, it } from "vitest";
import {
  addFeedActivity,
  addFeedPage,
  currentFirstPage,
  feedDownTo,
  feedPlace,
  firstFeedPage,
  refreshFeed,
  reloadFeed,
  restoreFeed,
  type Feed,
} from "./feed.ts";
import type { Activity, ActivityPage } from "./types.ts";

/** An activity from a day of 2026, numbered from January 1. */
const activity = (day: number, overrides: Partial<Activity> = {}) =>
  ({
    id: `day-${day}`,
    startedAt: new Date(Date.UTC(2026, 0, day)).toISOString(),
    ...overrides,
  }) as Activity;

/** The activities from one day back to another, newest first. */
const days = (newest: number, oldest: number) =>
  Array.from({ length: newest - oldest + 1 }, (_, index) =>
    activity(newest - index),
  );

const page = (
  activities: Activity[],
  nextCursor: string | null,
): ActivityPage => ({ activities, nextCursor, total: 1000 });

const ids = (feed: Feed) => feed.activities.map(({ id }) => id);
const idsOf = (newest: number, oldest: number) =>
  days(newest, oldest).map(({ id }) => id);

/** A feed that was scrolled through once: day 60 to 41 and then 40 to 21. */
const scrolled = (nextCursor: string | null) =>
  addFeedPage(
    { ...firstFeedPage(page(days(60, 41), "41")), pageCursor: "41" },
    page(days(40, 21), nextCursor),
  );

describe(addFeedActivity.name, () => {
  it("adds a new activity and keeps what an event leaves out of a shown one", () => {
    const feed = firstFeedPage(
      page([activity(9, { likeCount: 3 }), activity(8)], null),
    );

    const added = addFeedActivity(feed, activity(10));
    const renamed = addFeedActivity(added, activity(9, { name: "Renamed" }));

    expect(ids(renamed)).toEqual(idsOf(10, 8));
    expect(renamed.activities[1]).toMatchObject({
      name: "Renamed",
      likeCount: 3,
    });
  });

  it("leaves the feed as it is for an activity from below it", () => {
    const feed = firstFeedPage(page(days(60, 41), "41"));

    expect(addFeedActivity(feed, activity(40))).toBe(feed);
  });

  it("takes away an activity that was moved to below the feed", () => {
    const feed = firstFeedPage(page(days(60, 41), "41"));

    expect(
      ids(addFeedActivity(feed, { ...activity(3), id: "day-60" })),
    ).toEqual(idsOf(59, 41));
  });

  it("has more to load when an old activity arrives after the last page", () => {
    const feed = addFeedActivity(scrolled(null), activity(3));

    expect(ids(feed)).toEqual(idsOf(60, 21));
    expect(feed.nextCursor).toBe("41");

    const reloaded = addFeedPage(
      feed,
      page([...days(40, 21), activity(3)], null),
    );
    expect(ids(reloaded)).toEqual([...idsOf(60, 21), "day-3"]);
    expect(reloaded.nextCursor).toBeNull();
  });
});

describe(refreshFeed.name, () => {
  it("ends the feed of an account that imports its history at the refreshed part", () => {
    let feed = firstFeedPage(page([], null));
    for (const item of days(300, 201)) feed = addFeedActivity(feed, item);
    feed = refreshFeed(feed, page(days(300, 251), "251"));

    expect(ids(feed)).toEqual(idsOf(300, 251));
    expect(feed.nextCursor).toBe("251");
    expect(addFeedActivity(feed, activity(200))).toBe(feed);
  });

  it("keeps an activity that arrived during the refresh", () => {
    const feed = addFeedActivity(
      firstFeedPage(page(days(60, 41), "41")),
      activity(61),
    );

    expect(ids(refreshFeed(feed, page(days(60, 41), "41")))).toEqual(
      idsOf(61, 41),
    );
  });

  it("does not take away what was loaded by scrolling", () => {
    const feed = refreshFeed(scrolled("21"), page(days(61, 51), "51"));

    expect(ids(feed)).toEqual(idsOf(61, 21));
    expect(feed.nextCursor).toBe("21");
    expect(
      refreshFeed(scrolled(null), page(days(61, 51), "51")).nextCursor,
    ).toBeNull();
  });
});

describe(restoreFeed.name, () => {
  it("keeps the pages below the new first page", () => {
    const first = firstFeedPage(page(days(62, 43), "43"));
    // Day 50 was deleted in the meantime.
    first.activities = first.activities.filter(({ id }) => id !== "day-50");
    const feed = restoreFeed(first, scrolled("21"));

    expect(ids(feed)).toEqual([...idsOf(62, 51), ...idsOf(49, 21)]);
    expect(feed).toMatchObject({ nextCursor: "21", pageCursor: "41" });
  });

  it("starts over when there may be a gap, or nothing below the first page", () => {
    const newer = firstFeedPage(page(days(90, 71), "71"));
    expect(restoreFeed(newer, scrolled("21"))).toBe(newer);

    const same = firstFeedPage(page(days(60, 41), "41"));
    expect(restoreFeed(same, firstFeedPage(page(days(60, 41), "41")))).toBe(
      same,
    );
  });
});

describe(currentFirstPage.name, () => {
  const first = page(days(60, 41), "41");

  it("leaves out what scrolling loaded, and has what arrived meanwhile", () => {
    const feed = addFeedActivity(scrolled("21"), activity(61));

    expect(currentFirstPage(first, feed)).toEqual({
      activities: days(61, 41),
      nextCursor: "41",
    });
  });

  it("has no gap when new activities moved the end of the feed up", () => {
    const feed = refreshFeed(firstFeedPage(first), page(days(100, 81), "81"));

    expect(currentFirstPage(first, feed)).toEqual({
      activities: days(100, 81),
      nextCursor: "81",
    });
  });

  it("is the whole of a feed that fits on one page", () => {
    const whole = page(days(3, 1), null);
    const feed = addFeedActivity(firstFeedPage(whole), activity(4));

    expect(currentFirstPage(whole, feed)).toEqual({
      activities: days(4, 1),
      nextCursor: null,
    });
  });
});

describe(reloadFeed.name, () => {
  it("is the first page as it is now for a feed that was not scrolled", () => {
    const feed = firstFeedPage(page(days(60, 41), "41"));
    // Day 61 is new, and days 50 and 41 are gone.
    const now = days(61, 42).filter(({ id }) => id !== "day-50");

    const reloaded = reloadFeed(feed, page(now, "42"));

    expect(reloaded).toEqual(firstFeedPage(page(now, "42")));
  });

  it("keeps what scrolling loaded, below the first page as it is now", () => {
    const now = days(61, 41).filter(({ id }) => id !== "day-50");

    const reloaded = reloadFeed(scrolled("21"), page(now, "41"));

    expect(ids(reloaded)).toEqual([
      ...now.map(({ id }) => id),
      ...idsOf(40, 21),
    ]);
    expect(reloaded.nextCursor).toBe("21");
  });
});

describe(feedDownTo.name, () => {
  const deep = () =>
    addFeedPage(
      { ...scrolled("21"), pageCursor: "21" },
      page(days(20, 1), "1"),
    );

  it("is the feed as it was at a place that another visit went past", () => {
    const place = feedPlace(scrolled("21"))!;

    const { end, ...feed } = feedDownTo(deep(), place);

    expect(feed).toEqual({
      activities: days(60, 21),
      nextCursor: "21",
      pageCursor: "41",
    });
    expect(end).toEqual({ id: "day-21", startedAt: activity(21).startedAt });
  });

  it("is all of a feed that ends at the place or before it", () => {
    const feed = scrolled("21");

    expect(feedDownTo(feed, feedPlace(feed)!)).toBe(feed);
    expect(feedDownTo(feed, feedPlace(deep())!)).toBe(feed);
  });

  it("needs no place for a feed that was not scrolled", () => {
    expect(feedPlace(firstFeedPage(page(days(60, 41), "41")))).toBeUndefined();
    expect(feedPlace(firstFeedPage(page(days(3, 1), null)))).toBeUndefined();
  });
});
