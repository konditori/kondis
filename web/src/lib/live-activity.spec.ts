import { describe, expect, it, vi } from "vitest";
import { applyLiveActivities, refreshLiveActivity } from "./live-activity";
import type { LiveActivity } from "./types";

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
