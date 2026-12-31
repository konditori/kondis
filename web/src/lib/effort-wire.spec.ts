import { describe, expect, it } from "vitest";

import { packHistory, unpackHistory } from "./effort-wire";
import type { BestEffortHistory } from "./types";

/** 400 runs that took a time with all the decimals that the API sends. */
const efforts = Array.from({ length: 400 }, (_, index) => {
  const value = 1400 + 300 * Math.sin(index * 7);
  return {
    activityId: `3a7fe537-14fb-4714-b4a4-${(index * 7919).toString(16).padStart(12, "0")}`,
    activityName: index % 9 ? `Run "${index}" 🚴` : null,
    sport: "run" as BestEffortHistory["efforts"][number]["sport"],
    startedAt: new Date(1.2e12 + index * 86_437_623).toISOString(),
    elapsedTime: value,
    value,
    overallRank: ((index * 37) % 400) + 1,
    year: 2008 + Math.floor(index / 100),
    yearRank: (index % 100) + 1,
  };
});

const history = {
  sport: "run",
  type: "5k",
  valueKind: "duration",
  higherIsBetter: false,
  distance: 5000,
  duration: null,
  options: [{ type: "5k", valueKind: "duration" }],
  efforts,
} as BestEffortHistory;

const trip = (value: BestEffortHistory) => unpackHistory(packHistory(value));

describe("a best-effort history on its way to the page", () => {
  it("comes back the same in less than half of the size", () => {
    expect(trip(history)).toStrictEqual(history);
    expect(packHistory(history).length).toBeLessThan(
      JSON.stringify(history).length / 2,
    );
  });

  it.each([
    ["no efforts", []],
    ["one effort", efforts.slice(0, 1)],
    [
      "values that are not the elapsed time",
      efforts.map((effort) => ({ ...effort, value: effort.value * 7.31 })),
    ],
  ])("comes back the same with %s", (_, some) => {
    const value = { ...history, efforts: some };
    expect(trip(value)).toStrictEqual(value);
  });

  it.each([
    ["one value that is not the elapsed time", { value: 1 / 3 }],
    ["an id in capitals", { activityId: efforts[0]!.activityId.toUpperCase() }],
    ["an id of another kind", { activityId: "activity-1" }],
    ["a time in another form", { startedAt: "2026-06-23T14:02:24Z" }],
    ["a time with microseconds", { startedAt: "2026-06-23T14:02:24.123456Z" }],
    ["a time that is none", { startedAt: "" }],
    ["no elapsed time", { elapsedTime: null }],
    ["a value more", { power: 210 }],
  ])("comes back the same with %s", (_, part) => {
    for (const at of [0, 200, 399]) {
      const changed = { ...efforts[at], ...part } as (typeof efforts)[number];
      const value = { ...history, efforts: efforts.toSpliced(at, 1, changed) };
      expect(trip(value)).toStrictEqual(value);
    }
  });
});
