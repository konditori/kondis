import { METERS_PER_MILE } from "#lib/format.ts";
import type { Activity } from "#lib/types.ts";
import type { UnitSystem } from "#lib/units.ts";

const MPH_PER_METER_PER_SECOND = 2.236936;

/** What the page shows of an activity on a matched route. */
export type RouteActivity = Pick<
  Activity,
  "id" | "sport" | "name" | "startedAt"
> & {
  metrics: Pick<
    NonNullable<Activity["metrics"]>,
    "elapsedTime" | "movingTime" | "avgSpeed"
  > | null;
};

/** `activity` without what the page does not show, which is most of it: a route can have hundreds. */
export function routeActivity(activity: Activity): RouteActivity {
  const { id, sport, name, startedAt, metrics } = activity;
  return {
    id,
    sport,
    name,
    startedAt,
    metrics: metrics && {
      elapsedTime: metrics.elapsedTime,
      movingTime: metrics.movingTime,
      avgSpeed: metrics.avgSpeed,
    },
  };
}

/** One activity on a matched route, ranked by how fast it went, as best efforts are ranked. */
export type RouteEffort = {
  activity: RouteActivity;
  /** The year it was done in, in the viewer's time zone. */
  year: number;
  /** Average speed in metres per second, or null when the activity has none. */
  speed: number | null;
  /** 1 for the fastest on the route, 2 for the next, and so on; null without a speed. */
  overallRank: number | null;
  /** The same, counted within its year. */
  yearRank: number | null;
};

/** The activities on a matched route, oldest first, each ranked on the route and in its year by average
    speed. The fastest pace and the highest speed are the same thing, so runs and rides rank alike. Of two
    equally fast, the earlier ranks first. Activities without a speed are kept, unranked. */
export function routeEfforts(
  activities: readonly RouteActivity[],
): RouteEffort[] {
  const dated = activities
    .filter(({ startedAt }) => Number.isFinite(Date.parse(startedAt)))
    .toSorted((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  const speeds = dated.map(({ metrics }) =>
    metrics?.avgSpeed && metrics.avgSpeed > 0 ? metrics.avgSpeed : null,
  );
  return rankInTime(
    dated.map((activity, index) => ({
      startedAt: activity.startedAt,
      value: speeds[index],
      activity,
    })),
  ).map(({ entry, ...ranks }) => ({
    activity: entry.activity,
    speed: entry.value,
    ...ranks,
  }));
}

/** Each entry with its place, 1, 2, 3…, among all of them and within its year in the viewer's time zone. The highest
    value ranks first, and of a tie the earlier. Takes the entries oldest first; one without a value gets no place. */
export function rankInTime<
  T extends { startedAt: string; value: number | null },
>(entries: readonly T[]) {
  const ranked = entries.map((entry) => ({
    entry,
    year: new Date(entry.startedAt).getFullYear(),
    overallRank: null as number | null,
    yearRank: null as number | null,
  }));
  const placed = new Map<number, number>();
  ranked
    .filter(({ entry }) => entry.value !== null)
    .toSorted((a, b) => b.entry.value! - a.entry.value!)
    .forEach((one, index) => {
      one.overallRank = index + 1;
      one.yearRank = (placed.get(one.year) ?? 0) + 1;
      placed.set(one.year, one.yearRank);
    });
  return ranked;
}

/** A speed as the chart plots it, in the units it is read in: a ride's speed in km/h or mph, a run's pace in
    seconds per kilometre or mile. The value axis then steps in round numbers of what is shown. */
export function routeChartValue(
  speed: number,
  bySpeed: boolean,
  unitSystem: UnitSystem,
): number {
  const metric = unitSystem === "metric";
  if (bySpeed) return speed * (metric ? 3.6 : MPH_PER_METER_PER_SECOND);
  return (metric ? 1000 : METERS_PER_MILE) / speed;
}

/** The speed in metres per second that `routeChartValue` gave `value` for. */
export function routeSpeed(
  value: number,
  bySpeed: boolean,
  unitSystem: UnitSystem,
): number {
  if (!(value > 0)) return 0;
  const metric = unitSystem === "metric";
  if (bySpeed) return value / (metric ? 3.6 : MPH_PER_METER_PER_SECOND);
  return (metric ? 1000 : METERS_PER_MILE) / value;
}
