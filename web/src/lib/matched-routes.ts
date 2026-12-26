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
  const years = dated.map(({ startedAt }) => new Date(startedAt).getFullYear());
  const overall = ranks(
    dated.map((_, index) => index),
    speeds,
  );
  const yearly = new Map<number, number>();
  for (const indices of Map.groupBy(
    dated.map((_, index) => index),
    (index) => years[index],
  ).values())
    for (const [index, rank] of ranks(indices, speeds)) yearly.set(index, rank);
  return dated.map((activity, index) => ({
    activity,
    year: years[index],
    speed: speeds[index],
    overallRank: overall.get(index) ?? null,
    yearRank: yearly.get(index) ?? null,
  }));
}

/** Places 1, 2, 3… among `indices` by speed, fastest first; the earlier of a tie ranks first. */
function ranks(indices: number[], speeds: (number | null)[]) {
  return new Map(
    indices
      .filter((index) => speeds[index] !== null)
      .toSorted((a, b) => speeds[b]! - speeds[a]! || a - b)
      .map((index, place) => [index, place + 1]),
  );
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
