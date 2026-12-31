import { t } from "#lib/i18n.ts";
import { formatWeightIn, type WeightUnit } from "#lib/strength.ts";
import type { Activity, LiveActivity } from "#lib/types.ts";

type ActivityRecord = NonNullable<Activity["strength"]>["records"][number];
export type StrengthRecord = Pick<
  ActivityRecord,
  "exerciseId" | "exerciseName" | "weightKg" | "reps"
> & { kind: `${ActivityRecord["kind"]}` };

const PRIORITY = { heaviest: 0, e1rm: 1, reps_at_weight: 2 };

/** The workout's most notable record: a heavier lift beats a better estimate beats more reps. */
export function topStrengthRecord<T extends StrengthRecord>(
  records: readonly T[],
): T | null {
  return (
    records
      .toSorted(
        (left, right) =>
          PRIORITY[left.kind] - PRIORITY[right.kind] ||
          right.weightKg - left.weightKg,
      )
      .at(0) ?? null
  );
}

export function strengthRecordText(
  record: StrengthRecord,
  unit: WeightUnit,
): string {
  const weight = formatWeightIn(record.weightKg, unit);
  if (record.kind === "reps_at_weight")
    return t("strength_achievement_reps", {
      exercise: record.exerciseName,
      weight,
      reps: record.reps,
    });
  return t(
    record.kind === "heaviest"
      ? "strength_achievement_heaviest"
      : "strength_achievement_e1rm",
    {
      exercise: record.exerciseName,
      set: t("strength_weight_times_reps", { weight, reps: record.reps }),
    },
  );
}

/**
The records of a workout in progress that the feed will also show once it is finished. The first time an
exercise is done sets every record, which is no news.
*/
export function liveStrengthRecords(
  records: NonNullable<LiveActivity["strength"]>["records"],
): StrengthRecord[] {
  return records.flatMap(
    ({ exerciseId, exerciseName, kind, previousValue, weightKg, reps }) =>
      exerciseId &&
      previousValue != null &&
      weightKg !== undefined &&
      reps !== undefined
        ? [{ exerciseId, exerciseName, kind, weightKg, reps }]
        : [],
  );
}
