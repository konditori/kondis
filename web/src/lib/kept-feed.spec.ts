import { beforeEach, describe, expect, it, vi } from "vitest";
import { addFeedPage, firstFeedPage, type Feed } from "./feed.ts";
import type { Activity } from "./types.ts";

vi.mock("$app/env", () => ({ browser: true }));

/** The activities from one day of 2026 back to another, newest first. */
const days = (newest: number, oldest: number, name?: string) =>
  Array.from({ length: newest - oldest + 1 }, (_, index) => {
    const startedAt = new Date(Date.UTC(2026, 0, newest - index)).toISOString();
    return { id: `day-${newest - index}`, startedAt, name } as Activity;
  });

/** A feed whose first page is 20 activities, scrolled down to a day. */
const scrolledTo = (newest: number, oldest: number, name?: string): Feed => {
  const end = `${newest - 19}`;
  const activities = days(newest, newest - 19, name);
  return addFeedPage(
    { ...firstFeedPage({ activities, nextCursor: end }), pageCursor: end },
    {
      activities: days(newest - 20, oldest, name),
      nextCursor: `${oldest}`,
      total: 1000,
    },
  );
};
const shown = (feed?: Feed) => feed?.activities.map(({ id }) => id);
const idsOf = (newest: number, oldest: number) =>
  days(newest, oldest).map(({ id }) => id);

const stored = new Map<string, string>();
const storage = {
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: vi.fn((key: string, value: string) => void stored.set(key, value)),
};
const page = { visibilityState: "visible" };
let events: EventTarget;

/** The module as it starts in a tab that loads the page again. */
async function load() {
  vi.resetModules();
  events = new EventTarget();
  page.visibilityState = "visible";
  vi.stubGlobal("addEventListener", events.addEventListener.bind(events));
  return import("./kept-feed.ts");
}

beforeEach(() => {
  stored.clear();
  storage.setItem.mockClear();
  vi.stubGlobal("sessionStorage", storage);
  vi.stubGlobal("document", page);
  return () => vi.unstubAllGlobals();
});

describe("the scrolled feed", () => {
  it("is one feed for all visits, as far down as any of them went", async () => {
    const { keepScrolledFeed, scrolledFeed } = await load();

    keepScrolledFeed(scrolledTo(100, 21, "before"), "ada");
    for (let visit = 0; visit < 200; visit++)
      keepScrolledFeed(scrolledTo(101, 61, "now"), "ada");

    const feed = scrolledFeed("ada")!;
    expect(shown(feed)).toEqual(idsOf(101, 21));
    expect(feed.nextCursor).toBe("21");
    expect(feed.activities.map(({ name }) => name)).toEqual([
      ...Array(41).fill("now"),
      ...Array(40).fill("before"),
    ]);

    events.dispatchEvent(new Event("visibilitychange"));
    events.dispatchEvent(new Event("pagehide"));
    expect(storage.setItem).toHaveBeenCalledOnce();
    expect(stored.size).toBe(1);
  });

  it("starts over when so much is new that there may be a gap", async () => {
    const { keepScrolledFeed, scrolledFeed } = await load();
    keepScrolledFeed(scrolledTo(100, 21), "ada");
    keepScrolledFeed(scrolledTo(300, 261), "ada");

    expect(shown(scrolledFeed("ada"))).toEqual(idsOf(300, 261));
  });

  it("does not have a feed with only its first page", async () => {
    const { keepScrolledFeed, scrolledFeed } = await load();
    const activities = days(20, 1);
    keepScrolledFeed(firstFeedPage({ activities, nextCursor: "1" }), "ada");

    expect(scrolledFeed("ada")).toBeUndefined();
  });

  it.each(["visibilitychange", "pagehide"])(
    "is there after loading the page again: %s",
    async (event) => {
      const before = await load();
      before.keepScrolledFeed(scrolledTo(100, 21), "ada");
      expect(storage.setItem).not.toHaveBeenCalled();
      events.dispatchEvent(new Event(event));

      const { keepScrolledFeed, scrolledFeed } = await load();
      expect(scrolledFeed("ada")).toEqual(scrolledTo(100, 21));
      // A shorter visit does not replace it either.
      keepScrolledFeed(scrolledTo(100, 61), "ada");
      expect(shown(scrolledFeed("ada"))).toEqual(idsOf(100, 21));
    },
  );

  it("is saved at once when the tab is hidden already", async () => {
    const { keepScrolledFeed } = await load();
    page.visibilityState = "hidden";
    keepScrolledFeed(scrolledTo(100, 21), "ada");

    expect((await load()).scrolledFeed("ada")).toEqual(scrolledTo(100, 21));
  });

  it("is not for someone else who signs in", async () => {
    const before = await load();
    before.keepScrolledFeed(scrolledTo(100, 21), "ada");
    expect(before.scrolledFeed("bo")).toBeUndefined();
    events.dispatchEvent(new Event("visibilitychange"));

    const { keepScrolledFeed, scrolledFeed } = await load();
    expect(scrolledFeed("bo")).toBeUndefined();
    keepScrolledFeed(scrolledTo(100, 61), "bo");
    expect(shown(scrolledFeed("bo"))).toEqual(idsOf(100, 61));
    expect(scrolledFeed("ada")).toBeUndefined();
  });

  it("works in memory when the browser stores nothing", async () => {
    const refuse = () => {
      throw new DOMException("Full", "QuotaExceededError");
    };
    vi.stubGlobal("sessionStorage", { getItem: refuse, setItem: refuse });
    const { keepScrolledFeed, scrolledFeed } = await load();
    keepScrolledFeed(scrolledTo(100, 21), "ada");
    events.dispatchEvent(new Event("visibilitychange"));
    expect(shown(scrolledFeed("ada"))).toEqual(idsOf(100, 21));

    expect((await load()).scrolledFeed("ada")).toBeUndefined();
  });

  it("is nothing when what is stored cannot be read", async () => {
    stored.set("kondis:scrolled-feed", "{");
    expect((await load()).scrolledFeed("ada")).toBeUndefined();
  });
});
