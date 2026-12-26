import { describe, expect, it } from "vitest";

import {
  routeActivity,
  routeChartValue,
  routeEfforts,
  routeSpeed,
} from "#lib/matched-routes.ts";
import type { Activity } from "#lib/types.ts";

const run = (id: string, startedAt: string, avgSpeed: number | null) =>
  ({
    id,
    sport: "run",
    name: id,
    startedAt,
    metrics: { elapsedTime: 1800, movingTime: 1750, avgSpeed },
  }) as unknown as Activity;

describe("matched route efforts", () => {
  const efforts = routeEfforts([
    run("late", "2025-06-01T08:00:00", 3.2),
    run("first", "2024-03-01T08:00:00", 3.0),
    run("no-speed", "2024-05-01T08:00:00", null),
    run("tie", "2024-07-01T08:00:00", 3.0),
    run("fastest", "2025-01-01T08:00:00", 3.5),
  ]);

  it("lists every activity oldest first, with its year", () => {
    expect(efforts.map(({ activity }) => activity.id)).toEqual([
      "first",
      "no-speed",
      "tie",
      "fastest",
      "late",
    ]);
    expect(efforts.map(({ year }) => year)).toEqual([
      2024, 2024, 2024, 2025, 2025,
    ]);
  });

  it("ranks by speed on the route and in each year, the earlier of a tie first", () => {
    expect(efforts.map(({ overallRank }) => overallRank)).toEqual([
      3,
      null,
      4,
      1,
      2,
    ]);
    expect(efforts.map(({ yearRank }) => yearRank)).toEqual([1, null, 2, 1, 2]);
  });
});

describe("matched route chart values", () => {
  it("plots a run's pace in seconds per kilometre or mile", () => {
    expect(routeChartValue(4, false, "metric")).toBe(250);
    expect(routeChartValue(4, false, "imperial")).toBeCloseTo(402.336);
  });

  it("plots a ride's speed in km/h or mph", () => {
    expect(routeChartValue(10, true, "metric")).toBe(36);
    expect(routeChartValue(10, true, "imperial")).toBeCloseTo(22.36936);
  });

  it("turns a plotted value back into a speed", () => {
    for (const bySpeed of [true, false])
      for (const units of ["metric", "imperial"] as const)
        expect(
          routeSpeed(routeChartValue(3.7, bySpeed, units), bySpeed, units),
        ).toBeCloseTo(3.7);
    expect(routeSpeed(0, false, "metric")).toBe(0);
  });
});

describe("the activities sent to the page", () => {
  it("carry what it shows and nothing else", () => {
    const activity = {
      ...run("one", "2025-06-01T08:00:00", 3.2),
      description: "Not shown",
      tags: ["race"],
      location: { latitude: 59.3, longitude: 18.1 },
    } as Activity;
    activity.metrics!.avgHr = 150;
    expect(routeActivity(activity)).toEqual({
      id: "one",
      sport: "run",
      name: "one",
      startedAt: "2025-06-01T08:00:00",
      metrics: { elapsedTime: 1800, movingTime: 1750, avgSpeed: 3.2 },
    });
    expect(routeActivity({ ...activity, metrics: null }).metrics).toBeNull();
  });
});
