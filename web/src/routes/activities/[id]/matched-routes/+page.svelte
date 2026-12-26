<script lang="ts">
  import { ArrowLeft, ChevronRight, Route } from "@lucide/svelte";
  import { Button } from "kumo-svelte/components/button";
  import { Empty } from "kumo-svelte/components/empty";
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import { activityListPreload } from "#lib/activity-list-preload.ts";
  import { activityTypeSettings } from "#lib/activity-types.ts";
  import BestEffortChart from "#lib/components/BestEffortChart.svelte";
  import MedalChip from "#lib/components/MedalChip.svelte";
  import PageHeader from "#lib/components/PageHeader.svelte";
  import RecordPodium from "#lib/components/RecordPodium.svelte";
  import {
    activityName,
    effortDuration,
    ordinal,
    pace,
    speed as formatSpeed,
    splitUnit,
  } from "#lib/format.ts";
  import { historyRows } from "#lib/history-rows.svelte.ts";
  import { preferredLocale, t } from "#lib/i18n.ts";
  import {
    routeChartValue,
    routeEfforts,
    routeSpeed,
    type RouteEffort,
  } from "#lib/matched-routes.ts";

  /* Every activity on the same route as this one, laid out as best efforts are: the fastest three on record
     cards, every effort on a chart that pins over the history and follows it, and the history grouped by
     year with each year's best three marked. Faster is a better pace for a run and a higher speed for a
     ride, as the activity type's settings say. The chart opens on the activity the page was opened from. */
  let { data } = $props();
  const history = $derived(data.history);
  const activities = $derived(history.activities ?? []);
  const source = $derived(
    activities.find(({ id }) => id === history.sourceActivityId) ??
      activities[0],
  );
  const bySpeed = $derived(
    source
      ? activityTypeSettings(data.activityTypes, source.sport).averageMetric ===
          "speed"
      : false,
  );
  const efforts = $derived(routeEfforts(activities));
  const charted = $derived(efforts.filter(({ speed }) => speed !== null));
  const podium = $derived(
    charted
      .filter(({ overallRank }) => overallRank! <= 3)
      .toSorted((a, b) => a.overallRank! - b.overallRank!),
  );
  const rows = historyRows(
    "matched-route-history",
    () => history.sourceActivityId,
    () => efforts.length,
  );
  /** The efforts listed so far by year, newest year and newest effort first. */
  const years = $derived(
    [
      ...Map.groupBy(efforts.slice(-rows.shown).reverse(), ({ year }) => year),
    ].toSorted(([a], [b]) => b - a),
  );
  /** The best effort of each year, also of a year with only some of its efforts listed. */
  const yearBests = $derived(
    new Map(
      efforts
        .filter(({ yearRank }) => yearRank === 1)
        .map((effort) => [effort.year, effort]),
    ),
  );

  let historyList = $state<HTMLElement | null>(null);
  const chartEfforts = $derived(
    charted.map((effort) => ({
      key: effort.activity.id,
      startedAt: effort.activity.startedAt,
      value: routeChartValue(effort.speed!, bySpeed, data.unitSystem),
      overallRank: effort.overallRank!,
      yearRank: effort.yearRank!,
      href: `/activities/${effort.activity.id}`,
      name: activityName(effort.activity),
      detail: movingTime(effort),
    })),
  );

  /* The average of what the chart shows: of the paces for a run, of the speeds for a ride. A mean speed
     read as a pace would be a little fast. */
  const average = $derived(
    chartEfforts.length > 0
      ? chartEfforts.reduce((sum, { value }) => sum + value, 0) /
          chartEfforts.length
      : null,
  );

  /** A value as the chart plots it, read as a pace or a speed. */
  function chartValue(value: number): string {
    return performance(routeSpeed(value, bySpeed, data.unitSystem));
  }

  function performance(value: number | null): string {
    return bySpeed
      ? formatSpeed(value, data.unitSystem)
      : pace(value, data.unitSystem);
  }

  function splitValue(text: string) {
    const { amount, unit } = splitUnit(text);
    return { value: amount, unit: unit || undefined };
  }

  function movingTime({ activity }: RouteEffort): string | undefined {
    const metrics = activity.metrics;
    return metrics
      ? effortDuration(metrics.movingTime ?? metrics.elapsedTime)
      : undefined;
  }

  /** An axis label: a pace as a time such as 5:00, a speed as a bare number of km/h or mph. */
  function tick(value: number): string {
    return bySpeed ? String(Number(value.toFixed(1))) : effortDuration(value);
  }

  function date(value: string, withYear = true): string {
    return new Date(value).toLocaleDateString(preferredLocale(), {
      day: "numeric",
      month: "short",
      year: withYear ? "numeric" : undefined,
    });
  }
</script>

<svelte:head
  ><title>{bySpeed ? t("matched_rides") : t("matched_runs")} · Kondis</title
  ></svelte:head
>

<div class="mx-auto w-full max-w-5xl px-4 py-8 md:px-8 md:py-10">
  <PageHeader
    title={bySpeed ? t("matched_rides") : t("matched_runs")}
    description={t("compare_route_activities", { count: activities.length })}
  >
    {#snippet lead()}
      <a
        class="inline-flex w-max items-center gap-1.5 text-base font-medium text-kumo-subtle hover:text-kumo-default"
        href={`/activities/${history.sourceActivityId}`}
        ><ArrowLeft size={16} /> {t("back_to_activity")}</a
      >
    {/snippet}
  </PageHeader>

  {#if efforts.length === 0}
    <LayerCard>
      <Empty title={t("no_matched_route_data")}>
        {#snippet icon()}<Route size={28} strokeWidth={1.5} />{/snippet}
      </Empty>
    </LayerCard>
  {:else}
    {#if podium.length > 0}
      <section aria-label={t("route_pr")}>
        <RecordPodium
          entries={podium.map((effort) => ({
            key: effort.activity.id,
            rank: effort.overallRank!,
            title:
              effort.overallRank === 1
                ? t("route_pr")
                : t("ranked_fastest_on_route", {
                    rank: ordinal(effort.overallRank!),
                  }),
            ...splitValue(performance(effort.speed)),
            detail: movingTime(effort),
            name: activityName(effort.activity),
            date: date(effort.activity.startedAt),
            href: `/activities/${effort.activity.id}`,
          }))}
        />
      </section>
    {/if}

    <section class="mt-10 grid gap-3">
      {#if charted.length > 1}
        <div
          class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1"
        >
          <h2 class="text-lg font-semibold">{t("progress_over_time")}</h2>
          {#if average !== null}<span class="text-base text-kumo-subtle"
              >{t("average_value", { value: chartValue(average) })}</span
            >{/if}
        </div>
        <BestEffortChart
          efforts={chartEfforts}
          label={t("progress_over_time")}
          higherIsBetter={bySpeed}
          durations={!bySpeed}
          formatValue={chartValue}
          formatTick={tick}
          history={historyList}
          onrowneeded={(key) =>
            rows.showRow(
              efforts.findIndex(({ activity }) => activity.id === key),
            )}
          opensOn={history.sourceActivityId}
        />
      {/if}

      <h2 class={["text-lg font-semibold", charted.length > 1 && "mt-7"]}>
        {t("effort_history")}
      </h2>
      <div
        class="grid gap-5"
        bind:this={historyList}
        data-sveltekit-preload-code="hover"
        data-sveltekit-preload-data={activityListPreload()}
      >
        {#each years as [year, inYear] (year)}
          {@const best = yearBests.get(year)}
          <section class="grid gap-2" aria-labelledby={`year-${year}`}>
            <div
              class="flex flex-wrap items-baseline justify-between gap-x-4 px-1"
            >
              <h3 id={`year-${year}`} class="text-base font-semibold">
                {year}
              </h3>
              {#if best}<span class="text-base text-kumo-subtle tabular-nums"
                  >{t("best_of_year_value", {
                    value: performance(best.speed),
                  })}</span
                >{/if}
            </div>
            <LayerCard class="divide-y divide-kumo-hairline">
              {#each inYear as effort (effort.activity.id)}
                {@const id = effort.activity.id}
                <a
                  data-chart-key={id}
                  class="group grid grid-cols-[minmax(0,1fr)_auto_auto_1.25rem] items-center gap-x-3 px-4 py-3 hover:bg-kumo-tint"
                  href={`/activities/${id}`}
                >
                  <span class="grid min-w-0 gap-0.5">
                    <span class="flex items-center gap-2">
                      <strong class="text-base font-medium"
                        >{date(effort.activity.startedAt, false)}</strong
                      >
                      {#if id === history.sourceActivityId}<span
                          class="rounded bg-signal-soft px-1.5 py-0.5 text-xs font-medium text-signal-text"
                          >{bySpeed ? t("this_ride") : t("this_run")}</span
                        >{/if}
                    </span>
                    <span class="truncate text-base text-kumo-subtle"
                      >{activityName(effort.activity)}</span
                    >
                  </span>
                  <span>
                    {#if effort.yearRank !== null && effort.yearRank <= 3}<MedalChip
                        rank={effort.yearRank}
                        label={String(year)}
                        description={t("ranked_best_of_year", {
                          rank: ordinal(effort.yearRank),
                          year,
                        })}
                      />{/if}
                  </span>
                  <span class="grid justify-items-end gap-0.5 text-right">
                    <strong class="text-lg font-semibold tabular-nums"
                      >{performance(effort.speed)}</strong
                    >
                    {#if movingTime(effort)}<span
                        class="text-base text-kumo-subtle tabular-nums"
                        >{movingTime(effort)}</span
                      >{/if}
                  </span>
                  <ChevronRight
                    class="text-kumo-subtle group-hover:text-kumo-default"
                    size={18}
                  />
                </a>
              {/each}
            </LayerCard>
          </section>
        {/each}
      </div>
      {#if rows.more}
        <div class="grid justify-items-center" bind:this={rows.end}>
          <Button variant="secondary" onclick={rows.showMore}
            >{t("load_more")}</Button
          >
        </div>
      {/if}
    </section>
  {/if}
</div>
