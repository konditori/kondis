import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyLiveActivities,
  followLiveActivity,
  refreshLiveActivity,
} from "./live-activity";
import { subscribeToActivityEvents } from "./realtime.ts";
import type { LiveActivity } from "./types";

vi.mock("./realtime.ts", () => ({ subscribeToActivityEvents: vi.fn() }));

const activity = (overrides: Partial<LiveActivity>): LiveActivity => ({
  id: "live-1",
  sport: "run" as LiveActivity["sport"],
  startedAt: "2026-09-04T08:00:00.000Z",
  status: "recording",
  canShare: true,
  elapsedSeconds: 10,
  distanceMeters: 20,
  lastSequence: 0,
  lastPointAt: null,
  lastReceivedAt: null,
  route: [],
  ...overrides,
});

const answers = (...responses: Response[]) => {
  const fetcher = vi.fn<typeof fetch>();
  for (const response of responses) fetcher.mockResolvedValueOnce(response);
  return fetcher;
};

describe(refreshLiveActivity.name, () => {
  const current = activity({
    lastSequence: 2,
    route: [
      [11, 57],
      [12, 58],
    ],
  });

  it("asks for the points it does not have and adds them to the route", async () => {
    const fetcher = answers(
      Response.json(
        activity({ lastSequence: 3, distanceMeters: 30, route: [[13, 59]] }),
      ),
    );

    await expect(
      refreshLiveActivity(current, "/live/1", fetcher),
    ).resolves.toEqual(
      activity({
        lastSequence: 3,
        distanceMeters: 30,
        route: [
          [11, 57],
          [12, 58],
          [13, 59],
        ],
      }),
    );
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      "/live/1?after=2",
      expect.objectContaining({ cache: "no-store" }),
    );
  });

  it("starts over when the server knows fewer points than the page", async () => {
    const whole = activity({ lastSequence: 1, route: [[11, 57]] });
    const fetcher = answers(
      Response.json({ ...whole, route: [] }),
      Response.json(whole),
    );

    await expect(
      refreshLiveActivity(current, "/live/1", fetcher),
    ).resolves.toEqual(whole);
    expect(fetcher.mock.lastCall?.[0]).toBe("/live/1");
  });

  it("answers null when the server refuses", async () => {
    const fetcher = answers(new Response(null, { status: 404 }));

    await expect(
      refreshLiveActivity(current, "/live/1", fetcher),
    ).resolves.toBeNull();
  });

  describe("no longer on the server", () => {
    const gone = () =>
      Response.json({ message: "Gone", statusCode: 404 }, { status: 404 });

    it("counts as discarded", async () => {
      await expect(
        refreshLiveActivity(current, "/live/1", answers(gone())),
      ).resolves.toEqual({ ...current, status: "discarded" });
    });

    it("stays as it is when it had ended", async () => {
      await expect(
        refreshLiveActivity(
          { ...current, status: "ended" },
          "/live/1",
          answers(gone()),
        ),
      ).resolves.toBeNull();
    });

    it("stays as it is when a proxy answers", async () => {
      const proxy = new Response("404 page not found", { status: 404 });

      await expect(
        refreshLiveActivity(current, "/live/1", answers(proxy)),
      ).resolves.toBeNull();
    });
  });
});

describe(followLiveActivity.name, () => {
  const subscribe = vi.mocked(subscribeToActivityEvents);
  const unsubscribe = vi.fn();
  const refresh = vi.fn(async () => {});
  let shown = activity({});
  let stop = () => {};

  const follow = (eventsUrl?: string) => {
    stop = followLiveActivity(() => shown, refresh, eventsUrl);
    const [, onActivity, onConnected, options] = subscribe.mock.lastCall ?? [];
    return {
      changed: (id = shown.id) =>
        options!.onLiveActivity!({ activity: { id } } as never),
      created: () => onActivity!({ type: "activity.created" } as never),
      connected: () => onConnected!(false),
    };
  };
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    subscribe.mockReset().mockReturnValue(unsubscribe);
    refresh.mockReset().mockResolvedValue();
    shown = activity({});
  });
  afterEach(() => {
    stop();
    vi.useRealTimers();
  });

  it("asks every ten seconds without events, as for someone with the link", async () => {
    follow();

    await pass(30_500);

    expect(refresh).toHaveBeenCalledTimes(3);
    expect(subscribe).not.toHaveBeenCalled();
  });

  it("asks at once when the live activity changed, and still every ten seconds", async () => {
    const events = follow("/events");

    events.changed("live-2");
    await pass(0);
    expect(refresh).not.toHaveBeenCalled();
    events.changed();
    await pass(0);
    expect(refresh).toHaveBeenCalledTimes(1);

    await pass(20_500);
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it("asks once a second in a burst, the last time after the last event", async () => {
    const events = follow("/events");

    for (let index = 0; index < 50; index++) {
      events.changed();
      await pass(50);
    }
    expect(refresh).toHaveBeenCalledTimes(3);
    await pass(1000);
    expect(refresh).toHaveBeenCalledTimes(4);
    await pass(5000);
    expect(refresh).toHaveBeenCalledTimes(4);
  });

  it("waits for a slow answer before it asks again, for the poll too", async () => {
    let answer = () => {};
    refresh.mockImplementation(
      () => new Promise<void>((resolve) => (answer = resolve)),
    );
    const events = follow("/events");

    events.changed();
    await pass(0);
    events.changed();
    await pass(15_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    answer();
    await pass(1000);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("catches up whenever the events connect", async () => {
    const events = follow("/events");

    events.connected();
    await pass(0);
    expect(refresh).toHaveBeenCalledTimes(1);
    await pass(2000);
    events.connected();
    await pass(0);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("looks for the finished activity only once the recording has ended", async () => {
    const events = follow("/events");

    events.created();
    await pass(0);
    expect(refresh).not.toHaveBeenCalled();
    shown = activity({ status: "ended" });
    events.created();
    await pass(0);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("stops", async () => {
    const events = follow("/events");

    events.changed();
    stop();
    await pass(30_000);

    expect(refresh).not.toHaveBeenCalled();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });
});

describe(applyLiveActivities.name, () => {
  const before = activity({ lastSequence: 2, route: [[12, 58]] });
  const answer = activity({
    lastSequence: 3,
    route: [
      [11, 57],
      [12, 58],
      [13, 59],
    ],
  });

  it("takes the answer when no event came meanwhile", () => {
    const restored = activity({ lastSequence: 1, route: [[11, 57]] });
    const added = activity({ id: "live-2" });

    expect(applyLiveActivities([restored, added], [before], [before])).toEqual([
      restored,
      added,
    ]);
    expect(applyLiveActivities([], [before], [before])).toEqual([]);
  });

  it("takes the answer when it is newer than the event", () => {
    const shown = { ...before, distanceMeters: 25 };

    expect(applyLiveActivities([answer], [before], [shown])).toEqual([answer]);
  });

  it("keeps an event that is newer than the answer, with the whole route", () => {
    const shown = activity({
      lastSequence: 5,
      distanceMeters: 50,
      route: [
        [12, 58],
        [15, 61],
      ],
    });

    expect(applyLiveActivities([answer], [before], [shown])).toEqual([
      { ...shown, route: [...answer.route, [15, 61]] },
    ]);
  });

  it("keeps a pause that came with the last point of the answer", () => {
    const shown = activity({ status: "paused", lastSequence: 3 });

    expect(applyLiveActivities([answer], [before], [shown])).toEqual([
      { ...answer, status: "paused" },
    ]);
  });
});
