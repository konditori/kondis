<script lang="ts">
  import type { LiveWorkoutViewDtoOutput } from "@kondis/sdk/effect";
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import { distance } from "#lib/format.ts";
  import { t } from "#lib/i18n.ts";
  import { formatClock, formatStrengthWeight } from "#lib/strength.ts";
  import type { UnitSystem } from "#lib/units.ts";

  let {
    blocks,
    unitSystem,
  }: { blocks: LiveWorkoutViewDtoOutput["blocks"]; unitSystem: UnitSystem } =
    $props();
</script>

{#if blocks.length}
  <div class="grid gap-3">
    {#each blocks as block}
      <LayerCard as="section" class="overflow-hidden">
        <h2
          class="border-b border-kumo-hairline px-4 py-3 text-lg font-semibold"
        >
          {block.exerciseName}
        </h2>
        <ol class="divide-y divide-kumo-hairline">
          {#each block.sets as set, index}
            <li class="flex min-h-14 items-center gap-3 px-4 py-2 tabular-nums">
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
                  <abbr title={t("strength_kind_warmup")} class="no-underline"
                    >{t("strength_warmup_abbr")}</abbr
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
              <span class="flex flex-wrap items-baseline gap-x-2 font-medium">
                {#if set.weightKg !== null}<span
                    >{formatStrengthWeight(set.weightKg, unitSystem)}</span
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
              {#if set.failed}<span class="ml-auto text-sm text-kumo-subtle"
                  >{t("strength_failed")}</span
                >{/if}
            </li>
          {/each}
        </ol>
      </LayerCard>
    {/each}
  </div>
{:else}
  <p class="text-kumo-subtle">{t("strength_no_logged_sets")}</p>
{/if}
