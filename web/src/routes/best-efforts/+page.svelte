<script lang="ts">
  import { Banner } from "kumo-svelte/components/banner";
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import PageHeader from "#lib/components/PageHeader.svelte";
  import { ArrowRight, Trophy } from "@lucide/svelte";
  import { bestEffortLabel } from "#lib/best-efforts.ts";
  import { bestEffortValue } from "#lib/format.ts";
  import { t } from "#lib/i18n.ts";

  let { data } = $props();
  const sports = [
    { key: "run", label: t("run") },
    { key: "ride", label: t("ride") },
  ] as const;

  function effortsFor(sport: "run" | "ride") {
    return data.efforts.filter((effort) => effort.sport === sport);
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
    </div>
  {/if}
</div>
