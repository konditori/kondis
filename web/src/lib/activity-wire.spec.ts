import { describe, expect, it } from "vitest";

import { packActivity, unpackActivity } from "./activity-wire";
import type { ActivityDetail } from "./types";

/** A run with a sample each second, with the decimals that the API sends. */
const samples = Array.from({ length: 2000 }, (_, time) => ({
  time,
  distance: Math.round(time * 283.7 + 40 * Math.sin(time)) / 100,
  altitude: Math.round(400 + 90 * Math.sin(time / 60)) / 10,
  heartRate: 140 + (time % 17),
  coordinate: [
    Math.round(18_063_240 + 900 * Math.sin(time / 90) + 23 * time) / 1e6,
    Math.round(-59_334_591 + 700 * Math.cos(time / 70)) / 1e6,
  ] as [number, number],
}));

const route = samples.map(({ time, coordinate }) => ({ time, coordinate }));
const profile = samples.map(({ coordinate: _, ...sample }) => sample);
const activity = {
  id: "activity-1",
  name: '</script> \u2028 "🚴"',
  images: [],
  track: {
    type: "LineString",
    coordinates: samples.map(({ coordinate }) => coordinate),
  },
  analysis: {
    splits: [{ distance: 1000, avgHr: null }],
    profile,
    route,
  },
  heatmapRoute: null,
  bestEfforts: null,
} as unknown as ActivityDetail;

const trip = (value: unknown) =>
  unpackActivity(packActivity(value as ActivityDetail));

describe("an activity on its way to the page", () => {
  it("comes back the same in less than a quarter of the size", () => {
    const packed = packActivity(activity);

    expect(unpackActivity(packed)).toStrictEqual(activity);
    expect(packed.length).toBeLessThan(JSON.stringify(activity).length / 4);
  });

  it("cannot be read by a tab from before the lists were packed", () => {
    expect(() => JSON.parse(packActivity(activity))).toThrow(SyntaxError);
  });

  it.each([
    ["no recording", { track: null, analysis: null, heatmapRoute: null }],
    ["a heatmap", { track: null, analysis: null, heatmapRoute: route }],
    ["empty lists", { analysis: { splits: [], profile: [], route: [] } }],
    ["one sample", { track: { type: "LineString", coordinates: [[1.5, -2]] } }],
  ])("comes back the same with %s", (_, part) => {
    const value = { ...activity, ...part };
    expect(trip(value)).toStrictEqual(value);
  });

  it.each([
    ["a sample without a heart rate", { ...profile[0], heartRate: null }],
    ["a sample with a text", { ...profile[0], altitude: "high" }],
    ["more decimals than it packs", { ...profile[0], distance: 1 / 3 }],
    ["a number too large to subtract", { ...profile[0], distance: 2 ** 60 }],
    ["a sample with a value more", { ...profile[0], cadence: 80 }],
    ["a sample with a value less", { time: 5, distance: 3, altitude: 1 }],
    [
      "another value in place of one",
      { time: 5, distance: 3, altitude: 1, power: 2 },
    ],
    ["a missing sample", null],
    ["a list as a sample", [1, 2, 3, 4]],
  ])("comes back the same with %s", (_, sample) => {
    for (const at of [0, 1000, 1999]) {
      const changed = profile.toSpliced(at, 1, sample as never);
      const value = {
        ...activity,
        analysis: { ...activity.analysis!, profile: changed },
      };
      expect(trip(value)).toStrictEqual(value);
    }
  });

  it("comes back the same with an altitude in the coordinates", () => {
    const coordinates = [
      [18.1, 59.3, 12.5],
      [18.2, 59.4, null],
    ];
    const value = { ...activity, track: { type: "LineString", coordinates } };
    expect(trip(value)).toStrictEqual(value);
    coordinates.push([18.3, 59.5]);
    expect(trip(value)).toStrictEqual(value);
  });
});
