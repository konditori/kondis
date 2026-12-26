import { beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ browser: true }));
vi.mock("$app/env", () => ({
  get browser() {
    return env.browser;
  },
}));

import { fetchResponse, runRequest } from "#lib/effect.ts";
import { firstFeedPage } from "#lib/feed.ts";
import {
  forgetFeed,
  keepFeed,
  keptFeed,
  updateKeptFeed,
} from "#lib/kept-feed.ts";
import type { Activity } from "#lib/types.ts";
import { load } from "./+page";

const activity = (id: string) =>
  ({ id, startedAt: "2026-01-01T00:00:00.000Z" }) as Activity;

const server = (id: string, status = 200) =>
  vi.fn((input: RequestInfo | URL) =>
    Promise.resolve(
      String(input).endsWith("live-activities")
        ? Response.json([])
        : Response.json(
            { activities: [activity(id)], nextCursor: null, total: 1 },
            { status },
          ),
    ),
  );
const setHeaders = vi.fn();
const run = async (fetch: ReturnType<typeof server>) =>
  (await load({ fetch, setHeaders } as never)) as {
    activities: Activity[];
    unavailable: boolean;
    kept: boolean;
  };

beforeEach(() => {
  env.browser = true;
  forgetFeed();
  setHeaders.mockClear();
});

describe("home feed", () => {
  it("comes from the server once and from memory after that", async () => {
    const fetch = server("a");
    await expect(run(fetch)).resolves.toMatchObject({ kept: false });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      "/api/v1/live-activities",
      "/api/v1/feed?limit=20",
    ]);

    await expect(run(fetch)).resolves.toMatchObject({
      kept: true,
      activities: [{ id: "a" }],
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("comes from the server again after ten minutes, and from memory when that fails", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      await run(server("a"));
      vi.advanceTimersByTime(9 * 60_000);
      await expect(run(server("b"))).resolves.toMatchObject({ kept: true });

      vi.advanceTimersByTime(60_000);
      const offline = vi.fn(() =>
        Promise.reject(new TypeError("Failed to fetch")),
      );
      for (const fetch of [server("b", 503), offline]) {
        await expect(run(fetch as never)).resolves.toMatchObject({
          unavailable: false,
          kept: true,
          activities: [{ id: "a" }],
        });
        expect(fetch).toHaveBeenCalledTimes(2);
      }
      await expect(run(server("b"))).resolves.toMatchObject({
        kept: false,
        activities: [{ id: "b" }],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("is not shown from memory when the session has ended", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      await run(server("a"));
      vi.advanceTimersByTime(10 * 60_000);
      await expect(run(server("a", 401))).resolves.toMatchObject({
        unavailable: true,
        activities: [],
      });
      expect(keptFeed()).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("is never kept on the server, where the next request is someone else's", async () => {
    env.browser = false;
    await run(server("ada"));
    await expect(run(server("bo"))).resolves.toMatchObject({
      kept: false,
      activities: [{ id: "bo" }],
    });
    expect(keptFeed()).toBeUndefined();
  });

  it("does not keep a failed answer, and keeps it out of the CDN", async () => {
    await expect(run(server("a", 503))).resolves.toMatchObject({
      unavailable: true,
    });
    expect(keptFeed()).toBeUndefined();
    expect(setHeaders).not.toHaveBeenCalled();

    env.browser = false;
    await run(server("a", 503));
    expect(setHeaders).toHaveBeenCalledExactlyOnceWith({
      "x-kondis-cache-bypass": "1",
    });
  });
});

describe("the kept feed", () => {
  const keep = () =>
    keepFeed({
      activities: [activity("a")],
      nextCursor: null,
      liveActivities: [],
    });
  const send = (url: string, init?: RequestInit) =>
    runRequest(fetchResponse(() => Promise.resolve(new Response()), url, init));

  it.each([
    ["/api/v1/activities/a", "DELETE"],
    ["/api/v1/activities/a", "PATCH"],
    ["/api/v1/activities/a/like", "PUT"],
    ["/api/v1/people/b/block", "POST"],
  ])("goes away with a change by this tab: %s %s", async (url, method) => {
    keep();
    await send(url, { method });
    expect(keptFeed()).toBeUndefined();
  });

  it.each([
    ["/api/v1/feed?limit=20", "GET"],
    ["/api/v1/notifications/read", "PATCH"],
    ["http://localhost/api/v1/auth/activity-events-ticket", "POST"],
  ])(
    "stays with a request that changes nothing: %s %s",
    async (url, method) => {
      keep();
      await send(url, { method });
      expect(keptFeed()).toBeDefined();
    },
  );

  it("goes away when the change fails, which may have happened anyway", async () => {
    keep();
    const failing = fetchResponse(
      () => Promise.reject(new TypeError("Failed to fetch")),
      "/api/v1/activities/a",
      { method: "DELETE" },
    );
    await expect(runRequest(failing)).rejects.toThrow("Failed to fetch");
    expect(keptFeed()).toBeUndefined();
  });

  it("follows what the page shows, but does not come back after a change", () => {
    const shown = firstFeedPage({
      activities: [activity("b"), activity("a")],
      nextCursor: null,
    });
    updateKeptFeed(shown, []);
    expect(keptFeed()).toBeUndefined();

    keep();
    updateKeptFeed(shown, []);
    expect(keptFeed()?.activities).toHaveLength(2);
  });

  it("does not keep a feed that grew long", () => {
    keep();
    const activities = Array.from({ length: 51 }, (_, i) => activity(`${i}`));
    updateKeptFeed(firstFeedPage({ activities, nextCursor: null }), []);
    expect(keptFeed()).toBeUndefined();
  });
});
