import { describe, expect, it } from "vitest";
import { workoutRecordStates } from "#lib/strength.ts";

const set = (
  id: string,
  weightKg: number,
  reps: number,
  done = false,
  kind = "working",
) => ({
  id,
  kind,
  failed: false,
  completedAt: done ? "2026-12-07T10:00:00Z" : null,
  weightKg,
  reps,
  targetWeightKg: null,
  targetReps: null,
});

const states = (sets: ReturnType<typeof set>[]) => {
  const result = workoutRecordStates(
    [{ exerciseId: "squat", sets }],
    [],
    "epley",
  );
  return sets.map((s) => {
    const state = result.get(s.id);
    return state ? (state.pending ? "pending" : "record") : "-";
  });
};

describe("workoutRecordStates", () => {
  it("marks only the first of identical open sets as a record", () => {
    expect(
      states([
        set("w", 20, 10, false, "warmup"),
        set("1", 40, 5),
        set("2", 40, 5),
        set("3", 40, 5),
      ]),
    ).toEqual(["-", "pending", "-", "-"]);
  });

  it("keeps the record on the first set once it is done, and none on the same sets after it", () => {
    expect(
      states([
        set("w", 20, 10, false, "warmup"),
        set("1", 40, 5, true),
        set("2", 40, 5),
        set("3", 40, 5),
        set("4", 40, 5),
      ]),
    ).toEqual(["-", "record", "-", "-", "-"]);
  });

  it("marks a heavier open set after a planned one", () => {
    expect(states([set("1", 40, 5), set("2", 45, 5)])).toEqual([
      "pending",
      "pending",
    ]);
  });

  it("gives a set done out of order the record, and none to the open set it matches", () => {
    expect(states([set("1", 40, 5), set("2", 40, 5, true)])).toEqual([
      "-",
      "record",
    ]);
  });
});
