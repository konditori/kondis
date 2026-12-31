import { describe, expect, it } from "vitest";
import { drawnLoad, workoutRecordStates } from "#lib/strength.ts";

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
    const { plateLook, plateLooks, plateColour } =
      await import("#lib/strength.ts");
    expect(plateLook(20, "kg", "#ffffff")).toEqual({
      fill: "#ffffff",
      edge: "#a6a6a6",
      text: "#202226",
    });
    expect(plateLook(20, "kg", "#1e1e1e").text).toBe("#FFFFFF");
    expect(plateLook(45, "lb", null)).toEqual(plateColour(20));
    expect(plateLook(55, "lb")).toEqual(plateColour(25));
    expect(plateLooks(20, "kg")).toBe(20);
  });

  it("rounds an estimate in the workout's unit or the account's", async () => {
    const { formatStrengthEstimate } = await import("#lib/strength.ts");
    expect(formatStrengthEstimate(100, "imperial")).toBe("220 lb");
    expect(formatStrengthEstimate(100, "metric")).toBe("100 kg");
    expect(formatStrengthEstimate(100, "lb")).toBe("220 lb");
  });
});

describe("planWarmups", () => {
  const preferences = {
    barKg: 20,
    collarKg: 0,
    plates: [25, 20, 15, 10, 5, 2.5, 1.25].map((weightKg) => ({
      weightKg,
      count: 2,
    })),
  };
  const barbell = { equipment: "barbell", measure: "weight_reps" };
  const lift = (
    kind: string,
    weightKg: number | null,
    done = false,
    targetWeightKg: number | null = null,
    enteredUnit = "kg",
  ) => ({
    kind,
    weightKg,
    targetWeightKg,
    enteredUnit,
    completedAt: done ? "2026-12-17T10:00:00Z" : null,
  });

  it("ramps up to the first working set from the empty bar", async () => {
    const { planWarmups } = await import("#lib/strength.ts");
    expect(planWarmups([lift("working", 102.5)], barbell, preferences)).toEqual(
      {
        unit: "kg",
        working: 102.5,
        steps: [
          { weight: 20, reps: 10 },
          { weight: 40, reps: 5 },
          { weight: 60, reps: 3 },
          { weight: 75, reps: 2 },
          { weight: 85, reps: 1 },
        ],
      },
    );
  });

  it("warms up to a routine's target and keeps warm-ups already done", async () => {
    const { planWarmups } = await import("#lib/strength.ts");
    expect(
      planWarmups(
        [
          lift("warmup", 20, true),
          lift("warmup", 40, true),
          lift("working", null, false, 102.5),
        ],
        barbell,
        preferences,
      )?.steps,
    ).toEqual([
      { weight: 60, reps: 3 },
      { weight: 75, reps: 2 },
      { weight: 85, reps: 1 },
    ]);
  });

  it("steps a dumbbell by its increment, with no empty-bar set", async () => {
    const { planWarmups } = await import("#lib/strength.ts");
    expect(
      planWarmups(
        [lift("working", 30)],
        {
          equipment: "dumbbell",
          measure: "weight_reps",
          preference: { barKg: null, incrementKg: 2, warmupScheme: null },
        },
        preferences,
      )?.steps,
    ).toEqual([
      { weight: 12, reps: 5 },
      { weight: 18, reps: 3 },
      { weight: 22, reps: 2 },
      { weight: 24, reps: 1 },
    ]);
  });

  it("plans in pounds on a US bar for a set entered in pounds", async () => {
    const { planWarmups, fromUnit } = await import("#lib/strength.ts");
    const plan = planWarmups(
      [lift("working", fromUnit(225, "lb"), false, null, "lb")],
      barbell,
      preferences,
    );
    expect(plan?.unit).toBe("lb");
    expect(plan?.steps[0]).toEqual({ weight: 45, reps: 10 });
  });

  it("has nothing to plan for a bodyweight lift or an empty bar", async () => {
    const { planWarmups } = await import("#lib/strength.ts");
    expect(
      planWarmups(
        [lift("working", 10)],
        { equipment: "bodyweight", measure: "bodyweight_reps" },
        preferences,
      ),
    ).toBeNull();
    expect(planWarmups([lift("working", 20)], barbell, preferences)).toBeNull();
  });
});

describe("effort", () => {
  const set = (
    rpe: number | null,
    rir: number | null,
    targetRpe = null as number | null,
  ) => ({
    rpe,
    rir,
    targetRpe,
  });

  it("reads a set in the scale it was logged in, then its block's, then the exercise's", async () => {
    const { effortScale } = await import("#lib/strength.ts");
    expect(effortScale(set(null, 2), [], "rpe")).toBe("rir");
    expect(effortScale(set(8, null), [], "rir")).toBe("rpe");
    expect(effortScale(set(null, null), [set(null, 1)], "rpe")).toBe("rir");
    expect(effortScale(set(null, null), [], "rir")).toBe("rir");
    expect(effortScale(set(null, null), [], "none")).toBe("rpe");
  });

  it("shows a target RPE as RIR in an RIR scale", async () => {
    const { setEffort } = await import("#lib/strength.ts");
    expect(setEffort(set(null, null, 8), "rir")).toEqual({
      scale: "rir",
      value: 2,
      target: true,
    });
    expect(setEffort(set(8.5, null, 8), "rir")).toEqual({
      scale: "rpe",
      value: 8.5,
      target: false,
    });
    expect(setEffort(set(null, null), "rpe")).toBeNull();
  });
});

describe("drawnLoad", () => {
  const looks = (...load: Parameters<typeof drawnLoad>) =>
    drawnLoad(...load)?.plates.map((plate) => plate.looks);

  it("loads each side heaviest first, side by side from the collar out", () => {
    const load = drawnLoad(155, 20, "kg")!;
    expect(load.plates.map((plate) => plate.looks)).toEqual([25, 25, 15, 2.5]);
    expect(load.short).toBe(0);
    for (const [index, plate] of load.plates.entries())
      expect(plate.x).toBeGreaterThan(
        index === 0
          ? 30
          : load.plates[index - 1].x + load.plates[index - 1].width,
      );
  });

  it("draws an empty bar, and nothing for less than the bar", () => {
    expect(looks(20, 20, "kg")).toEqual([]);
    expect(drawnLoad(17.5, 20, "kg")).toBeNull();
  });

  it("loads pounds with pound plates on a pound bar", () => {
    // 135 lb: a 45 lb plate, drawn as a blue 20, on each side of a 45 lb bar.
    expect(looks(61.235, 20, "lb")).toEqual([20]);
  });

  it("says what the plates cannot make up", () => {
    expect(drawnLoad(60.3, 20, "kg")!.short).toBeCloseTo(0.3);
  });
});
