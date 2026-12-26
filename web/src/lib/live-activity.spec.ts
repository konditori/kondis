import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyLiveActivities,
  followLiveActivity,
  followSharedLink,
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
  answeredAt: "2026-09-04T08:00:10.000Z",
  route: [],
  athlete: null,
  strength: null,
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

  it("asks every ten seconds without events", async () => {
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

describe(followSharedLink.name, () => {
  const SERVER_TIME = Date.parse("2026-09-04T08:00:00.000Z");
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  let stop = () => {};

  /** The page of someone who opens the link at 0 s, and a phone whose points arrive at the server at `arrivals`. */
  const watch = (arrivals: number[], viewerClockError = 0) => {
    vi.setSystemTime(SERVER_TIME + viewerClockError);
    const startedAt = performance.now();
    const polls: number[] = [];
    const seconds = () => (performance.now() - startedAt) / 1000;
    const state: Partial<LiveActivity> = {};
    let failing = false;
    const answer = () => {
      const last = arrivals.findLast((arrival) => arrival <= seconds());
      return activity({
        lastReceivedAt:
          last === undefined
            ? null
            : new Date(SERVER_TIME + last * 1000).toISOString(),
        answeredAt: new Date(SERVER_TIME + seconds() * 1000).toISOString(),
        ...state,
      });
    };
    let shown = answer();
    stop = followSharedLink(
      () => shown,
      async () => {
        polls.push(seconds());
        if (failing) throw new Error("offline");
        shown = answer();
      },
    );
    /** How long after their arrival the page got the points of each arrival from `from` on. */
    const delays = (from = 0) =>
      arrivals
        .filter((arrival) => arrival >= from && arrival <= polls.at(-1)!)
        .map((arrival) => polls.find((poll) => poll >= arrival)! - arrival);
    return {
      polls,
      delays,
      state,
      fail: (value: boolean) => (failing = value),
    };
  };
  const every = (seconds: number, from = -4, until = 600) =>
    Array.from(
      { length: Math.ceil((until - from) / seconds) },
      (_, index) => from + index * seconds,
    );

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0.5);
  });
  afterEach(() => {
    stop();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it.each([0, 5_000, -5_000, 3_600_000, -3_600_000])(
    "asks just after the phone's points arrive, with the viewer's clock %i ms off",
    async (clockError) => {
      const { polls, delays } = watch(every(11.05), clockError);

      await pass(300_000);

      expect(Math.max(...delays())).toBeLessThan(1.5);
      expect(polls.length).toBeLessThanOrEqual(30);
    },
  );

  it("does not notice when the viewer's clock is set", async () => {
    const { delays } = watch(every(11.05));

    await pass(60_000);
    vi.setSystemTime(Date.now() - 3_600_000);
    await pass(60_000);
    vi.setSystemTime(Date.now() + 7_200_000);
    await pass(60_000);

    expect(Math.max(...delays())).toBeLessThan(1.5);
  });

  it("asks again soon when points are late, and is then in step again", async () => {
    const { polls, delays } = watch([-4, 8.5, 19.55, 30.6, 41.65]);

    await pass(45_000);

    expect(polls.slice(0, 2)).toEqual([7.75, 9.75]);
    expect(Math.max(...delays())).toBeLessThan(1.5);
  });

  it.each<[string, number[]]>([
    ["every 5 seconds", every(5)],
    ["every 6 seconds", every(6)],
    ["every 8 seconds", every(8)],
    ["every 12 seconds, always a little late", every(12)],
    ["every 30 seconds", every(30)],
    [
      "after two minutes without a network",
      [...every(11.05, -4, 60), ...every(11.05, 180)],
    ],
    [
      "in bursts after tunnels",
      every(50).flatMap((from) => [from, from + 0.2, from + 0.4, from + 11]),
    ],
    ["never again", [-4]],
    ["not yet", []],
  ])(
    "asks at most a tenth more than every ten seconds when points come %s",
    async (_name, arrivals) => {
      const { polls } = watch(arrivals);

      await pass(600_000);

      expect(polls.length).toBeLessThanOrEqual(66);
      for (const poll of polls)
        expect(
          polls.filter((other) => other >= poll && other < poll + 60).length,
        ).toBeLessThanOrEqual(8);
    },
  );

  it("asks every ten seconds during a pause, and of a server that does not say when it answered", async () => {
    const paused = watch(every(11.05));
    paused.state.status = "paused";
    await pass(7_600);
    const before = paused.polls.length;
    await pass(60_000);
    expect(paused.polls.length - before).toBe(6);
    stop();

    const old = watch(every(11.05));
    old.state.answeredAt = undefined as never;
    await pass(7_600);
    const beforeOld = old.polls.length;
    await pass(60_000);
    expect(old.polls.length - beforeOld).toBeLessThanOrEqual(6);
  });

  it("asks once a minute after the end, and as before when the recording goes on", async () => {
    const { polls, state, delays } = watch([
      ...every(11.05, -4, 60),
      ...every(11.05, 400),
    ]);
    await pass(60_000);
    state.status = "ended";
    await pass(20_000);
    const ended = polls.length;
    await pass(300_000);
    expect(polls.length - ended).toBe(5);

    state.status = "recording";
    await pass(220_000);
    expect(Math.max(...delays(470))).toBeLessThan(1.5);
  });

  it("goes on while the server cannot be reached, no more often than before", async () => {
    const { polls, delays, fail } = watch(every(11.05));
    await pass(60_000);
    fail(true);
    const before = polls.length;
    await pass(120_000);
    expect(polls.length - before).toBeLessThanOrEqual(13);
    fail(false);
    await pass(120_000);
    expect(Math.max(...delays(200))).toBeLessThan(1.5);
  });

  it("does not ask while an answer is on its way, nor after it is stopped", async () => {
    let answer = () => {};
    const refresh = vi.fn(
      () => new Promise<void>((resolve) => (answer = resolve)),
    );
    stop = followSharedLink(() => activity({}), refresh);

    await pass(60_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    answer();
    await pass(10_000);
    expect(refresh).toHaveBeenCalledTimes(2);
    stop();
    answer();
    await pass(60_000);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("waits with a repeating timer, which browsers slow down in a hidden tab", async () => {
    const timeouts = vi.spyOn(globalThis, "setTimeout");
    const { polls } = watch(every(11.05));

    await pass(60_000);

    expect(polls.length).toBeGreaterThan(4);
    expect(timeouts).not.toHaveBeenCalled();
  });

  it("spreads the questions of everyone with the link", async () => {
    const firstPolls = [];
    for (const random of [0, 0.5, 0.999]) {
      vi.mocked(Math.random).mockReturnValue(random);
      const { polls } = watch([-4]);
      await pass(9_000);
      stop();
      firstPolls.push(polls[0]);
    }
    expect(firstPolls).toEqual([
      expect.closeTo(7.5),
      expect.closeTo(7.75),
      expect.closeTo(8.0),
    ]);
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
