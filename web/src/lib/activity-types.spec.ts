import { describe, expect, it } from "vitest";

import {
  AverageMetric,
  type ActivityTypeSettingsOutput,
  type ActivityType_Output,
} from "#lib/api.ts";
import { ActivityMapType, activityMapType } from "#lib/activity-types.ts";

const run = "run" as ActivityType_Output;
const soccer = "soccer" as ActivityType_Output;

const settings = (
  type: ActivityType_Output,
  mapType: ActivityMapType,
): ActivityTypeSettingsOutput =>
  ({
    type,
    averageMetric: AverageMetric.None,
    showAveragePower: false,
    bestEffortGroup: "none",
    mapType,
  }) as unknown as ActivityTypeSettingsOutput;

describe("activityMapType", () => {
  const types = [
    settings(run, ActivityMapType.Route),
    settings(soccer, ActivityMapType.Heatmap),
  ];

  it("follows the sport when the activity has no choice of its own", () => {
    expect(activityMapType(types, { sport: run, mapType: null })).toBe(
      ActivityMapType.Route,
    );
    expect(activityMapType(types, { sport: soccer, mapType: null })).toBe(
      ActivityMapType.Heatmap,
    );
  });

  it("uses the map type picked for the activity", () => {
    expect(
      activityMapType(types, { sport: run, mapType: ActivityMapType.Heatmap }),
    ).toBe(ActivityMapType.Heatmap);
    expect(
      activityMapType(types, { sport: soccer, mapType: ActivityMapType.Route }),
    ).toBe(ActivityMapType.Route);
  });
});
