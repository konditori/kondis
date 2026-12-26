import { describe, expect, it } from "vitest";

import {
  groupByMonth,
  localStart,
  logRow,
  monthLabel,
  monthTotalsText,
  STRENGTH_SPORT,
  summarizeMonths,
  totalTime,
  type LogEntry,
} from "#lib/profile-log.ts";
import type { Activity } from "#lib/types.ts";

const activity = (overrides: Partial<Activity>): Activity => ({
  id: crypto.randomUUID(),
  sport: "run" as Activity["sport"],
  name: null,
  description: null,
  excludeFromRankings: false,
  mapType: null,
  tags: [],
  startedAt: "2026-12-14T07:00:00.000Z",
  timezoneOffsetMinutes: 0,
  location: null,
  metrics: null,
  createdAt: "2026-12-14T08:00:00.000Z",
  updatedAt: "2026-12-14T08:00:00.000Z",
  track: null,
  images: [],
  ...overrides,
});

const types = [
  {
    type: "run",
    averageMetric: "pace",
    showAveragePower: false,
    bestEffortGroup: "run",
  },
  {
    type: "ride",
    averageMetric: "speed",
    showAveragePower: true,
    bestEffortGroup: "ride",
  },
] as never;

const metrics = (distance: number, movingTime: number, avgSpeed: number) => ({
  elapsedTime: movingTime + 60,
  movingTime,
  distance,
  elevationGain: null,
  elevationLoss: null,
  avgSpeed,
  maxSpeed: null,
  avgHr: null,
  maxHr: null,
  avgCadence: null,
  maxCadence: null,
  avgPower: null,
  maxPower: null,
  normalizedPower: null,
  calories: null,
});

describe("profile log", () => {
  it("puts an activity in the month of its own local start", () => {
    const lateMarch = "2026-03-31T22:30:00.000Z";
    const stockholm = activity({
      startedAt: lateMarch,
      timezoneOffsetMinutes: 120,
    });
    const london = activity({
      startedAt: lateMarch,
      timezoneOffsetMinutes: 60,
    });
    const unknown = activity({
      startedAt: lateMarch,
      timezoneOffsetMinutes: null,
    });

    expect(localStart(stockholm, "UTC").toISOString()).toBe(
      "2026-04-01T00:30:00.000Z",
    );
    expect(localStart(london, "UTC").toISOString()).toBe(
      "2026-03-31T23:30:00.000Z",
    );
    expect(localStart(unknown, "Asia/Tokyo").toISOString()).toBe(
      "2026-04-01T07:30:00.000Z",
    );
    expect(
      groupByMonth([stockholm, london, unknown], "UTC").map(
        ({ key, entries }) => [key, entries.length],
      ),
    ).toEqual([
      ["2026-04", 1],
      ["2026-03", 2],
    ]);
  });

  it("keeps the entries of the activities already shown when a page is added", () => {
    const first = [activity({}), activity({ timezoneOffsetMinutes: null })];
    const known = new WeakMap<Activity, LogEntry>();
    const before = groupByMonth(first, "Asia/Tokyo", known);
    const after = groupByMonth([...first, activity({})], "Asia/Tokyo", known);

    expect(after[0].entries).toHaveLength(3);
    expect(after[0].entries[0]).toBe(before[0].entries[0]);
    expect(after[0].entries[1]).toBe(before[0].entries[1]);
    expect(after).toEqual(
      groupByMonth(
        after[0].entries.map((entry) => entry.activity),
        "Asia/Tokyo",
      ),
    );
  });

  it("adds up a month's sports and counts strength workouts apart", () => {
    const months = summarizeMonths([
      {
        month: "2026-12",
        sport: "run" as Activity["sport"],
        count: 3,
        distance: 25_000,
        movingTime: 9000,
        volumeKg: 0,
      },
      {
        month: "2026-12",
        sport: STRENGTH_SPORT,
        count: 2,
        distance: 0,
        movingTime: 7200,
        volumeKg: 12_345.6,
      },
      {
        month: "2026-11",
        sport: "ride" as Activity["sport"],
        count: 1,
        distance: 40_000,
        movingTime: 5400,
        volumeKg: 0,
      },
    ]);

    expect(months.get("2026-12")).toEqual({
      count: 5,
      distance: 25_000,
      movingTime: 16_200,
      workouts: 2,
      volumeKg: 12_345.6,
    });
    expect(monthTotalsText(months.get("2026-12")!, "metric")).toEqual([
      "5 activities",
      "25.0 km",
      "4 h 30 min",
      "2 workouts",
      "12,346 kg",
    ]);
    expect(monthTotalsText(months.get("2026-11")!, "metric")).toEqual([
      "1 activity",
      "40.0 km",
      "1 h 30 min",
    ]);
    expect(totalTime(45 * 60)).toBe("45 min");
    expect(monthLabel("2026-12")).toBe("December 2026");
  });

  it("lines up distance, time and pace or speed for endurance", () => {
    expect(
      logRow(
        activity({ metrics: metrics(10_200, 3130, 3.26), achievementCount: 2 }),
        types,
        "metric",
      ),
    ).toEqual({
      stats: ["10.2 km", "52:10", "5:07 min/km"],
      detail: null,
      records: 2,
    });
    expect(
      logRow(
        activity({
          sport: "ride" as Activity["sport"],
          metrics: metrics(14_800, 2282, 6.48),
        }),
        types,
        "metric",
      ).stats,
    ).toEqual(["14.8 km", "38:02", "23.3 km/h"]);
    expect(logRow(activity({ metrics: null }), types, "metric").stats).toEqual([
      "",
      "",
      "",
    ]);
  });

  it("shows lifts, sets, volume and the heaviest set for strength", () => {
    const strength = {
      workoutId: crypto.randomUUID(),
      durationSeconds: 3600,
      exerciseCount: 1,
      setCount: 22,
      workingSets: 18,
      reps: 90,
      volumeKg: 8400,
      topSets: [
        { exerciseId: "a", exerciseName: "Squat", weightKg: 90, reps: 5 },
        {
          exerciseId: "b",
          exerciseName: "Bench press",
          weightKg: 100,
          reps: 5,
        },
      ],
      recordCount: 3,
      records: [
        {
          exerciseId: "b",
          exerciseName: "Bench press",
          kind: "heaviest",
          value: 100,
          previousValue: 97.5,
          weightKg: 100,
          reps: 5,
        },
      ],
      exercises: [],
      year: 2026,
      weightUnit: "kg",
    } as unknown as NonNullable<Activity["strength"]>;

    expect(
      logRow(
        activity({ sport: "weight_training" as Activity["sport"], strength }),
        types,
        "metric",
      ),
    ).toEqual({
      stats: ["1 lift", "22 sets", "8,400 kg"],
      detail: "Bench press 100 kg × 5",
      records: 1,
    });
  });
});
