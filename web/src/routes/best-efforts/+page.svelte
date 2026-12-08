<script lang="ts">
  import { Banner } from "kumo-svelte/components/banner";
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import PageHeader from "#lib/components/PageHeader.svelte";
  import { ArrowRight, Trophy } from "@lucide/svelte";
  import { bestEffortLabel } from "#lib/best-efforts.ts";
  import { bestEffortValue } from "#lib/format.ts";
  import { t } from "#lib/i18n.ts";
  import {
    formatStrengthEstimate,
    formatStrengthWeight,
    loadPlates,
  } from "#lib/strength.ts";
  import BarbellDrawing from "#lib/components/strength/BarbellDrawing.svelte";

  let { data } = $props();
  const sports = [
    { key: "run", label: t("run") },
    { key: "ride", label: t("ride") },
  ] as const;

  function effortsFor(sport: "run" | "ride") {
    return data.efforts.filter((effort) => effort.sport === sport);
  }

  type Lift = (typeof data.lifts)[number];

  /* Lead with the heaviest set actually lifted, so the number matches the plates drawn beside it. A bodyweight
     lift only records the added load, so it gets no estimated max. */
  function liftBest(lift: Lift) {
    const added = lift.exercise.measure === "bodyweight_reps";
    const best = lift.heaviest!;
    const sign = added ? "+" : "";
    return {
      weight: `${sign}${formatStrengthWeight(best.weightKg, data.unitSystem)}`,
      reps: best.reps,
      estimate:
        !added && lift.e1rm
          ? t("strength_e1rm_value", {
              value: formatStrengthEstimate(lift.e1rm.value, data.unitSystem),
            })
          : null,
      achievedAt: best.achievedAt,
      plates:
        lift.exercise.equipment === "barbell" && data.bar
          ? loadPlates(
              best.weightKg,
              data.bar.barKg,
              data.bar.plates,
              data.bar.collarKg,
            )
          : null,
    };
  }
</script>

<svelte:head><title>{t("best_efforts")} · Kondis</title></svelte:head>

<div class="mx-auto w-full max-w-4xl px-4 py-8 md:px-8 md:py-10">
  <PageHeader
    title={t("best_efforts")}
    description={t("effort_progress_description")}
  />

  {#if data.unavailable}
    <Banner
      variant="alert"
      icon={Trophy}
      title={t("server_unavailable")}
      description={t("could_not_load_best_efforts")}
    />
  {:else}
    <div class="grid gap-10">
      {#each sports as sport}
        {@const efforts = effortsFor(sport.key)}
        {#if efforts.length}
          <section class="grid gap-3">
            <h2 class="text-lg font-semibold">{sport.label}</h2>
            <LayerCard class="divide-y divide-kumo-hairline">
              {#each efforts as effort}
                <a
                  class="group grid grid-cols-[minmax(0,1fr)_auto_1.25rem] items-center gap-x-4 px-4 py-3 hover:bg-kumo-tint sm:grid-cols-[minmax(0,1fr)_auto_8rem_1.25rem]"
                  href={`/best-efforts/${sport.key}/${effort.type}`}
                >
                  <strong class="text-base font-medium"
                    >{bestEffortLabel(effort.type)}</strong
                  >
                  {#if effort.best}
                    <span
                      class="text-xl font-semibold tabular-nums text-kumo-default"
                      >{bestEffortValue(
                        effort.best.value,
                        effort.valueKind,
                        data.unitSystem,
                      )}</span
                    >
                    <time
                      class="text-right text-base text-kumo-subtle max-sm:hidden"
                      datetime={effort.best.startedAt}
                      >{new Date(effort.best.startedAt).toLocaleDateString(
                        undefined,
                        { day: "numeric", month: "short", year: "numeric" },
                      )}</time
                    >
                  {:else}
                    <span class="text-xl font-semibold text-kumo-inactive"
                      >—</span
                    >
                    <span
                      class="text-right text-base text-kumo-subtle max-sm:hidden"
                      >{t("no_result_yet")}</span
                    >
                  {/if}
                  <ArrowRight
                    class="text-kumo-subtle group-hover:translate-x-0.5 group-hover:text-kumo-default"
                    size={18}
                  />
                </a>
              {/each}
            </LayerCard>
          </section>
        {/if}
      {/each}

      {#if data.lifts.length}
        <section class="grid gap-3">
          <div class="grid gap-1">
            <h2 class="text-lg font-semibold">
              {t("best_efforts_strength")}
            </h2>
            <p class="text-sm text-kumo-subtle">
              {t("best_efforts_strength_note")}
            </p>
          </div>
          <!-- Rows share the card's columns, so the barbells and weights line up from lift to lift. The edge columns
               are auto so they make room for the row padding. -->
          <LayerCard
            class="grid grid-cols-[minmax(0,1fr)_auto_auto] divide-y divide-kumo-hairline sm:grid-cols-[minmax(0,1fr)_auto_auto_8rem_auto]"
          >
            {#each data.lifts as lift (lift.exercise.id)}
              {@const best = liftBest(lift)}
              <a
                class="group col-span-full grid grid-cols-subgrid items-center gap-x-4 px-4 py-3 hover:bg-kumo-tint"
                href={`/best-efforts/strength/${lift.exercise.id}`}
              >
                <span class="grid min-w-0">
                  <strong class="truncate text-base font-medium"
                    >{lift.exercise.name}</strong
                  >
                  {#if best.estimate}<span
                      class="text-sm text-kumo-subtle tabular-nums"
                      >{best.estimate}</span
                    >{/if}
                </span>
                <span class="flex w-14 max-sm:hidden">
                  {#if best.plates}
                    <BarbellDrawing
                      load={best.plates}
                      barKg={data.bar?.barKg}
                      height={36}
                      compact
                    />
                  {/if}
                </span>
                <span
                  class="text-right text-xl font-semibold whitespace-nowrap tabular-nums text-kumo-default"
                  >{best.weight}<span
                    class="ml-1 text-base font-medium text-kumo-subtle"
                    >× {best.reps}</span
                  ></span
                >
                <time
                  class="text-right text-base text-kumo-subtle max-sm:hidden"
                  datetime={best.achievedAt}
                  >{new Date(best.achievedAt).toLocaleDateString(undefined, {
                    day: "numeric",
                    month: "short",
                    year: "numeric",
                  })}</time
                >
                <ArrowRight
                  class="text-kumo-subtle group-hover:translate-x-0.5 group-hover:text-kumo-default"
                  size={18}
                />
              </a>
            {/each}
          </LayerCard>
        </section>
      {/if}
    </div>
  {/if}
</div>
