<script lang="ts">
  import { Banner } from "kumo-svelte/components/banner";
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import PageHeader from "#lib/components/PageHeader.svelte";
  import { ArrowRight, Trophy } from "@lucide/svelte";
  import { bestEffortLabel } from "#lib/best-efforts.ts";
  import { bestEffortValue } from "#lib/format.ts";
  import { t } from "#lib/i18n.ts";
  import { formatStrengthWeight, loadPlates } from "#lib/strength.ts";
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

  /* A bodyweight lift only records the added load, so an estimated max of it means nothing: show the most
     weight added instead. */
  // An estimate is only good to the nearest whole kilo or pound.
  function estimate(kg: number) {
    return data.unitSystem === "imperial"
      ? `${Math.round(kg / 0.45359237)} lb`
      : `${Math.round(kg)} kg`;
  }

  function liftBest(lift: Lift) {
    const added = lift.exercise.measure === "bodyweight_reps";
    const best = added ? (lift.heaviest ?? lift.e1rm!) : lift.e1rm!;
    const sign = added ? "+" : "";
    return {
      value: added
        ? `+${formatStrengthWeight(best.weightKg, data.unitSystem)}`
        : estimate(best.value),
      set: `${sign}${formatStrengthWeight(best.weightKg, data.unitSystem)} × ${best.reps}`,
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
          <LayerCard class="divide-y divide-kumo-hairline">
            {#each data.lifts as lift (lift.exercise.id)}
              {@const best = liftBest(lift)}
              <a
                class="group grid grid-cols-[minmax(0,1fr)_auto_1.25rem] items-center gap-x-4 px-4 py-3 hover:bg-kumo-tint sm:grid-cols-[minmax(0,1fr)_auto_auto_8rem_1.25rem]"
                href={`/train/exercises/${lift.exercise.id}`}
              >
                <span class="grid min-w-0">
                  <strong class="truncate text-base font-medium"
                    >{lift.exercise.name}</strong
                  >
                  <span class="text-sm text-kumo-subtle tabular-nums"
                    >{best.set}</span
                  >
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
                  class="text-xl font-semibold tabular-nums text-kumo-default"
                  >{best.value}</span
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
