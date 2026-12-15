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

describe("weight units", () => {
  const unitSet = (weightKg: number | null, enteredUnit: string) => ({
    weightKg,
    enteredUnit,
  });

  it("follows the last set with a weight, else the account's unit", async () => {
    const { workoutUnit } = await import("#lib/strength.ts");
    expect(workoutUnit([], "kg")).toBe("kg");
    expect(workoutUnit([{ sets: [unitSet(null, "lb")] }], "kg")).toBe("kg");
    expect(
      workoutUnit(
        [
          { sets: [unitSet(60, "kg")] },
          { sets: [unitSet(61.23, "lb"), unitSet(null, "kg")] },
        ],
        "kg",
      ),
    ).toBe("lb");
    expect(workoutUnit([{ sets: [] }], "lb")).toBe("lb");
  });

  it("finds the one unit a workout's weighted sets share", async () => {
    const { sharedUnit } = await import("#lib/strength.ts");
    expect(sharedUnit([unitSet(61.23, "lb"), unitSet(null, "kg")])).toBe("lb");
    expect(sharedUnit([unitSet(60, "kg"), unitSet(61.23, "lb")])).toBe(
      undefined,
    );
    expect(sharedUnit([])).toBe(undefined);
  });

  it("loads a US bar with pound plates", async () => {
    const { barIn, formatWeightIn, lbBar, loadPlates, toUnit } =
      await import("#lib/strength.ts");
    expect(lbBar(20)).toBe(45);
    expect(lbBar(15)).toBe(35);
    const bar = barIn("lb", { barKg: 20, plates: [], collarKg: 2.5 });
    expect(bar.weight).toBe(45);
    expect(bar.collars).toBe(0);
    // 135 lb typed in pounds is stored in kilos and comes back as 135.
    const kg = 135 * 0.45359237;
    expect(formatWeightIn(kg, "lb")).toBe("135 lb");
    const load = loadPlates(toUnit(kg, "lb"), bar.weight, bar.plates);
    expect(load.perSide).toEqual([{ weightKg: 45, count: 1 }]);
    expect(load.shortKg).toBe(0);
    expect(loadPlates(225, 45, bar.plates).perSide).toEqual([
      { weightKg: 45, count: 2 },
    ]);
  });

  it("draws a pound plate as the kilo plate it stands in for", async () => {
    const { plateLooks } = await import("#lib/strength.ts");
    expect(plateLooks(45, "lb")).toBe(20);
    expect(plateLooks(10, "lb")).toBe(5);
    expect(plateLooks(20, "kg")).toBe(20);
  });

  it("loads a set from the active gym of its unit", async () => {
    const { gymKit, loadPlates, newGym } = await import("#lib/strength.ts");
    const home = { ...newGym("kg", "home", null), active: true };
    const away = { ...newGym("kg", "away", "Hotel"), bar: 15 };
    const us = {
      ...newGym("lb", "us", null),
      active: true,
      collarOn: true,
      plates: [
        { weight: 45, count: 2, color: "#ff0000" },
        { weight: 25, count: null, color: null },
      ],
    };
    const preferences = {
      barKg: 20,
      collarKg: 0,
      plates: [],
      gyms: [home, away, us],
    };
    const kilo = gymKit("kg", preferences);
    expect(kilo.gym?.id).toBe("home");
    expect(kilo.weight).toBe(20);
    expect(kilo.collars).toBe(0);
    // The exercise's own bar wins; a pound gym takes its bar nearest to it.
    expect(gymKit("kg", preferences, 15).weight).toBe(15);
    expect(gymKit("lb", preferences, 20).weight).toBe(44);
    const pounds = gymKit("lb", preferences);
    expect(pounds.weight).toBe(45);
    expect(pounds.collars).toBe(5.5);
    expect(pounds.colours).toEqual({ 45: "#ff0000" });
    // One pair of 45s, then 25s without a limit: 45 + 2 × 5.5 + 2 × (45 + 25 + 25) = 246.
    expect(
      loadPlates(246, pounds.weight, pounds.plates, pounds.collars).perSide,
    ).toEqual([
      { weightKg: 45, count: 1 },
      { weightKg: 25, count: 2 },
    ]);
  });

  it("falls back to the kilo stock and a US bar without gyms", async () => {
    const { gymKit } = await import("#lib/strength.ts");
    const preferences = {
      barKg: 20,
      collarKg: 2.5,
      plates: [{ weightKg: 25, count: 2 }],
    };
    expect(gymKit("kg", preferences)).toMatchObject({
      weight: 20,
      collars: 2.5,
    });
    expect(gymKit("lb", preferences).weight).toBe(45);
  });

  it("colours a plate as picked, with a darker edge and readable text", async () => {
    const { plateLook, plateColour } = await import("#lib/strength.ts");
    expect(plateLook(20, "kg", "#ffffff")).toEqual({
      fill: "#ffffff",
      edge: "#a6a6a6",
      text: "#202226",
    });
    expect(plateLook(20, "kg", "#1e1e1e").text).toBe("#FFFFFF");
    expect(plateLook(45, "lb", null)).toEqual(plateColour(20));
    expect(plateLook(55, "lb")).toEqual(plateColour(25));
  });

  it("rounds an estimate in the workout's unit or the account's", async () => {
    const { formatStrengthEstimate } = await import("#lib/strength.ts");
    expect(formatStrengthEstimate(100, "imperial")).toBe("220 lb");
    expect(formatStrengthEstimate(100, "metric")).toBe("100 kg");
    expect(formatStrengthEstimate(100, "lb")).toBe("220 lb");
  });
});
