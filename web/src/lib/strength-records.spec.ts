import { describe, expect, it } from "vitest";
import {
  liveStrengthRecords,
  strengthRecordText,
  topStrengthRecord,
} from "#lib/strength-records.ts";
import type { LiveActivity } from "#lib/types.ts";

const record = (
  exerciseId: string,
  kind: string,
  weightKg: number,
  previousValue: number | null = 100,
) =>
  ({
    exerciseId,
    exerciseName: exerciseId,
    kind,
    value: weightKg,
    previousValue,
    weightKg,
    reps: 3,
  }) as NonNullable<LiveActivity["strength"]>["records"][number];

describe("records of a workout in progress", () => {
  it("leaves out the first time an exercise is done, and records without the set behind them", () => {
    const { exerciseName, kind, value } = record("Row", "heaviest", 80);
    const records = liveStrengthRecords([
      record("Squat", "heaviest", 155),
      record("Curl", "heaviest", 30, null),
      // From before the server told more.
      { exerciseName, kind, value },
    ]);
    expect(records.map(({ exerciseId }) => exerciseId)).toEqual(["Squat"]);
  });

  it("picks the heaviest lift before a better estimate, and names it", () => {
    const top = topStrengthRecord(
      liveStrengthRecords([
        record("Deadlift", "e1rm", 200),
        record("Bench press", "heaviest", 107.5),
        record("Squat", "heaviest", 155),
      ]),
    );
    expect(strengthRecordText(top!, "kg")).toBe(
      "Heaviest Squat yet: 155 kg × 3",
    );
    expect(topStrengthRecord([])).toBeNull();
  });
});
