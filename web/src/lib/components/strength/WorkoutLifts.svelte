<script lang="ts">
  import { splitUnit } from "#lib/format.ts";
  import { t } from "#lib/i18n.ts";
  import { appWeightUnit, formatWeightIn } from "#lib/strength.ts";
  import type { Activity } from "#lib/types.ts";
  import type { UnitSystem } from "#lib/units.ts";
  import LiftBadge from "./LiftBadge.svelte";
  import SetGlyph from "./SetGlyph.svelte";

  type Summary = NonNullable<Activity["strength"]>;
  type Lift = Summary["exercises"][number];
  type LiftSet = Lift["sets"][number];

  /* Each lift in a finished workout, laid out on the same grid as the stats above it, with one drawing
     for each run of sets at one weight. */
  let {
    summary,
    unitSystem,
    limit = 6,
  }: {
    summary: Summary;
    unitSystem: UnitSystem;
    limit?: number;
  } = $props();

  // Weights read in the unit the whole workout was entered in, and plates are drawn in pounds only then.
  const unit = $derived(summary.weightUnit ?? appWeightUnit(unitSystem));
  const plateUnit = $derived(summary.weightUnit === "lb" ? "lb" : "kg");

  /* Neighbouring sets at the same weight, so 3 × 5 at 75 kg is one drawing rather than three. */
  function groups(sets: readonly LiftSet[]) {
    const result: { weightKg: number; reps: number[] }[] = [];
    for (const set of sets) {
      const weightKg = set.weightKg ?? 0;
      const last = result.at(-1);
      if (
        last &&
        Math.round(last.weightKg * 1000) === Math.round(weightKg * 1000)
      )
        last.reps.push(set.reps);
      else result.push({ weightKg, reps: [set.reps] });
    }
    return result;
  }

  // "3×5" for equal reps, a lone set included as "1×5", else "5, 5, 4".
  function repsCaption(reps: readonly number[]): string {
    if (reps.length > 0 && reps.every((count) => count === reps[0]))
      return `${reps.length}×${reps[0]}`;
    return reps.join(", ");
  }

  function groupLabel(group: { weightKg: number; reps: number[] }): string {
    const sets = repsCaption(group.reps);
    return group.weightKg > 0
      ? `${formatWeightIn(group.weightKg, unit)}: ${sets}`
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
      return {
        lift,
        value:
          heaviestKg > 0
            ? splitUnit(formatWeightIn(heaviestKg, unit))
            : { amount: String(mostReps), unit: t("strength_reps_unit") },
        groups: groups(lift.sets).map((group) => ({
          ...group,
          caption: repsCaption(group.reps),
          label: groupLabel(group),
        })),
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
      <li
        class="lift row-span-3 grid min-w-0 grid-rows-subgrid border-kumo-hairline"
      >
        <span
          class="line-clamp-2 text-base leading-snug break-words text-kumo-subtle"
          >{tile.lift.exerciseName}</span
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
        <ol
          class="mt-1 mb-4 flex flex-wrap content-start items-end gap-x-3 gap-y-2"
        >
          {#each tile.groups as group, index (index)}
            <li
              class="grid justify-items-start gap-1"
              title={group.label}
              aria-label={group.label}
            >
              <SetGlyph
                weightKg={group.weightKg}
                equipment={tile.lift.equipment}
                barKg={tile.lift.barKg}
                heaviestKg={tile.heaviestKg}
                unit={plateUnit}
              />
              <span class="text-sm leading-none text-kumo-subtle tabular-nums"
                >{group.caption}</span
              >
            </li>
          {/each}
        </ol>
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
