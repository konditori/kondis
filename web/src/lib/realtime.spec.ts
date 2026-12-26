import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import {
  activityEventsOpen,
  parseLiveActivityEvent,
  parseNotificationEvent,
  subscribeToActivityEvents,
  subscribeToJobEvents,
} from "#lib/realtime.ts";

class TestWebSocket {
  static readonly OPEN = 1;
  static sockets: TestWebSocket[] = [];
  readonly send = vi.fn();
  readonly url: string;
  readyState = 0;
  onopen: (() => void) | undefined;
  onmessage: ((event: { data: string }) => void) | undefined;
  onclose: (() => void) | undefined;

  constructor(url: string | URL) {
    this.url = String(url);
    TestWebSocket.sockets.push(this);
  }

  open() {
    this.readyState = TestWebSocket.OPEN;
    this.onopen?.();
  }

  close() {
    this.readyState = 3;
    this.onclose?.();
  }

  message(data: unknown) {
    this.onmessage?.({ data: String(data) });
  }
}

beforeEach(() => {
  TestWebSocket.sockets = [];
  vi.stubGlobal("WebSocket", TestWebSocket);
  vi.stubGlobal("window", {
    location: {
      href: "https://example.test/",
      protocol: "https:",
      hostname: "example.test",
    },
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("parseNotificationEvent", () => {
  it("recognizes a like notification created event", () => {
    expect(
      parseNotificationEvent(
        JSON.stringify({
          type: "notification.created",
          notification: {
            recipientId: "recipient-id",
            id: "notification-id",
            type: "activity_like",
            createdAt: "2026-08-18T12:00:00.000Z",
            activityId: "activity-id",
          },
        }),
      ),
    ).toMatchObject({
      type: "notification.created",
      notification: {
        id: "notification-id",
        type: "activity_like",
      },
    });
  });

  it("ignores malformed notification messages", () => {
    expect(parseNotificationEvent("not json")).toBeNull();
    expect(
      parseNotificationEvent(
        JSON.stringify({ type: "notification.created", notification: {} }),
      ),
    ).toBeNull();
  });
});

describe("parseLiveActivityEvent", () => {
  it("recognizes a live activity updated event", () => {
    expect(
      parseLiveActivityEvent(
        JSON.stringify({
          type: "live-activity.updated",
          userId: "user-id",
          activity: {
            id: "activity-id",
            status: "recording",
            elapsedSeconds: 120,
            distanceMeters: 500,
            lastSequence: 12,
            recordedAt: "2026-09-08T12:00:00.000Z",
            position: [18.06, 59.33],
          },
        }),
      ),
    ).toMatchObject({
      type: "live-activity.updated",
      userId: "user-id",
      activity: { id: "activity-id", distanceMeters: 500 },
    });
  });

  it("ignores malformed live activity messages", () => {
    expect(parseLiveActivityEvent("not json")).toBeNull();
    expect(
      parseLiveActivityEvent(
        JSON.stringify({ type: "live-activity.updated", activity: {} }),
      ),
    ).toBeNull();
  });
});

describe("subscribeToActivityEvents", () => {
  it("shares one ticket and WebSocket between subscribers for the same URL", async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify({ token: "a".repeat(64) }), {
          status: 201,
        }),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const onFirstActivity = vi.fn();
    const onSecondActivity = vi.fn();

    const unsubscribeFirst = subscribeToActivityEvents(
      "wss://example.test/events",
      onFirstActivity,
      vi.fn(),
    );
    const unsubscribeSecond = subscribeToActivityEvents(
      "wss://example.test/events",
      onSecondActivity,
      vi.fn(),
    );

    await vi.waitFor(() => expect(TestWebSocket.sockets).toHaveLength(1));
    expect(fetchMock).toHaveBeenCalledOnce();
    TestWebSocket.sockets[0]!.open();
    TestWebSocket.sockets[0]!.message(
      JSON.stringify({
        type: "activity.updated",
        activity: { id: "activity-id" },
      }),
    );
    expect(onFirstActivity).toHaveBeenCalledOnce();
    expect(onSecondActivity).toHaveBeenCalledOnce();

    unsubscribeFirst();
    unsubscribeSecond();
    expect(TestWebSocket.sockets[0]!.readyState).toBe(3);
  });

  it("says whether events may have been missed when the socket opens", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          new Response(JSON.stringify({ token: "d".repeat(64) }), {
            status: 201,
          }),
        ),
      ),
    );
    const onConnected = vi.fn();

    const unsubscribe = subscribeToActivityEvents(
      "wss://example.test/events",
      vi.fn(),
      onConnected,
    );
    await vi.waitFor(() => expect(TestWebSocket.sockets).toHaveLength(1));
    TestWebSocket.sockets[0]!.open();
    expect(onConnected).toHaveBeenLastCalledWith(false);

    TestWebSocket.sockets[0]!.close();
    await vi.advanceTimersByTimeAsync(500);
    await vi.waitFor(() => expect(TestWebSocket.sockets).toHaveLength(2));
    TestWebSocket.sockets[1]!.open();
    expect(onConnected).toHaveBeenCalledTimes(2);
    expect(onConnected).toHaveBeenLastCalledWith(true);

    unsubscribe();
  });

  it("forwards live activity events to the onLiveActivity listener", async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify({ token: "c".repeat(64) }), {
          status: 201,
        }),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const onLiveActivity = vi.fn();

    const unsubscribe = subscribeToActivityEvents(
      "wss://example.test/events",
      vi.fn(),
      vi.fn(),
      { onLiveActivity },
    );

    await vi.waitFor(() => expect(TestWebSocket.sockets).toHaveLength(1));
    TestWebSocket.sockets[0]!.open();
    TestWebSocket.sockets[0]!.message(
      JSON.stringify({
        type: "live-activity.updated",
        userId: "user-id",
        activity: { id: "activity-id" },
      }),
    );
    expect(onLiveActivity).toHaveBeenCalledOnce();

    unsubscribe();
  });

  it("honors Retry-After when ticket issuance is rate limited", async () => {
    vi.useFakeTimers();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, { status: 429, headers: { "Retry-After": "7" } }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ token: "b".repeat(64) }), {
          status: 201,
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const unsubscribe = subscribeToActivityEvents(
      "wss://example.test/events",
      vi.fn(),
      vi.fn(),
    );
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(6_999);
    expect(fetchMock).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(TestWebSocket.sockets).toHaveLength(1);

    unsubscribe();
  });
});

it("knows whether a new subscriber joins an open connection", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ token: "a".repeat(64) })),
  );
  const url = "wss://example.test/events";
  expect(activityEventsOpen(url)).toBe(false);
  const unsubscribe = subscribeToActivityEvents(url, vi.fn(), vi.fn());
  await vi.waitFor(() => expect(TestWebSocket.sockets).toHaveLength(1));
  expect(activityEventsOpen(url)).toBe(false);
  TestWebSocket.sockets[0].open();
  expect(activityEventsOpen(url)).toBe(true);

  unsubscribe();
  expect(activityEventsOpen(url)).toBe(false);
});

it("updates the jobs after a lost connection, and not after the first one", async () => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ token: "a".repeat(64) })),
  );
  const onUpdate = vi.fn();
  const unsubscribe = subscribeToJobEvents("wss://example.test/jobs", onUpdate);
  await vi.waitFor(() => expect(TestWebSocket.sockets).toHaveLength(1));
  TestWebSocket.sockets[0].open();
  expect(onUpdate).not.toHaveBeenCalled();

  TestWebSocket.sockets[0].close();
  await vi.advanceTimersByTimeAsync(500);
  await vi.waitFor(() => expect(TestWebSocket.sockets).toHaveLength(2));
  TestWebSocket.sockets[1].open();
  expect(onUpdate).toHaveBeenCalledOnce();

  unsubscribe();
});
