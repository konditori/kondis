<script lang="ts">
  import type { LiveWorkoutViewDtoOutput } from "@kondis/sdk/effect";
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import { distance, splitUnit } from "#lib/format.ts";
  import { t } from "#lib/i18n.ts";
  import {
    appWeightUnit,
    asWeightUnit,
    formatClock,
    formatWeightIn,
  } from "#lib/strength.ts";
  import type { Activity } from "#lib/types.ts";
  import type { UnitSystem } from "#lib/units.ts";
  import LiftBadge from "./LiftBadge.svelte";
  import SetGlyph from "./SetGlyph.svelte";
  import WarmupIcon from "./WarmupIcon.svelte";

  type Block = LiveWorkoutViewDtoOutput["blocks"][number];

  /* Every logged set, a card per block. Given the finished workout's summary, each weighted set also gets
     its drawing, lined up at the collar so heavier loads reach further across, and the block's heading
     carries the heaviest weight with its record or medal for the year. */
  let {
    blocks,
    unitSystem,
    summary = null,
  }: {
    blocks: Block[];
    unitSystem: UnitSystem;
    summary?: NonNullable<Activity["strength"]> | null;
  } = $props();

  // Each set reads in the unit it was entered in; the heaviest weights read in the workout's one unit.
  const unit = $derived(summary?.weightUnit ?? appWeightUnit(unitSystem));
  const lifts = $derived(
    new Map(summary?.exercises.map((lift) => [lift.exerciseId, lift]) ?? []),
  );
  const recordLifts = $derived(
    new Set(summary?.records.map(({ exerciseId }) => exerciseId) ?? []),
  );

  function heaviestKg(block: Block): number {
    return Math.max(
      0,
      ...block.sets
        .filter((set) => set.kind !== "warmup" && !set.failed)
        .map((set) => set.weightKg ?? 0),
    );
  }
</script>

{#if blocks.length}
  <div class="grid gap-3">
    {#each blocks as block}
      {@const lift = lifts.get(block.exerciseId)}
      {@const heaviest = heaviestKg(block)}
      {@const top = splitUnit(formatWeightIn(heaviest, unit))}
      <LayerCard as="section" class="overflow-hidden">
        <header
          class="flex flex-wrap items-baseline gap-x-4 gap-y-1 border-b border-kumo-hairline px-4 py-3"
        >
          <h2 class="mr-auto text-lg font-semibold">{block.exerciseName}</h2>
          {#if lift && summary}
            <LiftBadge
              record={recordLifts.has(block.exerciseId)}
              yearRank={lift.yearRank}
              year={summary.year}
              labelled
              class="self-center"
            />
            {#if heaviest > 0}
              <strong
                class="flex items-baseline gap-1 text-lg font-semibold whitespace-nowrap tabular-nums"
                >{top.amount}{#if top.unit}<span
                    class="text-sm font-medium text-kumo-subtle"
                    >{top.unit}</span
                  >{/if}</strong
              >
            {/if}
          {/if}
        </header>
        <ol
          class={[
            "divide-y divide-kumo-hairline",
            lift &&
              "grid grid-cols-[auto_minmax(4.5rem,auto)_minmax(0,1fr)_auto]",
          ]}
        >
          {#each block.sets as set, index}
            <li
              class={[
                "flex min-h-14 items-center gap-3 px-4 py-2 tabular-nums",
                lift && "col-span-4 grid grid-cols-subgrid",
              ]}
            >
              <span
                class={[
                  "grid size-8 shrink-0 place-items-center rounded-full border text-sm font-medium",
                  set.records.length
                    ? "border-medal-gold bg-medal-gold-soft text-medal-gold"
                    : "border-kumo-hairline text-kumo-subtle",
                ]}
              >
                {#if set.records.length}
                  <abbr title={t("strength_record")} class="no-underline"
                    >{t("strength_pr_badge")}</abbr
                  >
                {:else if set.kind === "warmup"}
                  <span title={t("strength_kind_warmup")}
                    ><WarmupIcon size={18} /><span class="sr-only"
                      >{t("strength_kind_warmup")}</span
                    ></span
                  >
                {:else if set.kind === "drop"}
                  <abbr title={t("strength_kind_drop")} class="no-underline"
                    >{t("strength_drop_abbr")}</abbr
                  >
                {:else}
                  {block.sets
                    .slice(0, index + 1)
                    .filter(({ kind }) => kind === "working").length}
                {/if}
              </span>
              {#if lift}
                <span
                  class={[
                    "min-w-0",
                    (set.kind === "warmup" || set.failed) && "opacity-55",
                  ]}
                >
                  <SetGlyph
                    weightKg={set.weightKg}
                    equipment={lift.equipment}
                    barKg={lift.barKg}
                    heaviestKg={heaviest}
                    height={40}
                    unit={asWeightUnit(set.enteredUnit)}
                  />
                </span>
              {/if}
              <span class="flex flex-wrap items-baseline gap-x-2 font-medium">
                {#if set.weightKg !== null}<span
                    >{formatWeightIn(
                      set.weightKg,
                      asWeightUnit(set.enteredUnit),
                    )}</span
                  >{/if}
                {#if set.reps !== null}<span
                    >{set.weightKg !== null
                      ? `× ${set.reps}`
                      : `${set.reps} ${t("strength_reps_unit")}`}</span
                  >{/if}
                {#if set.distanceM !== null}<span
                    >{distance(set.distanceM, unitSystem)}</span
                  >{/if}
                {#if set.durationSeconds !== null}<span
                    >{formatClock(set.durationSeconds)}</span
                  >{/if}
              </span>
              {#if set.failed}<span
                  class="ml-auto text-sm font-semibold text-kumo-danger"
                  >{t("strength_fail")}</span
                >{:else if set.maxReps}<span
                  class="ml-auto text-sm font-semibold text-signal-text"
                  >{t("strength_max_badge")}</span
                >{:else if lift}<span></span>{/if}
            </li>
          {/each}
        </ol>
      </LayerCard>
    {/each}
  </div>
{:else}
  <p class="text-kumo-subtle">{t("strength_no_logged_sets")}</p>
{/if}
