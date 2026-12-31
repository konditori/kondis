<script lang="ts">
  import { splitUnit } from "#lib/format.ts";
  import { t } from "#lib/i18n.ts";
  import {
    appWeightUnit,
    formatWeightIn,
    liftHistoryHref,
  } from "#lib/strength.ts";
  import type { Activity } from "#lib/types.ts";
  import type { UnitSystem } from "#lib/units.ts";
  import LiftBadge from "./LiftBadge.svelte";
  import SetGlyph from "./SetGlyph.svelte";

  type Finished = NonNullable<Activity["strength"]>;
  type Summary = Pick<Finished, "exercises" | "weightUnit" | "year"> & {
    records: readonly Pick<Finished["records"][number], "exerciseId">[];
  };
  type Lift = Summary["exercises"][number];
  type LiftSet = Lift["sets"][number];

  /* Each lift done in a workout, laid out on the same grid as the stats above it, with a drawing of
     its heaviest weight and the sets done at it. */
  let {
    summary,
    unitSystem,
    limit = 6,
    bestsFrom = null,
  }: {
    summary: Summary;
    unitSystem: UnitSystem;
    limit?: number;
    /** The workout's activity, to link each record or medal to this workout's place in the lift's best
        efforts: never inside a card that is itself a link. */
    bestsFrom?: string | null;
  } = $props();

  // Weights read in the unit the whole workout was entered in, and plates are drawn in pounds only then.
  const unit = $derived(summary.weightUnit ?? appWeightUnit(unitSystem));
  const plateUnit = $derived(summary.weightUnit === "lb" ? "lb" : "kg");

  /* The sets at the lift's heaviest weight, wherever they fell, so lighter sets on the way up or back
     down don't crowd the tile: 3 × 5 at 75 kg is one drawing. */
  function heaviestRun(sets: readonly LiftSet[], heaviestKg: number) {
    const grams = (weightKg: number | null) =>
      Math.round((weightKg ?? 0) * 1000);
    return {
      weightKg: heaviestKg,
      reps: sets
        .filter((set) => grams(set.weightKg) === grams(heaviestKg))
        .map((set) => set.reps),
    };
  }

  // "3×5" for equal reps, a lone set included as "1×5", else "5, 5, 4".
  function repsCaption(reps: readonly number[]): string {
    if (reps.length > 0 && reps.every((count) => count === reps[0]))
      return `${reps.length}×${reps[0]}`;
    return reps.join(", ");
  }

  function runLabel(run: { weightKg: number; reps: number[] }): string {
    const sets = repsCaption(run.reps);
    return run.weightKg > 0
      ? `${formatWeightIn(run.weightKg, unit)}: ${sets}`
      : `${sets} ${t("strength_reps_unit")}`;
  }

  const recordLifts = $derived(
    new Set(summary.records.map(({ exerciseId }) => exerciseId)),
  );

  const tiles = $derived(
    summary.exercises.slice(0, limit).map((lift) => {
      const heaviestKg = Math.max(
        0,
        ...lift.sets.map((set) => set.weightKg ?? 0),
      );
      const mostReps = Math.max(0, ...lift.sets.map((set) => set.reps));
      const run = heaviestRun(lift.sets, heaviestKg);
      return {
        lift,
        value:
          heaviestKg > 0
            ? splitUnit(formatWeightIn(heaviestKg, unit))
            : { amount: String(mostReps), unit: t("strength_reps_unit") },
        run,
        label: runLabel(run),
        heaviestKg,
        record: recordLifts.has(lift.exerciseId),
      };
    }),
  );
  const moreLifts = $derived(Math.max(0, summary.exercises.length - limit));
</script>

<div class="grid gap-3">
  <ul
    class="workout-lifts -mb-4 grid grid-cols-3 gap-y-1 [--set-glyph-height:44px] sm:[--set-glyph-height:58px]"
    aria-label={t("strength_workout_lifts")}
  >
    {#each tiles as tile (tile.lift.exerciseId)}
      {@const href =
        bestsFrom && (tile.record || tile.lift.yearRank)
          ? liftHistoryHref(tile.lift.exerciseId, bestsFrom)
          : null}
      <li
        class="lift row-span-3 grid min-w-0 grid-rows-subgrid border-kumo-hairline"
      >
        <span
          class="line-clamp-2 text-base leading-snug break-words text-kumo-subtle"
          >{tile.lift.exerciseName}</span
        >
        <!-- The weight and its medal are one link, its tint reaching past them without moving them. -->
        <svelte:element
          this={href ? "a" : "div"}
          {href}
          class={[
            "flex min-w-0",
            href &&
              "-mx-1.5 -my-0.5 justify-self-start rounded-md px-1.5 py-0.5 hover:bg-kumo-tint focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-kumo-focus",
          ]}
        >
          <strong
            class="flex items-baseline gap-1 text-xl leading-7 font-semibold whitespace-nowrap tabular-nums text-kumo-default"
            >{tile.value.amount}{#if tile.value.unit}<span
                class="text-sm font-medium text-kumo-subtle"
                >{tile.value.unit}</span
              >{/if}
            <LiftBadge
              record={tile.record}
              yearRank={tile.lift.yearRank}
              year={summary.year}
              class="ml-1 self-center"
            /></strong
          >
          {#if href}<span class="sr-only">{t("view_best_effort_history")}</span
            >{/if}
        </svelte:element>
        <div
          role="group"
          class="mt-1 mb-4 grid content-start justify-items-start gap-1"
          title={tile.label}
          aria-label={tile.label}
        >
          <SetGlyph
            weightKg={tile.run.weightKg}
            equipment={tile.lift.equipment}
            barKg={tile.lift.barKg}
            heaviestKg={tile.heaviestKg}
            unit={plateUnit}
          />
          <span class="text-sm leading-none text-kumo-subtle tabular-nums"
            >{repsCaption(tile.run.reps)}</span
          >
        </div>
      </li>
    {/each}
  </ul>
  {#if moreLifts > 0}
    <p class="text-sm text-kumo-subtle">
      {t("strength_achievement_more", { count: moreLifts })}
    </p>
  {/if}
</div>

<style>
  /* Lifts sit in the stats' columns, with the same hairline between them and none at the start of a row. */
  .lift {
    padding-inline: 1rem;
    border-left-width: 1px;
  }
  .lift:nth-child(3n + 1) {
    padding-left: 0;
    border-left-width: 0;
  }
</style>
