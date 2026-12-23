import { AverageMetric } from "#lib/activity-types.ts";
import type { ActivityTypeSettingsOutput } from "#lib/api.ts";
import {
  dateTimeFormat,
  distance,
  duration,
  numberFormat,
  pace,
  speed,
} from "#lib/format.ts";
import { t } from "#lib/i18n.ts";
import {
  appWeightUnit,
  formatWeightIn,
  toUnit,
  type WeightUnit,
} from "#lib/strength.ts";
import type { Activity } from "#lib/types.ts";
import type { UnitSystem } from "#lib/units.ts";

export const STRENGTH_SPORT = "weight_training";

/** A total lifted, whole units with grouping: "16,840 kg". */
export function formatVolume(kg: number, unit: WeightUnit): string {
  const amount = numberFormat({ maximumFractionDigits: 0 }).format(
    toUnit(kg, unit),
  );
  return `${amount} ${unit}`;
}

export type MonthTotal = {
  month: string;
  sport: string;
  count: number;
  distance: number;
  movingTime: number;
  volumeKg: number;
};

/** An activity's local wall-clock start, as a Date whose UTC fields read as the local time. */
export function localStart(
  activity: Pick<Activity, "startedAt" | "timezoneOffsetMinutes">,
  timeZone: string,
): Date {
  const instant = Date.parse(activity.startedAt);
  if (activity.timezoneOffsetMinutes !== null)
    return new Date(instant + activity.timezoneOffsetMinutes * 60_000);
  // Saved without an offset: read it in the viewer's zone, as the server does for the month totals.
  const parts = Object.fromEntries(
    dateTimeFormat(
      {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23",
      },
      "en-US",
    )
      .formatToParts(new Date(instant))
      .map(({ type, value }) => [type, Number(value)]),
  );
  return new Date(
    Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
      parts.second,
    ),
  );
}

export function monthKey(local: Date): string {
  return `${local.getUTCFullYear()}-${String(local.getUTCMonth() + 1).padStart(2, "0")}`;
}

export type LogEntry = { activity: Activity; local: Date };
export type LogMonth = { key: string; entries: LogEntry[] };

/**
 * Groups activities, newest first, by the local month each started in. An activity keeps its entry from `known`, so
 * that adding a page to the log leaves the rows already shown alone.
 */
export function groupByMonth(
  activities: Activity[],
  timeZone: string,
  known = new WeakMap<Activity, LogEntry>(),
): LogMonth[] {
  const months: LogMonth[] = [];
  for (const activity of activities) {
    let entry = known.get(activity);
    if (!entry) {
      entry = { activity, local: localStart(activity, timeZone) };
      known.set(activity, entry);
    }
    const key = monthKey(entry.local);
    const last = months.at(-1);
    if (last?.key === key) last.entries.push(entry);
    else months.push({ key, entries: [entry] });
  }
  return months;
}

export type MonthSummary = {
  count: number;
  distance: number;
  movingTime: number;
  workouts: number;
  volumeKg: number;
};

/** Adds up the per-sport rows the server sends into one summary per month. */
export function summarizeMonths(rows: MonthTotal[]): Map<string, MonthSummary> {
  const months = new Map<string, MonthSummary>();
  for (const row of rows) {
    const summary = months.get(row.month) ?? {
      count: 0,
      distance: 0,
      movingTime: 0,
      workouts: 0,
      volumeKg: 0,
    };
    summary.count += row.count;
    summary.distance += row.distance;
    summary.movingTime += row.movingTime;
    summary.volumeKg += row.volumeKg;
    if (row.sport === STRENGTH_SPORT) summary.workouts += row.count;
    months.set(row.month, summary);
  }
  return months;
}

function counted(
  count: number,
  one: Parameters<typeof t>[0],
  many: Parameters<typeof t>[0],
) {
  return count === 1 ? t(one) : t(many, { count });
}

/** "9 h 40 min" for a month's total time. */
export function totalTime(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours} h ${minutes % 60} min` : `${minutes} min`;
}

export function monthTotalsText(
  summary: MonthSummary,
  unitSystem: UnitSystem,
): string[] {
  return [
    counted(summary.count, "profile_activities_one", "profile_activities"),
    ...(summary.distance > 0 ? [distance(summary.distance, unitSystem)] : []),
    ...(summary.movingTime > 0 ? [totalTime(summary.movingTime)] : []),
    ...(summary.workouts > 0
      ? [counted(summary.workouts, "profile_workouts_one", "profile_workouts")]
      : []),
    ...(summary.volumeKg > 0
      ? [formatVolume(summary.volumeKg, appWeightUnit(unitSystem))]
      : []),
  ];
}

export function monthLabel(key: string): string {
  const [year, month] = key.split("-").map(Number);
  const label = dateTimeFormat({
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, 1)));
  return label.charAt(0).toLocaleUpperCase() + label.slice(1);
}

export function dayLabel(local: Date): { weekday: string; day: string } {
  const weekday = dateTimeFormat({
    weekday: "short",
    timeZone: "UTC",
  })
    .format(local)
    .replace(/\.$/, "");
  return { weekday, day: String(local.getUTCDate()) };
}

export type LogRow = {
  /** Three values that line up in columns from row to row; an empty string keeps the column. */
  stats: [string, string, string];
  /** A quieter second line: the heaviest set of a workout. */
  detail: string | null;
  records: number;
};

export function logRow(
  activity: Activity,
  activityTypes: ActivityTypeSettingsOutput[],
  unitSystem: UnitSystem,
): LogRow {
  const { strength } = activity;
  if (strength) {
    const unit = strength.weightUnit ?? appWeightUnit(unitSystem);
    const top = strength.topSets.toSorted(
      (left, right) => right.weightKg - left.weightKg || right.reps - left.reps,
    )[0];
    return {
      stats: [
        counted(strength.exerciseCount, "profile_lifts_one", "profile_lifts"),
        counted(strength.setCount, "profile_sets_one", "profile_sets"),
        strength.volumeKg > 0 ? formatVolume(strength.volumeKg, unit) : "",
      ],
      detail: top
        ? `${top.exerciseName} ${t("strength_weight_times_reps", {
            weight: formatWeightIn(top.weightKg, unit),
            reps: top.reps,
          })}`
        : null,
      // As on the feed card: the first time a lift is done sets records, but they are no news.
      records: strength.records.length,
    };
  }
  const metrics = activity.metrics;
  const averageMetric =
    activityTypes.find(({ type }) => type === activity.sport)?.averageMetric ??
    AverageMetric.Pace;
  const average =
    !metrics || averageMetric === AverageMetric.None
      ? ""
      : averageMetric === AverageMetric.Speed
        ? speed(metrics.avgSpeed, unitSystem)
        : pace(
            metrics.avgSpeed,
            unitSystem,
            averageMetric === AverageMetric.SwimPace,
          );
  return {
    stats: [
      metrics?.distance ? distance(metrics.distance, unitSystem) : "",
      metrics ? duration(metrics.movingTime ?? metrics.elapsedTime) : "",
      average === "—" ? "" : average,
    ],
    detail: null,
    records: activity.achievementCount ?? 0,
  };
}
