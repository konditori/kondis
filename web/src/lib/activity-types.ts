import {
  Bike,
  Dumbbell,
  Footprints,
  HeartPulse,
  Mountain,
  Snowflake,
  SportShoe,
  WavesHorizontal,
} from "@lucide/svelte";
import type { Component } from "svelte";
import {
  ActivityMapType,
  AverageMetric,
  type ActivityTypeSettingsOutput,
  type ActivityType_Output,
} from "#lib/api.ts";
import { pace, speed } from "#lib/format.ts";
import { t } from "#lib/i18n.ts";
import type { Activity, ActivityType } from "#lib/types.ts";
import type { UnitSystem } from "#lib/units.ts";

export { ActivityMapType, AverageMetric };

const ICONS: Record<ActivityType, Component> = {
  alpine_ski: Snowflake,
  backcountry_ski: Snowflake,
  badminton: HeartPulse,
  basketball: HeartPulse,
  canoeing: WavesHorizontal,
  cricket: HeartPulse,
  cross_country_ski: Snowflake,
  crossfit: Dumbbell,
  dance: HeartPulse,
  e_bike_ride: Bike,
  elliptical: HeartPulse,
  e_mountain_bike_ride: Bike,
  golf: HeartPulse,
  gravel_ride: Bike,
  handcycle: Bike,
  high_intensity_interval_training: Dumbbell,
  hike: Footprints,
  ice_skate: Snowflake,
  inline_skate: SportShoe,
  kayaking: WavesHorizontal,
  kitesurf: WavesHorizontal,
  mountain_bike_ride: Bike,
  padel: HeartPulse,
  physical_therapy: HeartPulse,
  pickleball: HeartPulse,
  pilates: HeartPulse,
  racquetball: HeartPulse,
  ride: Bike,
  rock_climbing: Mountain,
  roller_ski: Mountain,
  rowing: WavesHorizontal,
  run: SportShoe,
  sail: WavesHorizontal,
  skateboard: SportShoe,
  snowboard: Snowflake,
  snowshoe: Snowflake,
  soccer: HeartPulse,
  squash: HeartPulse,
  stair_stepper: HeartPulse,
  stand_up_paddling: WavesHorizontal,
  surfing: WavesHorizontal,
  swim: WavesHorizontal,
  table_tennis: HeartPulse,
  tennis: HeartPulse,
  trail_run: SportShoe,
  velomobile: Bike,
  virtual_ride: Bike,
  virtual_row: WavesHorizontal,
  virtual_run: SportShoe,
  volleyball: HeartPulse,
  walk: Footprints,
  weight_training: Dumbbell,
  wheelchair: Footprints,
  windsurf: WavesHorizontal,
  workout: HeartPulse,
  yoga: HeartPulse,
  other: HeartPulse,
};

export const activityTypeSettings = (
  types: ActivityTypeSettingsOutput[],
  type: ActivityType_Output,
): ActivityTypeSettingsOutput => {
  const settings = types.find((candidate) => candidate.type === type);
  if (!settings) throw new Error(`Missing backend settings for ${type}`);
  return settings;
};

export const activityTypeOptions = (
  types: ActivityTypeSettingsOutput[],
): { value: ActivityType_Output; label: string }[] =>
  types.map(({ type }) => ({
    value: type,
    label: t(type),
  }));

/** The map type an activity is drawn with: its own choice, else its sport's default. */
export const activityMapType = (
  types: ActivityTypeSettingsOutput[],
  activity: Pick<Activity, "sport" | "mapType">,
): ActivityMapType =>
  activity.mapType ?? activityTypeSettings(types, activity.sport).mapType;

export const sportIcon = (type: ActivityType): Component => ICONS[type];

/** The label and value of an activity's average, as its sport gives it: a speed, a pace, or null for none. */
export function averageStat(
  metric: AverageMetric,
  metersPerSecond: number | null,
  unitSystem: UnitSystem,
): { label: string; value: string } | null {
  if (metric === AverageMetric.None) return null;
  if (metric === AverageMetric.Speed)
    return {
      label: t("average_speed"),
      value: speed(metersPerSecond, unitSystem),
    };
  return {
    label: t("pace"),
    value: pace(metersPerSecond, unitSystem, metric === AverageMetric.SwimPace),
  };
}
